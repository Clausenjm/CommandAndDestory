// Static game data: resources, buildings, units, enemy structures.
// All numbers are tuned for a fast prototype (rates are per second).

export type Res = 'verdite' | 'azurite' | 'power' | 'credits';
export type Cost = Partial<Record<Res, number>>;
export type FieldType = 'verdite' | 'azurite';
import type { SpriteSheet } from './units';

/** How a resource looks. The ids above stay fixed; names, colours and pictures come from public/data/resources.json (Dev → Resources). */
export interface ResourceDef {
    name: string;
    color: string; // #rrggbb
    icon?: string; // small picture shown next to amounts (else a coloured gem)
    fieldSprite?: SpriteSheet; // crystals only: the field on the map
}
export const RES_IDS: Res[] = ['verdite', 'azurite', 'power', 'credits'];
export const FIELD_TYPES: FieldType[] = ['verdite', 'azurite'];
export const RES_INFO: Record<Res, ResourceDef & { hex: number }> = {
    verdite: { name: 'Verdite', color: '#5ee06a', hex: 0x5ee06a },
    azurite: { name: 'Azurite', color: '#5fa8ff', hex: 0x5fa8ff },
    power: { name: 'Power', color: '#ffd84a', hex: 0xffd84a },
    credits: { name: 'Credits', color: '#e9eef5', hex: 0xe9eef5 },
};
let rawRes: Partial<Record<Res, Partial<ResourceDef>>> = {};
export function setResources(data: Partial<Record<Res, Partial<ResourceDef>>>) {
    rawRes = data;
    for (const k of RES_IDS) {
        const d = { ...RES_INFO[k], ...data[k] };
        RES_INFO[k] = { ...d, hex: parseInt((d.color || '#ffffff').replace('#', ''), 16) || 0xffffff };
    }
}
export function rawResources() { return rawRes; }
/** Display name of a resource. */
export const resName = (r: Res) => RES_INFO[r].name;

export const GRID_COLS = 9;
export const GRID_ROWS = 8;

// ---------------------------------------------------------------- factions
export type FactionId = 'aegis' | 'ember';
export const FACTIONS: Record<FactionId, { name: string; tagline: string; color: string; hex: number; bonus: string; artSet: string }> = {
    aegis: {
        name: 'Aegis Directorate',
        tagline: 'Disciplined frontier engineers who fortify every crystal field they claim.',
        color: '#3fb6ff',
        hex: 0x3fb6ff,
        bonus: '+10% Power production',
        artSet: 'paragon', // building art: manifest keys ending in "@paragon"
    },
    ember: {
        name: 'Ember Syndicate',
        tagline: 'Fast-moving salvage crews who turn raw shards into hard currency.',
        color: '#ff6a3d',
        hex: 0xff6a3d,
        bonus: '+10% Credit production',
        artSet: 'ascendancy', // the red mechanical faction's art and units
    },
};

// ---------------------------------------------------------------- buildings
// Player buildings live in public/data/buildings.json (see buildings.ts / Dev → Buildings).
export { BUILDINGS, buildingCost, buildOrder, roundCost } from './buildings';
export type { BuildingDef, BuildingKind } from './buildings';

export const HUB_MAX_LEVEL = 15;

// ---------------------------------------------------------------- raider (Axiom) camps
// Units live in units.ts. These are the buildings inside an Axiom camp.
export type CampBuildingKind = 'command' | 'storage' | 'energy' | 'reactor' | 'processing' | 'extractor' | 'infantry';

export interface CampBuildingDef {
    kind: CampBuildingKind;
    name: string;
    health: number;
    armor: number; // percent of damage blocked
    lootWeight: number; // share of the camp's loot carried by this building
    art: string; // sprite manifest key
}

export const CAMP_BUILDINGS: Record<CampBuildingKind, CampBuildingDef> = {
    command: { kind: 'command', name: 'Axiom Command Center', health: 600, armor: 20, lootWeight: 3, art: 'axiom-command' },
    storage: { kind: 'storage', name: 'Resource Storage', health: 300, armor: 10, lootWeight: 3, art: 'axiom-storage' },
    energy: { kind: 'energy', name: 'Energy Storage', health: 260, armor: 10, lootWeight: 2, art: 'axiom-energy' },
    reactor: { kind: 'reactor', name: 'Energy Reactor', health: 260, armor: 10, lootWeight: 1.5, art: 'axiom-reactor' },
    processing: { kind: 'processing', name: 'Processing Facility', health: 280, armor: 10, lootWeight: 2, art: 'axiom-processing' },
    extractor: { kind: 'extractor', name: 'Nanomatter Extractor', health: 200, armor: 5, lootWeight: 1, art: 'axiom-extractor' },
    infantry: { kind: 'infantry', name: 'Infantry Facility', health: 320, armor: 15, lootWeight: 1, art: 'axiom-infantry' },
};

export function campName(level: number) {
    if (level >= 9) return 'Axiom Fortress';
    if (level >= 5) return 'Axiom Outpost';
    return 'Axiom Camp';
}

export function attackCost(level: number) {
    return 1 + Math.ceil(level / 3);
}

export const CP_MAX = 12;
export const CP_REGEN_SECONDS = 20;
export const ATTACK_RANGE = 9;
export const WORLD_SIZE = 50;
