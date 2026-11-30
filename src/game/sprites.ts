// Optional sprite art. Anything listed in public/assets/sprites/manifest.json is drawn as an
// (animated) sprite; anything missing falls back to the procedural shapes in draw.ts.
import { Animations, Game, GameObjects, Scene, Textures } from 'phaser';

/** Scene or Game: both give the global texture and animation managers. */
type Managers = { textures: Textures.TextureManager; anims: Animations.AnimationManager };
import { SpriteSheet, layerArtKey, unitArtKey, unitIds, unitStats } from './units';
import { ART_SETS, BUILDINGS, buildingIds } from './buildings';
import { FIELD_TYPES, RES_INFO } from './data';

export interface SheetDef {
    key: string;
    type: 'spritesheet' | 'atlas' | 'image';
    image: string; // path relative to assets/sprites/
    data?: string; // atlas JSON (type 'atlas')
    frameWidth?: number; // type 'spritesheet'
    frameHeight?: number;
}

export interface AnimDef {
    frames?: (number | string)[]; // explicit frame indices (spritesheet) or names (atlas)
    prefix?: string; // or a numbered sequence of atlas frame names: prefix + n + suffix
    suffix?: string;
    start?: number;
    end?: number;
    zeroPad?: number;
    frameRate?: number;
    repeat?: number; // -1 = loop forever (default for idle/move), 0 = play once
}

export interface ArtDef {
    sheet: string;
    frame?: string | number; // static frame when there is no idle animation
    anims?: Record<string, AnimDef>; // idle, move, attack, death
    scale?: number; // multiplier on top of "fit the tile"
    origin?: [number, number];
    offsetY?: number; // fraction of a tile, e.g. -0.1 to lift tall buildings
    rotate?: boolean; // units: turn toward where they move / shoot (art must face up)
    /** Pre-rendered facings instead of rotating: 8 frames, first facing the camera (down),
     *  then turning counter-clockwise (down-right, right, up-right, up, up-left, left, down-left). */
    directions?: (number | string)[];
    /** Every cut frame's name, by frame number (data-file sheets only). */
    frameNames?: string[];
    /** Nudge per frame name, in sheet pixels (frames lined up in the Dev page). */
    frameOffsets?: Record<string, [number, number]>;
}

export interface Manifest { sheets: SheetDef[]; art: Record<string, ArtDef>; }

export const MANIFEST_KEY = 'sprite-manifest';
export const SPRITE_DIR = 'assets/sprites/';
/** Terrain picture under the base grid (assets/background/). Without it the base draws plain tiles. */
export const BASE_BG = 'base-bg';

let art: Record<string, ArtDef> = {};

/** Called by the Preloader once textures are loaded. Drops entries whose sheet failed to load. */
export function registerArt(scene: Scene, manifest: Manifest) {
    art = {};
    for (const [key, def] of Object.entries(manifest.art ?? {})) {
        if (key.startsWith('_')) continue; // "_comment" style keys
        if (!scene.textures.exists(def.sheet)) {
            console.warn(`[sprites] "${key}" uses missing sheet "${def.sheet}" – using shapes instead`);
            continue;
        }
        addArt(scene, key, def);
    }
    registerContentSprites(scene);
    const n = Object.keys(art).length;
    if (n) console.info(`[sprites] ${n} sprite(s) active: ${Object.keys(art).join(', ')}`);
}

function addArt(scene: Managers, key: string, def: ArtDef) {
    art[key] = def;
    for (const [name, a] of Object.entries(def.anims ?? {})) {
        const animKey = `${key}:${name}`;
        if (scene.anims.exists(animKey)) scene.anims.remove(animKey);
        const frames = a.frames
            ? a.frames.map(f => ({ key: def.sheet, frame: f }))
            : scene.anims.generateFrameNames(def.sheet, {
                prefix: a.prefix ?? '', suffix: a.suffix ?? '', start: a.start ?? 0, end: a.end ?? 0, zeroPad: a.zeroPad ?? 0,
            });
        scene.anims.create({
            key: animKey, frames, frameRate: a.frameRate ?? 10,
            repeat: a.repeat ?? (name === 'attack' || name === 'death' ? 0 : -1),
        });
    }
}

