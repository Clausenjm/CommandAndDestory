// Game content that lives in data files instead of code, so it can be edited on the Dev page:
//   public/data/units.json   every player and enemy unit (stats, portrait, sprite sheet + animations)
//   public/data/defences.json defence buildings (turrets, walls) for both sides, placed in defence grids
//   public/data/bases.json   hand-made Axiom bases
//   public/data/buildings.json  every player building (cost, production, requirements, art)
//   public/data/resources.json  resource names, colours, icons and crystal field art
//   public/data/combat.json     the damage formula and strong / weak modifiers
// While `npm run dev` runs, the Dev page saves straight into these files (and uploads images to
// public/assets/custom/). On a built copy of the game it can only download the files instead.
import type { CampBuildingKind, FieldType } from './data';
import { UnitId, UnitStats, rawDefences, rawUnits, setDefences, setUnits } from './units';
import { BuildingDef, rawBuildings, setBuildings } from './buildings';
import { ResourceDef, Res, rawResources, setResources } from './data';
import { CombatSettings, rawCombat, setCombat } from './combat';

export interface BaseTemplate {
    id: string;
    name: string;
    /** Camps of these levels use this base (one is picked at random when several match). */
    minLevel: number;
    maxLevel: number;
    buildings: { kind: CampBuildingKind; col: number; row: number }[];
    fields: { type: FieldType; col: number; row: number }[];
    /** Defenders and defence buildings (both are unit ids; defence buildings come from defences.json). */
    squads: { kind: UnitId; col: number; row: number }[];
    /** How many columns (lanes) the base is wide, 3–9. Missing = 9. */
    cols?: number;
    /**
     * Fog of war, one string per row ('#' = hidden until scouted, '.' = visible).
     * Missing = the base half (rows above the battlefield) is hidden. [] = no fog.
     */
    fog?: string[];
}

let bases: BaseTemplate[] = [];
export function baseTemplates() { return bases; }
export function setBaseTemplates(list: BaseTemplate[]) { bases = list; }
export function templatesForLevel(level: number) { return bases.filter(b => level >= b.minLevel && level <= b.maxLevel); }

const DATA_DIR = 'data/';

/** Load units.json, buildings.json and bases.json. Called once before the game starts. */
export async function loadContent() {
    const get = async (file: string) => {
        const r = await fetch(DATA_DIR + file, { cache: 'no-store' });
        if (!r.ok) throw new Error(`${file}: ${r.status}`);
        return r.json();
    };
    const [units, b, buildings, res, defences, combat] = await Promise.all([
        get('units.json'), get('bases.json').catch(() => []), get('buildings.json'), get('resources.json').catch(() => ({})),
        get('defences.json').catch(() => ({})), get('combat.json').catch(() => ({})),
    ]);
    setCombat(combat);
    setResources(res);
    setDefences(defences);
    setUnits(units);
    setBuildings(buildings);
    setBaseTemplates(Array.isArray(b) ? b : []);
}

// ---------------------------------------------------------------- saving (dev server)
let devServer: boolean | null = null;
/** True when running under `npm run dev`, which can write files into the project. */
export async function canSaveToProject() {
    if (devServer !== null) return devServer;
    try { devServer = (await fetch('/__dev/ping', { cache: 'no-store' })).ok; } catch { devServer = false; }
    return devServer;
}

async function writeFile(path: string, body: string | Blob) {
    const r = await fetch('/__dev/save?path=' + encodeURIComponent(path), { method: 'POST', body });
    if (!r.ok) throw new Error(await r.text());
}

/** JSON with short arrays (frames, anim lists) kept on one line so the files stay readable. */
export function prettyJson(data: unknown) {
    return JSON.stringify(data, null, 2).replace(/\[\s+([-\d.,\s]+?)\s+\]/g, (_m, inner: string) => `[${inner.replace(/\s+/g, ' ').trim()}]`) + '\n';
}

export function unitsJson() { return prettyJson(rawUnits()); }
export function defencesJson() { return prettyJson(rawDefences()); }
export function basesJson() { return prettyJson(bases); }
export function buildingsJson() { return prettyJson(rawBuildings()); }
export function resourcesJson() { return prettyJson(rawResources()); }
export function combatJson() { return prettyJson(rawCombat()); }
export async function saveCombat(data: Partial<CombatSettings>) {
    setCombat(data);
    if (await canSaveToProject()) await writeFile('public/data/combat.json', combatJson());
}

export async function saveResources(data: Partial<Record<Res, Partial<ResourceDef>>>) {
    setResources(data);
    if (await canSaveToProject()) await writeFile('public/data/resources.json', resourcesJson());
}

export async function saveBuildings(data: Record<string, Partial<BuildingDef>>) {
    setBuildings(data);
    if (await canSaveToProject()) await writeFile('public/data/buildings.json', buildingsJson());
}

export async function saveUnits(data: Record<UnitId, Partial<UnitStats>>) {
    setUnits(data);
    if (await canSaveToProject()) await writeFile('public/data/units.json', unitsJson());
}
export async function saveDefences(data: Record<UnitId, Partial<UnitStats>>) {
    setDefences(data);
    if (await canSaveToProject()) await writeFile('public/data/defences.json', defencesJson());
}
export async function saveBases(list: BaseTemplate[]) {
    setBaseTemplates(list);
    if (await canSaveToProject()) await writeFile('public/data/bases.json', basesJson());
}

/** Store an uploaded image. Returns the path the game should use for it. */
export async function uploadImage(file: Blob, name: string): Promise<string> {
    const safe = name.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-');
    if (await canSaveToProject()) {
        const path = `assets/custom/${safe}`;
        await writeFile('public/' + path, file);
        return `${path}?v=${Date.now().toString(36)}`; // new name each upload so the browser does not reuse an old copy
    }
    // no dev server: keep the picture inside the JSON
    return await new Promise<string>((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result as string);
        fr.onerror = rej;
        fr.readAsDataURL(file);
    });
}

/** Offer a file for download (used when there is no dev server to save to). */
export function download(name: string, text: string) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
