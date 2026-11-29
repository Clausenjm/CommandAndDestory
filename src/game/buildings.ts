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

export type BuildingKind = string;
/** Art sets = playable factions' art. 'default' is used when a faction has no art of its own. */
export const ART_SETS = ['default', 'paragon', 'ascendancy'] as const;
export type ArtSetId = (typeof ART_SETS)[number];
export const ART_SET_NAME: Record<ArtSetId, string> = { default: 'Default', paragon: 'Paragon', ascendancy: 'Ascendancy' };

export interface BuildingArt {
    icon?: string; // picture on the Construct bar
    sprite?: SpriteSheet; // picture on the base map (no frames = the whole image; an idle animation is optional)
}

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
    /** Hit points at level 1 (grows with `levelBoost` per level). */
    health: number;
    /** Each level multiplies production, storage and health by this. */
    levelBoost: number;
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
    core: false, onField: false, health: 500, levelBoost: 1.3, trains: false, art: {},
};

/** Every building, with defaults filled in. Mutated in place so imports stay valid. */
export const BUILDINGS: Record<BuildingKind, BuildingDef & { colorHex: number }> = {};
let raw: Record<BuildingKind, Partial<BuildingDef>> = {};

export function setBuildings(data: Record<BuildingKind, Partial<BuildingDef>>) {
    raw = data;
    for (const k of Object.keys(BUILDINGS)) delete BUILDINGS[k];
    for (const [id, b] of Object.entries(data)) {
        if (id.startsWith('_')) continue;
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

/** Cost to reach `level` (1 = initial construction). */
export function buildingCost(kind: BuildingKind, level: number): Cost {
    const def = BUILDINGS[kind];
    const out: Cost = {};
    if (!def) return out;
    const f = Math.pow(def.costGrowth, level - 1);
    for (const k of Object.keys(def.cost) as Res[]) out[k] = roundCost((def.cost[k] ?? 0) * f);
    return out;
}

/** Multiplier for production / storage / health at `level`. */
export function levelFactor(kind: BuildingKind, level: number) {
    return Math.pow(BUILDINGS[kind]?.levelBoost ?? 1.3, level - 1);
}