// ---------------------------------------------------------------- sheets from the data files (units.json, buildings.json)
function hash(str: string) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return (h >>> 0).toString(36);
}
const sheetTexture = (sp: SpriteSheet) => `usheet-${hash(sp.image)}`;
let frameVersion = 0;
/** Bumps whenever content art is rebuilt, so scenes know to recreate their sprites. */
export let artVersion = 0;

/** Every sprite sheet named in the data files, with the art key it is registered under. */
function contentSheets(): { key: string; sheet: SpriteSheet }[] {
    const out: { key: string; sheet: SpriteSheet }[] = [];
    for (const id of unitIds()) {
        const sp = unitStats(id).sprite;
        if (sp?.image) out.push({ key: unitArtKey(id), sheet: sp });
        unitStats(id).layers?.forEach((l, i) => { if (l.sheet?.image) out.push({ key: layerArtKey(id, i), sheet: l.sheet }); });
    }
    for (const f of FIELD_TYPES) {
        const sp = RES_INFO[f].fieldSprite;
        if (sp?.image) out.push({ key: `field-${f}`, sheet: sp });
    }
    for (const id of buildingIds()) {
        for (const set of ART_SETS) {
            const sp = BUILDINGS[id].art[set]?.sprite;
            if (sp?.image) out.push({ key: set === 'default' ? `building-${id}` : `building-${id}@${set}`, sheet: sp });
        }
    }
    return out;
}

/** Queue every sheet image that is not loaded yet (Boot scene). */
export function queueContentSprites(scene: Scene) {
    const path = scene.load.path;
    scene.load.setPath('');
    const seen = new Set<string>();
    for (const { sheet } of contentSheets()) {
        const key = sheetTexture(sheet);
        if (scene.textures.exists(key) || seen.has(key)) continue;
        seen.add(key);
        scene.load.image(key, sheet.image);
    }
    scene.load.setPath(path);
}

/** Cut each sheet into its frames and create its animations. */
export function registerContentSprites(scene: Managers) {
    for (const k of Object.keys(art)) if (k.startsWith('unit:') || k.startsWith('building-') || k.startsWith('field-')) delete art[k];
    for (const { key, sheet: sp } of contentSheets()) {
        const texKey = sheetTexture(sp);
        if (!scene.textures.exists(texKey)) continue;
        const tex = scene.textures.get(texKey);
        const base = { sheet: texKey, scale: sp.scale ?? 1, offsetY: sp.offsetY ?? 0 };
        if (!sp.frames?.length) { addArt(scene, key, base); continue; } // whole image
        // new frame names on every reload: sprites on screen may still be showing the old frames
        const v = ++frameVersion;
        sp.frames.forEach(([x, y, w, h], i) => { tex.add(`${key}#${v}#${i}`, 0, x, y, w, h); });
        const name = (i: number) => `${key}#${v}#${Math.max(0, Math.min(sp.frames.length - 1, i))}`;
        const anims: Record<string, AnimDef> = {};
        for (const [a, def] of Object.entries(sp.anims ?? {})) {
            if (!def?.frames?.length || a === 'turn') continue;
            anims[a] = { frames: def.frames.map(name), frameRate: def.frameRate || 8, repeat: def.loop ? -1 : 0 };
        }
        const turn = sp.anims?.turn?.frames;
        const first = sp.anims?.idle?.frames?.[0] ?? turn?.[0] ?? 0;
        const frameOffsets: Record<string, [number, number]> = {};
        sp.offsets?.forEach((o, i) => { if (o && (o[0] || o[1]) && i < sp.frames.length) frameOffsets[name(i)] = o; });
        addArt(scene, key, {
            ...base, frame: name(first), anims, directions: turn?.length ? turn.map(name) : undefined, frameNames: sp.frames.map((_, i) => name(i)),
            frameOffsets: Object.keys(frameOffsets).length ? frameOffsets : undefined,
        });
    }
    artVersion++;
}

