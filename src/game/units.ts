// =====================================================================================
//  UNITS
//
//  Every unit lives in public/data/units.json. Edit them in the game with the Dev button
//  (top bar): add or delete units, change stats, set a portrait, and cut a sprite sheet
//  into animations. Saving there writes units.json for you (while `npm run dev` runs).
//
//  You can also edit units.json by hand. Missing fields fall back to DEFAULT_UNIT below.
// =====================================================================================
import type { Cost } from './data';

/** Stats that get weaker as a squad loses health (see `healthEffect`). */
export type ScalingStat = 'damage' | 'fireRate' | 'moveSpeed' | 'armor';
/** Animations a unit can have. Only idle is needed; missing ones fall back to idle. */
export const ANIM_NAMES = ['idle', 'move', 'attack', 'death'] as const;
export type AnimName = (typeof ANIM_NAMES)[number];

/** Screen directions a unit can shoot in (up = toward the top of the screen). */
export const DIRS = ['up', 'upRight', 'right', 'downRight', 'down', 'downLeft', 'left', 'upLeft'] as const;
export type DirName = (typeof DIRS)[number];
export const DIR_ANGLE: Record<DirName, number> = { up: 0, upRight: 45, right: 90, downRight: 135, down: 180, downLeft: 225, left: 270, upLeft: 315 };
export const DIR_ARROW: Record<DirName, string> = { up: '↑', upRight: '↗', right: '→', downRight: '↘', down: '↓', downLeft: '↙', left: '←', upLeft: '↖' };
export const DIR_LABEL: Record<DirName, string> = {
    up: 'up', upRight: 'up-right', right: 'right', downRight: 'down-right', down: 'down', downLeft: 'down-left', left: 'left', upLeft: 'up-left',
};
/**
 * Animations, plus:
 *  turn         one frame per angle, all the way round (parts using pre-drawn angles)
 *  aim:<dir>    frames that turn a part from resting to pointing <dir>; the last one is held while it shoots
 *  fire:<dir>   shooting while pointing <dir> (parts: then back to the aim pose; bodies: used instead of attack)
 */
export type SheetAnimName = AnimName | 'turn' | `aim:${DirName}` | `fire:${DirName}`;
export interface SpriteAnim { frames: number[]; frameRate: number; loop: boolean; }
/** A sprite sheet cut into frames. Each frame is a rectangle [x, y, width, height] in the image.
 *  No frames = the whole image is one picture. Used by units and buildings. */
export interface SpriteSheet {
    image: string; // path from the site root (e.g. assets/custom/units/foo.png) or a data: URL
    frames: [number, number, number, number][];
    anims: Partial<Record<SheetAnimName, SpriteAnim>>;
    scale?: number; // size multiplier (1 = fits its box)
    offsetY?: number; // nudge up (-) or down (+), as a fraction of a tile
    /** Per-frame nudge [x, y] in sheet pixels so frames line up (Dev → Cut frames → Line up). Missing = [0, 0]. */
    offsets?: ([number, number] | null)[];
    /** How the frames were cut, so the editor can show the same grid again. */
    grid?: { frameWidth: number; frameHeight: number; offsetX: number; offsetY: number; gapX: number; gapY: number };
}

export type UnitSprite = SpriteSheet;

/**
 * An extra picture drawn with each soldier, e.g. a tank's turret on top of its hull.
 * Positions are in the body sprite's own pixels, so the parts line up like in the art.
 */
export interface SpriteLayer {
    name: string;
    sheet: SpriteSheet;
    /** Where the turning point sits, measured from the centre of the body picture (body pixels). */
    x: number;
    y: number;
    /** The turning point inside the layer's own picture, 0..1 (0.5, 0.5 = its middle). */
    pivot: [number, number];
    /** Draw on top of the body (true) or under it. */
    above: boolean;
    /** Size compared with the body's pixels (1 = same scale as the body art). */
    scale: number;
    /**
     * none: stays as drawn and plays its own idle/move/attack/death with the body.
     * rotate: the picture is turned to point at the target (draw it pointing the way the unit faces).
     * frames: picks one of the sheet's 'turn' frames (pre-drawn angles) to point at the target.
     * directions: plays the sheet's aim:<dir> frames to turn toward the target, fire:<dir> to shoot, and turns back after.
     */
    aim: 'none' | 'rotate' | 'frames' | 'directions';
    /** frames mode: where the first 'turn' frame points, and which way the frames go round. */
    firstDir: 'up' | 'right' | 'down' | 'left';
    clockwise: boolean;
    /** How fast it turns, degrees per second. */
    turnSpeed: number;
}

