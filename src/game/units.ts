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
import { costTable, type UpgradeRule } from './buildings';
import { evalFormula } from './formula';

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
    /** 'unit' = units.json (moves), 'defence' = defences.json (a defence building, placed in a defence grid only). Set when loading. */
    category: 'unit' | 'defence';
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
    // ---- upgrades (player units): bought on the Army / Defence screens, one level for every squad of this unit
    /** Highest level. */
    maxLevel: number;
    /** Health and damage are multiplied by this for each level above 1. */
    levelBoost: number;
    /** Cost of level 2; each level after costs `upgradeGrowth` times the one before. */
    upgradeCost: Cost;
    upgradeGrowth: number;
    /** Custom levels and formulas for level ranges, on top of the curve (same as buildings). */
    upgradeRules?: UpgradeRule[];
    /** Buildings that must be at a level before the unit can be upgraded to a level in from..to. */
    upgradeReqs: UnitUpgradeReq[];
    /** Stat changes for level ranges (range, armor, ammo…), on top of `levelBoost`. A later rule wins. */
    statRules?: StatRule[];
    // ---- enemy units
    /** Lowest camp level this unit defends (random bases only). */
    campLevel: number;
    // ---- player units: where it can be placed
    /** 'army' = attack waves, 'defence' = your base's defence grid, 'both'. Defence buildings are always 'defence'. */
    useIn: 'army' | 'defence' | 'both';
    // ---- how it meets other units (lists hold tags like "infantry" or unit ids)
    /** What kind of thing this is, so other units' rules can name it (e.g. infantry, vehicle, wall). */
    tags: string[];
    /** Stops in front of these and has to destroy them to get past. */
    blockedBy: string[];
    /** Drives straight over these (doesn't stop for them) and damages them once each time it rolls over. */
    crushes: string[];
    /** Damage dealt to each thing it drives over. */
    crushDamage: number;
    /** Shoots these first whenever they are in reach, even in the next column, and stops to kill them. */
    focus: string[];
    /** Deals more damage to these (S = the Combat tab's "strong" value). Tags or unit ids; a unit id beats a tag. */
    strongVs: string[];
    /** Deals less damage to these (S = the Combat tab's "weak" value). */
    weakVs: string[];
    /** Fog of war: how many tiles around it it uncovers (1 = the 3x3 block around it). */
    sight: number;
    /** Fog of war: tiles it uncovers around whatever it shoots (0 = just that tile, 1 = the 3x3 block around it). */
    shotReveal: number;
    // ---- art
    /** Sprite manifest key for one soldier (set automatically when `sprite` is given). */
    art: string;
    portrait?: string;
    sprite?: UnitSprite;
    /** Extra parts drawn with each soldier (turrets, weapons, effects). */
    layers?: SpriteLayer[];
}

export type UnitId = string;

/**
 * "To upgrade this unit to a level from..to, `building` must be at least `level`".
 * `level` is a number or a formula: L = the unit level being bought, n = levels since `from` (0, 1, 2…), from, to.
 * E.g. "3", "L", "L + 2", "ceil(L / 2)".
 */
export interface UnitUpgradeReq { building: string; level: string; from: number; to: number; }
export const REQ_VARS = ['L', 'level', 'n', 'from', 'to'];

/** Stats that can change with the unit's level. */
export const LEVEL_STATS = ['health', 'damage', 'range', 'armor', 'fireRate', 'ammo', 'moveSpeed', 'sight', 'shotReveal'] as const;
export type LevelStat = (typeof LEVEL_STATS)[number];
/**
 * Sets stats for unit levels from..to. Each holds a number or a formula: "3", "+0.5", "+10%", "base + 0.25 * n".
 * Names: L (level), base (the stat before this rule: the unit's stat, health/damage × level boost),
 * prev (the stat at the level before), start (its level-1 value), n (levels since from), from, to.
 */
export interface StatRule { from: number; to: number; stats: Partial<Record<LevelStat, string>>; }
export const STAT_RULE_VARS = ['L', 'level', 'base', 'prev', 'start', 'n', 'from', 'to'];

