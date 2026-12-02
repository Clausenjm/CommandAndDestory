// =====================================================================================
//  PLAYER BUILDINGS
//
//  Every building the player can construct lives in public/data/buildings.json. Edit them in
//  the game with Dev → Buildings: cost, production, storage, army supply, upgrade levels,
//  requirements, which faction can build them, icons and sprites. Missing fields use the defaults
//  below. Enemy (Axiom) camp buildings are separate: CAMP_BUILDINGS in data.ts.
// =====================================================================================
import type { Cost, Res } from './data';
import type { SpriteSheet } from './units';
import { evalFormula } from './formula';

export type BuildingKind = string;
/** Art sets = playable factions' art. 'default' is used when a faction has no art of its own. */
export const ART_SETS = ['default', 'paragon', 'ascendancy'] as const;
export type ArtSetId = (typeof ART_SETS)[number];
export const ART_SET_NAME: Record<ArtSetId, string> = { default: 'Default', paragon: 'Paragon', ascendancy: 'Ascendancy' };

export interface BuildingArt {
    icon?: string; // picture on the Construct bar
    sprite?: SpriteSheet; // picture on the base map (no frames = the whole image; an idle animation is optional)
}

/**
 * Changes the cost of a range of levels (one level when from = to). Rules are applied in order; a later one wins.
 * Each resource holds a number or a formula, e.g. "500", "base * 1.2", "+100", "-10%", "L * 250", "prev + 80".
 * Empty / missing = leave that resource alone. "0" removes it.
 * Names in formulas: L (level), base (the cost before this rule), prev (that resource at the level before),
 * from / to (this rule's levels), n (levels since `from`: 0, 1, 2…).
 */
export interface UpgradeRule { from: number; to: number; costs: Partial<Record<Res, string>>; }
export const RULE_VARS = ['L', 'level', 'base', 'prev', 'from', 'to', 'n'];

/** What a building does at each level. */
export const BUILDING_STATS = ['health', 'production', 'crystal', 'power', 'supply'] as const;
export type BuildingStat = (typeof BUILDING_STATS)[number];
export const BUILDING_STAT_LABEL: Record<BuildingStat, string> = {
    health: 'Health', production: 'Makes /min', crystal: 'Crystal storage', power: 'Power storage', supply: 'Supply',
};
/**
 * Sets a building's stats for levels from..to. Each holds a number or a formula: "900", "+10%", "start * 1.5 ^ (L - 1)".
 * Names: L (level), base (the stat before this rule: the level-1 value; supply: base + perLevel per level),
 * prev (the level before), start (its level-1 value), n (levels since from), from, to.
 */
export interface BuildingStatRule { from: number; to: number; stats: Partial<Record<BuildingStat, string>>; }

export interface BuildingDef {
    name: string;
    desc: string;
    /** Fallback drawing colour (#rrggbb) when there is no sprite. */
    color: string;
    /** Which factions can build it (art set ids). Empty = everyone. */
    factions: string[];
    /** Cost of the first level; each further level costs `costGrowth` times the one before. */
    cost: Cost;
    costGrowth: number;
    /** Custom levels and formulas for level ranges, applied on top of cost × costGrowth (see UpgradeRule). */
    upgradeRules?: UpgradeRule[];
    /** Health, production, storage and supply for level ranges (see BuildingStatRule). Without rules they stay at their level-1 values. */
    statRules?: BuildingStatRule[];
    /** Highest level it can be upgraded to. */
    maxLevel: number;
    /** Also limited to the Construction Hub's level + 2. */
    hubCap: boolean;
    /** Must have these buildings (at these levels) before it can be built. */
    requires: { building: BuildingKind; level: number }[];
    /** The base's heart: one per base, placed for free at the start, can't be demolished, sets build slots. */
    core: boolean;
    /** Must be built on a crystal field (shows harvester drones instead of the building). */
    onField: boolean;
    /** Hit points at level 1 (other levels: statRules). */
    health: number;
    /** Resource made per minute at level 1. 'field' = whatever crystal it stands on. */
    produces?: { res: Res | 'field'; perMinute: number };
    /** +pct% production for each neighbouring building of kind `from` (all 8 sides). */
    bonus?: { from: BuildingKind; pct: number };
    /** Storage added at level 1. */
    storage?: { crystal?: number; power?: number };
    /** Army supply: base at level 1, plus perLevel for each level after. */
    supply?: { base: number; perLevel: number };
    /** Units can be trained here (pick which on the unit or on this building's Dev page). */
    trains: boolean;
    art: Partial<Record<ArtSetId, BuildingArt>>;
}