/** After the Dev page changes units or buildings: load any new sheets, then rebuild the art. */
export async function reloadContentSprites(game: Game) {
    for (const { sheet } of contentSheets()) {
        const key = sheetTexture(sheet);
        if (game.textures.exists(key)) continue;
        try {
            const img = await new Promise<HTMLImageElement>((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = sheet.image; });
            if (!game.textures.exists(key)) game.textures.addImage(key, img);
        } catch { console.warn(`[sprites] could not load ${sheet.image}`); }
    }
    registerContentSprites(game);
}

export function artFor(key: string): ArtDef | null { return art[key] ?? null; }

/** How far to move a sprite so its current frame sits where it was lined up (screen px, rotated with the sprite). */
export function frameShift(spr: GameObjects.Sprite): [number, number] {
    const o = art[spr.getData('art') as string]?.frameOffsets?.[spr.frame.name];
    if (!o) return [0, 0];
    const x = o[0] * spr.scaleX, y = o[1] * spr.scaleY, r = spr.rotation;
    return [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)];
}

/** Faction-specific art if the manifest has it ("building-hub@paragon"), else the shared key. */
export function factionArt(key: string, artSet?: string) {
    return artSet && art[`${key}@${artSet}`] ? `${key}@${artSet}` : key;
}
export function hasAnim(key: string, name: string) { return !!art[key]?.anims?.[name]; }

/** Create a sprite for `key` centred at (x,y), fitted to a box of `size` px, playing idle. */
export function makeSprite(scene: Scene, key: string, x: number, y: number, size: number): GameObjects.Sprite | null {
    const def = art[key];
    if (!def) return null;
    const spr = scene.add.sprite(x, y, def.sheet, def.frame);
    spr.setData('art', key);
    if (def.origin) spr.setOrigin(def.origin[0], def.origin[1]);
    fitSprite(spr, size);
    playAnim(spr, 'idle');
    return spr;
}

export function fitSprite(spr: GameObjects.Sprite, size: number) {
    const def = art[spr.getData('art') as string];
    if (!def) return;
    const fw = spr.frame.realWidth || spr.width, fh = spr.frame.realHeight || spr.height;
    spr.setScale((size / Math.max(fw, fh)) * (def.scale ?? 1));
    spr.setData('offsetY', (def.offsetY ?? 0) * size);
}

/** Index into `directions` (0 = facing down, counter-clockwise) for a screen-space heading. */
export function dirIndex(dx: number, dy: number, count = 8) {
    const a = Math.atan2(dy, dx); // screen coords: down = +PI/2
    const step = (Math.PI * 2) / count;
    return (((Math.round((Math.PI / 2 - a) / step)) % count) + count) % count;
}

/** Show the pre-rendered facing for direction index `i`. Returns false if the art has no directions. */
export function setFacing(spr: GameObjects.Sprite, i: number) {
    const dirs = art[spr.getData('art') as string]?.directions;
    if (!dirs?.length) return false;
    const f = dirs[((i % dirs.length) + dirs.length) % dirs.length];
    if (spr.frame.name !== String(f)) spr.setFrame(f);
    return true;
}

/** Play an animation if this art defines it. Returns false if it doesn't. */
export function playAnim(spr: GameObjects.Sprite, name: string, restart = false) {
    const key = spr.getData('art') as string;
    if (!hasAnim(key, name)) return false;
    const animKey = `${key}:${name}`;
    if (!restart && spr.anims.currentAnim?.key === animKey && spr.anims.isPlaying) return true;
    spr.play(animKey);
    return true;
}