/** Tag every enemy camp building has, so rules can name them. */
export const BUILDING_TAG = 'building';
/** Tags offered in the Dev page (any word works). */
export const COMMON_TAGS = ['infantry', 'vehicle', 'heavy', 'structure', 'wall', BUILDING_TAG];

export const DEFAULT_UNIT: UnitStats = {
    category: 'unit',
    name: 'New Unit', side: 'player', faction: 'paragon', desc: '',
    squadSize: 5, health: 100, armor: 0, damage: 8, fireRate: 1, range: 2.6, ammo: 60, moveSpeed: 0.8,
    healthEffect: { damage: 0.6, moveSpeed: 0.25, armor: 0.4, fireRate: 0 },
    cost: { azurite: 40, power: 20 }, supply: 1, building: 'barracks', reqLevel: 1, campLevel: 1,
    maxLevel: 10, levelBoost: 1.15, upgradeCost: { azurite: 120, power: 60 }, upgradeGrowth: 1.5, upgradeReqs: [],
    useIn: 'army',
    tags: ['infantry'], blockedBy: ['infantry', 'vehicle', 'structure', BUILDING_TAG], crushes: [], crushDamage: 30, focus: [], strongVs: [], weakVs: [], sight: 1, shotReveal: 1,
    art: '',
};

/** Defaults for a defence building (turret, wall, bunker). */
export const DEFAULT_DEFENCE: UnitStats = {
    ...DEFAULT_UNIT,
    category: 'defence', name: 'New Turret', squadSize: 1, health: 600, armor: 30, damage: 18, fireRate: 1, range: 3, ammo: 999, moveSpeed: 0,
    healthEffect: { damage: 0.3, moveSpeed: 0, armor: 0, fireRate: 0 },
    cost: { verdite: 200, power: 60 }, supply: 0, building: '', reqLevel: 1,
    useIn: 'defence', tags: ['structure'], blockedBy: [], crushes: [], focus: [], sight: 1,
};

export const EDITABLE_STATS = ['health', 'armor', 'damage', 'fireRate', 'range', 'ammo', 'moveSpeed', 'squadSize'] as const;
export const SCALING_STATS: ScalingStat[] = ['damage', 'fireRate', 'moveSpeed', 'armor'];

/** Phaser art key used for a unit with its own sprite sheet. */
export const unitArtKey = (id: UnitId) => `unit:${id}`;

let UNITS: Record<UnitId, UnitStats> = {};
let raw: Record<UnitId, Partial<UnitStats>> = {};
let rawDef: Record<UnitId, Partial<UnitStats>> = {};

function normalize(id: UnitId, u: Partial<UnitStats>, category: 'unit' | 'defence'): UnitStats {
    const D = category === 'defence' ? DEFAULT_DEFENCE : DEFAULT_UNIT;
    const out: UnitStats = {
        ...D, ...u, category, healthEffect: { ...D.healthEffect, ...u.healthEffect }, cost: { ...(u.cost ?? D.cost) },
        tags: [...(u.tags ?? D.tags)], blockedBy: [...(u.blockedBy ?? D.blockedBy)], crushes: [...(u.crushes ?? D.crushes)], focus: [...(u.focus ?? D.focus)],
        strongVs: [...(u.strongVs ?? D.strongVs)], weakVs: [...(u.weakVs ?? D.weakVs)],
        upgradeCost: { ...(u.upgradeCost ?? D.upgradeCost) }, upgradeReqs: (u.upgradeReqs ?? D.upgradeReqs).map(r => ({ ...r })),
    };
    if (category === 'defence') { out.useIn = 'defence'; out.moveSpeed = 0; }
    if (out.sprite?.image) out.art = unitArtKey(id);
    if (out.layers) out.layers = out.layers.map(l => ({ ...DEFAULT_LAYER, ...l }));
    return out;
}
function rebuild() {
    UNITS = {};
    for (const [id, u] of Object.entries(raw)) if (!id.startsWith('_')) UNITS[id] = normalize(id, u, 'unit');
    for (const [id, u] of Object.entries(rawDef)) if (!id.startsWith('_') && !UNITS[id]) UNITS[id] = normalize(id, u, 'defence');
}