export const DEFAULT_BUILDING: BuildingDef = {
    name: 'New Building', desc: '', color: '#8fa3b8', factions: [],
    cost: { verdite: 100 }, costGrowth: 1.5, maxLevel: 15, hubCap: true, requires: [],
    core: false, onField: false, health: 500, trains: false, art: {},
    statRules: [{ from: 2, to: 15, stats: { health: 'start * 1.3 ^ (L - 1)' } }],
};

/** Old files had one "× per level" (levelBoost) for health, production and storage: turn it into a formula rule. */
function migrateLevelBoost(b: Partial<BuildingDef> & { levelBoost?: number }): Partial<BuildingDef> {
    if (b.statRules !== undefined && b.levelBoost === undefined) return b;
    const { levelBoost, ...rest } = b;
    if (rest.statRules !== undefined) return rest;
    const lb = levelBoost ?? 1.3; // the old default
    const stats: BuildingStatRule['stats'] = {};
    if (lb !== 1) {
        const f = `start * ${lb} ^ (L - 1)`;
        stats.health = f;
        if (rest.produces) stats.production = f;
        if (rest.storage?.crystal) stats.crystal = f;
        if (rest.storage?.power) stats.power = f;
    }
    const max = rest.maxLevel ?? DEFAULT_BUILDING.maxLevel;
    return { ...rest, statRules: lb !== 1 && max >= 2 ? [{ from: 2, to: max, stats }] : [] };
}

/** Every building, with defaults filled in. Mutated in place so imports stay valid. */
export const BUILDINGS: Record<BuildingKind, BuildingDef & { colorHex: number }> = {};
let raw: Record<BuildingKind, Partial<BuildingDef>> = {};

export function setBuildings(data: Record<BuildingKind, Partial<BuildingDef>>) {
    raw = data;
    costCache.clear();
    for (const k of Object.keys(BUILDINGS)) delete BUILDINGS[k];
    for (const [id, b0] of Object.entries(data)) {
        if (id.startsWith('_')) continue;
        const b = (data[id] = migrateLevelBoost(b0));
        const def = { ...DEFAULT_BUILDING, ...b, cost: { ...(b.cost ?? DEFAULT_BUILDING.cost) }, requires: [...(b.requires ?? [])], art: { ...b.art } };
        BUILDINGS[id] = { ...def, colorHex: parseInt((def.color || '#8fa3b8').replace('#', ''), 16) || 0x8fa3b8 };
    }
}
export function rawBuildings() { return raw; }
export function buildingIds(): BuildingKind[] { return Object.keys(BUILDINGS); }
/** The core building (Construction Hub). */
export function coreBuilding(): BuildingKind { return buildingIds().find(k => BUILDINGS[k].core) ?? 'hub'; }
/** Can this art set / faction build it? */
export function buildableBy(kind: BuildingKind, artSet?: string) {
    const f = BUILDINGS[kind]?.factions ?? [];
    return !f.length || (!!artSet && f.includes(artSet));
}
/** Buildings shown on the Construct bar for a faction, in file order. */
export function buildOrder(artSet?: string) {
    return buildingIds().filter(k => !BUILDINGS[k].core && buildableBy(k, artSet));
}
/** Buildings that can train units. */
export function trainingBuildings() { return buildingIds().filter(k => BUILDINGS[k].trains); }
/** Art for a faction, falling back to the default art. */
export function buildingArt(kind: BuildingKind, artSet?: string): BuildingArt {
    const a = BUILDINGS[kind]?.art ?? {};
    const own = artSet ? a[artSet as ArtSetId] : undefined;
    return { icon: own?.icon ?? a.default?.icon, sprite: own?.sprite?.image ? own.sprite : a.default?.sprite };
}

export function roundCost(n: number) {
    return n < 100 ? Math.round(n) : Math.round(n / 5) * 5;
}

const RES_ORDER: Res[] = ['verdite', 'azurite', 'power', 'credits'];
const costCache = new Map<BuildingKind, Cost[]>();

/** Cost of `level` from cost × costGrowth only (before any upgrade rules). */
export function growthCost(def: Pick<BuildingDef, 'cost' | 'costGrowth'>, level: number): Cost {
    const out: Cost = {};
    const f = Math.pow(def.costGrowth, level - 1);
    for (const k of Object.keys(def.cost) as Res[]) out[k] = roundCost((def.cost[k] ?? 0) * f);
    return out;
}