export const DEFAULT_LAYER: Omit<SpriteLayer, 'sheet'> = {
    name: 'Turret', x: 0, y: 0, pivot: [0.5, 0.5], above: true, scale: 1, aim: 'directions', firstDir: 'up', clockwise: true, turnSpeed: 240,
};
export const layerArtKey = (id: UnitId, i: number) => `unit:${id}#L${i}`;

export interface UnitStats {
    name: string;
    side: 'player' | 'enemy';
    /** Player units: which faction recruits it ('paragon' or 'ascendancy'). */
    faction: string;
    desc: string;
    /** Soldiers drawn per squad. Health is shared; soldiers fall as health drops. */
    squadSize: number;
    /** Hit points of the whole squad. */
    health: number;
    /** Percent of incoming damage blocked (0–90). */
    armor: number;
    /** Damage per shot. */
    damage: number;
    /** Shots per second. */
    fireRate: number;
    /** Reach in tiles (a base tile = 1). */
    range: number;
    /** Shots the squad carries into battle. When it runs out, the squad stops firing. */
    ammo: number;
    /** Tiles per second. */
    moveSpeed: number;
    /**
     * How much each stat drops as health is lost. 0 = never affected, 1 = falls in step
     * with health. Example: damage 0.6 → at 50% health the squad deals 70% damage.
     */
    healthEffect: Partial<Record<ScalingStat, number>>;
    // ---- recruiting (player units)
    cost: Cost;
    supply: number;
    /** Building id that trains it (a building with "trains" ticked). */
    building: string;
    reqLevel: number;
    // ---- enemy units
    /** Lowest camp level this unit defends (random bases only). */
    campLevel: number;
    // ---- art
    /** Sprite manifest key for one soldier (set automatically when `sprite` is given). */
    art: string;
    portrait?: string;
    sprite?: UnitSprite;
    /** Extra parts drawn with each soldier (turrets, weapons, effects). */
    layers?: SpriteLayer[];
}

export type UnitId = string;

export const DEFAULT_UNIT: UnitStats = {
    name: 'New Unit', side: 'player', faction: 'paragon', desc: '',
    squadSize: 5, health: 100, armor: 0, damage: 8, fireRate: 1, range: 2.6, ammo: 60, moveSpeed: 0.8,
    healthEffect: { damage: 0.6, moveSpeed: 0.25, armor: 0.4, fireRate: 0 },
    cost: { azurite: 40, power: 20 }, supply: 1, building: 'barracks', reqLevel: 1, campLevel: 1,
    art: '',
};

export const EDITABLE_STATS = ['health', 'armor', 'damage', 'fireRate', 'range', 'ammo', 'moveSpeed', 'squadSize'] as const;
export const SCALING_STATS: ScalingStat[] = ['damage', 'fireRate', 'moveSpeed', 'armor'];

/** Phaser art key used for a unit with its own sprite sheet. */
export const unitArtKey = (id: UnitId) => `unit:${id}`;

let UNITS: Record<UnitId, UnitStats> = {};
let raw: Record<UnitId, Partial<UnitStats>> = {};

function normalize(id: UnitId, u: Partial<UnitStats>): UnitStats {
    const out: UnitStats = { ...DEFAULT_UNIT, ...u, healthEffect: { ...DEFAULT_UNIT.healthEffect, ...u.healthEffect }, cost: { ...(u.cost ?? DEFAULT_UNIT.cost) } };
    if (out.sprite?.image) out.art = unitArtKey(id);
    if (out.layers) out.layers = out.layers.map(l => ({ ...DEFAULT_LAYER, ...l }));
    return out;
}

/** Replace every unit (from units.json or the dev page). */
export function setUnits(data: Record<UnitId, Partial<UnitStats>>) {
    raw = data;
    UNITS = {};
    for (const [id, u] of Object.entries(data)) if (!id.startsWith('_')) UNITS[id] = normalize(id, u);
}
/** Units exactly as stored in units.json (for saving). */
export function rawUnits() { return raw; }

export function unitIds(): UnitId[] { return Object.keys(UNITS); }
/** Player units, optionally only one faction's (art set id, e.g. 'paragon'). */
export function playerUnits(faction?: string): UnitId[] {
    return unitIds().filter(id => UNITS[id].side === 'player' && (!faction || UNITS[id].faction === faction));
}
export function enemyUnits(): UnitId[] { return unitIds().filter(id => UNITS[id].side === 'enemy'); }
export function unitExists(id: UnitId) { return !!UNITS[id]; }

/** Stats for a unit. Unknown ids (e.g. a deleted unit in an old save) get default stats. */
export function unitStats(id: UnitId): UnitStats {
    return UNITS[id] ?? { ...DEFAULT_UNIT, name: `Unknown unit (${id})` };
}