/** Replace every unit (from units.json or the dev page). */
export function setUnits(data: Record<UnitId, Partial<UnitStats>>) { raw = data; rebuild(); }
/** Replace every defence building (from defences.json or the dev page). */
export function setDefences(data: Record<UnitId, Partial<UnitStats>>) { rawDef = data; rebuild(); }
/** Units exactly as stored in units.json (for saving). */
export function rawUnits() { return raw; }
/** Defence buildings exactly as stored in defences.json. */
export function rawDefences() { return rawDef; }

export function unitIds(): UnitId[] { return Object.keys(UNITS); }
const isUnit = (id: UnitId) => UNITS[id].category === 'unit';
/** Player units (not defence buildings), optionally only one faction's (art set id, e.g. 'paragon'). */
export function playerUnits(faction?: string): UnitId[] {
    return unitIds().filter(id => isUnit(id) && UNITS[id].side === 'player' && (!faction || UNITS[id].faction === faction));
}
/** Enemy units (not defence buildings). */
export function enemyUnits(): UnitId[] { return unitIds().filter(id => isUnit(id) && UNITS[id].side === 'enemy'); }
/** Defence buildings for one side (player ones optionally for one faction). */
export function defenceIds(side: 'player' | 'enemy', faction?: string): UnitId[] {
    return unitIds().filter(id => !isUnit(id) && UNITS[id].side === side && (side === 'enemy' || !faction || UNITS[id].faction === faction));
}
/** Player units that go in the attack waves. */
export function armyUnits(faction?: string) { return playerUnits(faction).filter(id => UNITS[id].useIn !== 'defence'); }
/** Player units and defence buildings that can go in the base's defence grid. */
export function defenceGridUnits(faction?: string) {
    return [...playerUnits(faction).filter(id => UNITS[id].useIn !== 'army'), ...defenceIds('player', faction)];
}
/** Every tag in use, plus the common ones (for the Dev page). */
export function allTags(): string[] {
    const set = new Set(COMMON_TAGS);
    for (const u of Object.values(UNITS)) u.tags.forEach(t => set.add(t));
    return [...set];
}
/** Does a rule list (tags and unit ids) name this thing? */
export function ruleMatch(list: string[], id: string, tags: string[]) {
    if (!list.length) return false;
    for (const x of list) if (x === id || tags.includes(x)) return true;
    return false;
}
export function unitExists(id: UnitId) { return !!UNITS[id]; }

