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

export interface SpriteAnim { frames: number[]; frameRate: number; loop: boolean; }
/** A sprite sheet cut into frames. Each frame is a rectangle [x, y, width, height] in the image.
 *  No frames = the whole image is one picture. Used by units and buildings. */
export interface SpriteSheet {
    image: string; // path from the site root (e.g. assets/custom/units/foo.png) or a data: URL
    frames: [number, number, number, number][];
    anims: Partial<Record<AnimName, SpriteAnim>>;
    scale?: number; // size multiplier (1 = fits its box)
    offsetY?: number; // nudge up (-) or down (+), as a fraction of a tile
    /** How the frames were cut, so the editor can show the same grid again. */
    grid?: { frameWidth: number; frameHeight: number; offsetX: number; offsetY: number; gapX: number; gapY: number };
}

export type UnitSprite = SpriteSheet;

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
    if (out.sprite?.frames?.length) out.art = unitArtKey(id);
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