/** `stat` after health loss. hpFrac = remaining health 0..1. */
export function scaled(u: UnitStats, stat: ScalingStat, hpFrac: number) {
    const k = u.healthEffect[stat] ?? 0;
    return u[stat] * (1 - k * (1 - Math.max(0, Math.min(1, hpFrac))));
}

const DIR_HEADING = { up: 0, right: Math.PI / 2, down: Math.PI, left: Math.PI * 1.5 };
/** Which 'turn' frame (0..count-1) points closest to `heading` (radians, clockwise from screen-up). */
export function turnFrameIndex(l: Pick<SpriteLayer, 'firstDir' | 'clockwise'>, count: number, heading: number) {
    if (count <= 0) return 0;
    const rel = (heading - DIR_HEADING[l.firstDir]) * (l.clockwise ? 1 : -1);
    const i = Math.round(rel / ((Math.PI * 2) / count));
    return ((i % count) + count) % count;
}

/** Directions that have frames of this kind on a sheet. */
export function dirsWith(sh: SpriteSheet | undefined, kind: 'aim' | 'fire'): DirName[] {
    return sh ? DIRS.filter(d => sh.anims[`${kind}:${d}`]?.frames?.length) : [];
}
/** Within this many degrees of straight ahead, a part with no "forward" frames stays resting. */
const REST_CONE = 10;
/**
 * The set direction for a target at `heading` (radians, clockwise from up). null = stay resting, facing `forward`.
 * Anything clearly to one side (e.g. a target in the next column) uses that side's closest direction.
 */
export function pickDir(heading: number, available: DirName[], forward: DirName): DirName | null {
    if (!available.length) return null;
    const off = (h: number, deg: number) => Math.abs(Math.atan2(Math.sin(h - (deg * Math.PI) / 180), Math.cos(h - (deg * Math.PI) / 180)));
    if (!available.includes(forward) && off(heading, DIR_ANGLE[forward]) <= (REST_CONE * Math.PI) / 180) return null;
    let best: DirName | null = null, bd = Infinity;
    for (const c of available) {
        const a = (DIR_ANGLE[c] * Math.PI) / 180;
        const d = Math.abs(Math.atan2(Math.sin(heading - a), Math.cos(heading - a)));
        if (d < bd - 1e-6) { bd = d; best = c; }
    }
    return best;
}

/**
 * Plays a part's direction animations: turns toward a direction with aim:<dir>, holds the last frame,
 * plays fire:<dir> on each shot, and plays aim:<dir> backwards to turn back. Returns frame numbers.
 * The battle and the Dev page preview both use this, so they behave the same.
 */
export class DirAnimator {
    cur: DirName | null = null;
    private mode: 'rest' | 'turn' | 'return' | 'fire' | 'hold' = 'rest';
    private seq: number[] = [];
    private rate = 10;
    private t = 0;
    constructor(public sheet: SpriteSheet) {}

    private start(mode: 'turn' | 'return' | 'fire', seq: number[], rate: number) {
        this.mode = mode; this.seq = seq; this.rate = Math.max(1, rate || 10); this.t = 0;
        return seq[0];
    }
    private restFrame() {
        const A = this.sheet.anims;
        const idle = A.idle?.frames;
        if (idle?.length) return idle[Math.floor(this.t * Math.max(1, A.idle!.frameRate || 6)) % idle.length];
        for (const d of DIRS) { const f = A[`aim:${d}`]?.frames; if (f?.length) return f[0]; }
        return A.turn?.frames?.[0] ?? 0;
    }
    update(dt: number, want: DirName | null, fire: boolean): number {
        const A = this.sheet.anims;
        this.t += dt;
        if (this.mode === 'turn' || this.mode === 'return' || this.mode === 'fire') {
            const i = Math.floor(this.t * this.rate);
            if (i < this.seq.length) return this.seq[i];
            if (this.mode === 'return') this.cur = null;
            this.mode = this.cur ? 'hold' : 'rest';
            this.t = 0;
        }
        if (want !== this.cur) {
            const back = this.cur ? A[`aim:${this.cur}`] : undefined;
            if (back?.frames?.length) return this.start('return', [...back.frames].reverse(), back.frameRate);
            this.cur = null;
            const go = want ? A[`aim:${want}`] : undefined;
            if (want && go?.frames?.length) { this.cur = want; return this.start('turn', go.frames, go.frameRate); }
            this.mode = 'rest';
        } else if (fire) {
            const f = this.cur ? A[`fire:${this.cur}`] : A.attack;
            if (f?.frames?.length) return this.start('fire', f.frames, f.frameRate);
        }
        if (this.cur) { const a = A[`aim:${this.cur}`]!.frames; return a[a.length - 1]; }
        return this.restFrame();
    }
}