/**
 * Costs for levels first..upTo with the upgrade rules applied, plus which rule set each cost.
 * `first` is the level that costs `def.cost` (1 for buildings: building it; 2 for units: their first upgrade).
 * Entry k is level first + k.
 */
export function costTable(def: Pick<BuildingDef, 'cost' | 'costGrowth' | 'upgradeRules'>, upTo: number, first = 1): { cost: Cost; rule: Partial<Record<Res, number>> }[] {
    const out: { cost: Cost; rule: Partial<Record<Res, number>> }[] = [];
    const rules = def.upgradeRules ?? [];
    for (let L = first; L <= upTo; L++) {
        const cost = growthCost(def, L - first + 1);
        const rule: Partial<Record<Res, number>> = {};
        const prev = out[out.length - 1]?.cost ?? {};
        rules.forEach((r, ri) => {
            if (L < r.from || L > r.to) return;
            for (const res of RES_ORDER) {
                const text = r.costs[res];
                if (text === undefined || !String(text).trim()) continue;
                const base = cost[res] ?? 0;
                const v = evalFormula(String(text), { L, level: L, base, prev: prev[res] ?? 0, from: r.from, to: r.to, n: L - r.from }, base);
                const val = Math.max(0, Math.round(v)); // exact: a custom level means exactly what was typed
                if (val > 0) cost[res] = val; else delete cost[res];
                rule[res] = ri;
            }
        });
        out.push({ cost, rule });
    }
    return out;
}

/** Cost to reach `level` (1 = initial construction). */
export function buildingCost(kind: BuildingKind, level: number): Cost {
    const def = BUILDINGS[kind];
    if (!def || level < 1) return {};
    if (!def.upgradeRules?.length) return growthCost(def, level);
    let t = costCache.get(kind);
    if (!t || t.length < level) {
        t = costTable(def, Math.max(level, def.maxLevel)).map(r => r.cost);
        costCache.set(kind, t);
    }
    return { ...t[level - 1] };
}

export type BuildingStatRow = { stats: Record<BuildingStat, number>; rule: Partial<Record<BuildingStat, number>> };
const tidyB = (k: BuildingStat, v: number) =>
    !Number.isFinite(v) ? 0 : k === 'production' ? Math.max(0, Math.round(v * 100) / 100) : Math.max(0, Math.round(v));

/** A building's stats at levels 1..upTo (entry k = level k + 1), plus which rule set each stat. */
export function buildingStatTable(def: BuildingDef, upTo = def.maxLevel): BuildingStatRow[] {
    const out: BuildingStatRow[] = [];
    const rules = def.statRules ?? [];
    for (let L = 1; L <= Math.max(1, upTo); L++) {
        const stats: Record<BuildingStat, number> = {
            health: tidyB('health', def.health),
            production: tidyB('production', def.produces?.perMinute ?? 0),
            crystal: tidyB('crystal', def.storage?.crystal ?? 0),
            power: tidyB('power', def.storage?.power ?? 0),
            supply: tidyB('supply', def.supply ? def.supply.base + def.supply.perLevel * (L - 1) : 0),
        };
        const rule: Partial<Record<BuildingStat, number>> = {};
        const prev = out[out.length - 1]?.stats, start = out[0]?.stats;
        rules.forEach((r, ri) => {
            if (L < r.from || L > r.to) return;
            for (const k of BUILDING_STATS) {
                const text = r.stats[k];
                if (text === undefined || !String(text).trim()) continue;
                const base = stats[k];
                const v = evalFormula(String(text), { L, level: L, base, prev: prev?.[k] ?? base, start: start?.[k] ?? base, n: L - r.from, from: r.from, to: r.to }, base);
                stats[k] = tidyB(k, v);
                rule[k] = ri;
            }
        });
        out.push({ stats, rule });
    }
    return out;
}
const bStatCache = new Map<BuildingKind, { key: string; rows: BuildingStatRow[] }>();
/** Health, production per minute, storage and supply of a building at `level` (after level boost and level rules). */
export function buildingStats(kind: BuildingKind, level: number): Record<BuildingStat, number> {
    const def = BUILDINGS[kind];
    if (!def) return { health: 0, production: 0, crystal: 0, power: 0, supply: 0 };
    const L = Math.max(1, Math.round(level));
    const key = JSON.stringify([def.health, def.produces, def.storage, def.supply, def.statRules, def.maxLevel]);
    let c = bStatCache.get(kind);
    if (!c || c.key !== key || c.rows.length < L) { c = { key, rows: buildingStatTable(def, Math.max(L, def.maxLevel)) }; bStatCache.set(kind, c); }
    return c.rows[L - 1].stats;
}