/** Stats for a unit. Unknown ids (e.g. a deleted unit in an old save) get default stats. */
export function unitStats(id: UnitId): UnitStats {
    return UNITS[id] ?? { ...DEFAULT_UNIT, name: `Unknown unit (${id})` };
}
export function isDefence(id: UnitId) { return UNITS[id]?.category === 'defence';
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

// ---------------------------------------------------------------- unit levels
/** Upgrade costs for levels 2..upTo (entry k = level k + 2), with custom levels and formulas applied. */
export function unitUpgradeTable(u: Pick<UnitStats, 'upgradeCost' | 'upgradeGrowth' | 'upgradeRules' | 'maxLevel'>, upTo = u.maxLevel) {
    return costTable({ cost: u.upgradeCost, costGrowth: u.upgradeGrowth, upgradeRules: u.upgradeRules }, upTo, 2);
}
const upCache = new Map<string, { key: string; costs: Cost[] }>();
/** Cost to upgrade a unit to `level` (2 or more). */
export function unitUpgradeCost(id: UnitId, level: number): Cost {
    const u = unitStats(id);
    if (level < 2) return {};
    const key = JSON.stringify([u.upgradeCost, u.upgradeGrowth, u.upgradeRules, u.maxLevel]);
    let c = upCache.get(id);
    if (!c || c.key !== key || c.costs.length < level - 1) {
        c = { key, costs: unitUpgradeTable(u, Math.max(level, u.maxLevel)).map(r => r.cost) };
        upCache.set(id, c);
    }
    return { ...c.costs[level - 2] };
}
/** Building levels needed to upgrade a unit to `level` (the highest per building when several rules apply). */
export function unitLevelReqs(u: Pick<UnitStats, 'upgradeReqs'>, level: number): { building: string; level: number }[] {
    const need = new Map<string, number>();
    for (const r of u.upgradeReqs) {
        if (!r.building || level < r.from || level > r.to) continue;
        const v = Math.round(evalFormula(String(r.level), { L: level, level, n: level - r.from, from: r.from, to: r.to }, NaN));
        if (Number.isFinite(v) && v > 0) need.set(r.building, Math.max(need.get(r.building) ?? 0, v));
    }
    return [...need].map(([building, lv]) => ({ building, level: lv }));
}
/** Health / damage multiplier at a unit level. */
export function unitLevelFactor(u: Pick<UnitStats, 'levelBoost'>, level: number) {
    return Math.pow(u.levelBoost || 1, Math.max(0, level - 1));
}

/** How a stat is rounded / limited after a level rule. */
function tidyStat(k: LevelStat, v: number) {
    if (!Number.isFinite(v)) return 0;
    if (k === 'health' || k === 'ammo' || k === 'sight' || k === 'shotReveal') return Math.max(0, Math.round(v));
    if (k === 'armor') return Math.max(0, Math.min(90, Math.round(v * 10) / 10));
    return Math.max(0, Math.round(v * 100) / 100);
}
export type StatRow = { stats: Record<LevelStat, number>; rule: Partial<Record<LevelStat, number>> };
/** A unit's stats at levels 1..upTo (entry k = level k + 1), plus which rule set each stat. */
export function unitStatTable(u: UnitStats, upTo = u.maxLevel): StatRow[] {
    const out: StatRow[] = [];
    const rules = u.statRules ?? [];
    for (let L = 1; L <= Math.max(1, upTo); L++) {
        const f = unitLevelFactor(u, L);
        const stats = {} as Record<LevelStat, number>;
        const rule: Partial<Record<LevelStat, number>> = {};
        for (const k of LEVEL_STATS) stats[k] = k === 'health' || k === 'damage' ? tidyStat(k, u[k] * f) : u[k];
        const prev = out[out.length - 1]?.stats, start = out[0]?.stats;
        rules.forEach((r, ri) => {
            if (L < r.from || L > r.to) return;
            for (const k of LEVEL_STATS) {
                const text = r.stats[k];
                if (text === undefined || !String(text).trim()) continue;
                const base = stats[k];
                const v = evalFormula(String(text), { L, level: L, base, prev: prev?.[k] ?? base, start: start?.[k] ?? base, n: L - r.from, from: r.from, to: r.to }, base);
                stats[k] = tidyStat(k, v);
                rule[k] = ri;
            }
        });
        out.push({ stats, rule });
    }
    return out;
}
const statCache = new Map<string, { key: string; rows: StatRow[] }>();
/** The unit's stats at a level (health, damage, range… after level boost and level rules). */
export function unitStatsAt(id: UnitId, level: number): UnitStats {
    const u = unitStats(id);
    const L = Math.max(1, Math.min(u.maxLevel, Math.round(level)));
    if (L === 1 && !u.statRules?.length) return u;
    const key = JSON.stringify([LEVEL_STATS.map(k => u[k]), u.levelBoost, u.statRules, u.maxLevel]);
    let c = statCache.get(id);
    if (!c || c.key !== key) { c = { key, rows: unitStatTable(u) }; statCache.set(id, c); }
    return { ...u, ...c.rows[L - 1].stats };
}
/** Columns to each side a unit can shoot into: its range rounded down, at least 1 (range 2.5 → 2). */
export function reachCols(range: number) { return Math.max(1, Math.floor(range + 1e-6)); }
