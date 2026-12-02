// Game state, economy, actions, persistence. Shared by React (HUD) and Phaser (rendering).
import {
    ATTACK_RANGE, BUILDINGS, BuildingKind, Cost, CP_MAX, CP_REGEN_SECONDS, FACTIONS, FactionId, FieldType,
    GRID_COLS, GRID_ROWS, HUB_MAX_LEVEL, Res, WORLD_SIZE, attackCost, buildingCost, campName, resName,
} from './data';
import { BattleResult, Camp, FIELD_W, TILE_STRIDE, WAVES, rng, simulate } from './battle';
import { UnitId, defenceGridUnits, isDefence, playerUnits, unitExists, unitLevelReqs, unitStats, unitStatsAt, unitUpgradeCost } from './units';
import { buildableBy, buildingStats, coreBuilding } from './buildings';

export interface Tile { field: FieldType | null; b: { kind: BuildingKind; level: number } | null; }
/** One squad in the army formation or defence grid. hp = health left (0..1). level: its own level (missing = 1). */
export interface Squad { id: number; kind: UnitId; hp: number; level?: number; }
/** Where a placed squad is: the attack waves or the defence grid. */
export type SquadPlace = 'army' | 'defence';
/** Formation slots: index = wave * 9 + column (4 waves x 9 columns). */
export const SLOTS = WAVES * FIELD_W;
/** Your base's defence grid: 9 columns x DEF_ROWS rows in front of the base. Index = row * 9 + column (row 0 = next to the base). */
export const DEF_ROWS = 4;
export const DEF_SLOTS = DEF_ROWS * FIELD_W;

export interface GameState {
    v: 1;
    name: string;
    faction: FactionId;
    res: Record<Res, number>;
    grid: Tile[][]; // [row][col]
    formation: (Squad | null)[];
    /** Defence grid: defence units and defence buildings (see DEF_SLOTS). */
    defence: (Squad | null)[];
    /** 2 = fog / scouting tile numbers use TILE_STRIDE (older saves used 9). */
    tileFmt?: 2;
    nextId: number;
    cp: number;
    camps: Camp[];
    home: { x: number; y: number };
    objective: number;
    stats: { battles: number; victories: number };
    lastTime: number;
}

export type View = 'base' | 'world' | 'prep' | 'battle';
export type Panel = 'info' | 'army' | 'goals';

export interface UiState {
    view: View;
    panel: Panel;
    buildKind: BuildingKind | null;
    selected: { r: number; c: number } | null;
    hover: { r: number; c: number; sx: number; sy: number } | null;
    selectedCamp: number | null;
    armyOpen: boolean; // Army formation page over the base
    defenceOpen: boolean; // Defence grid page over the base
    devOpen: boolean; // Dev page (units, sprites, bases)
    prepCamp: number | null; // camp being set up for attack (view 'prep')
    battle: BattleResult | null;
    battleDone: boolean;
    battleSpeed: number;
    battleSkip: boolean;
    battleFollow: boolean; // battle camera follows your front line
    /** Bases wider than your formation: the camp column your first formation column attacks (null = the middle). */
    attackStart: number | null;
    /** The placed squad shown in the upgrade panel (Army / Defence / attack setup). */
    squadSel: { place: SquadPlace; id: number } | null;
    toasts: { id: number; text: string; kind: 'ok' | 'err' | 'info' }[];
}

const SAVE_KEY = 'shardfall-save-v1';

// ---------------------------------------------------------------- objectives
export interface Objective { text: string; reward: Cost; done: (s: GameState) => boolean; }
const count = (s: GameState, kind: BuildingKind, field?: FieldType) =>
    s.grid.flat().filter(t => t.b?.kind === kind && (!field || t.field === field)).length;

export const OBJECTIVES: Objective[] = [
    { get text() { return `Build an Extractor on ${resName('verdite')} crystals`; }, reward: { verdite: 150 }, done: s => count(s, 'extractor', 'verdite') >= 1 },
    { text: 'Build a Generator', reward: { power: 150 }, done: s => count(s, 'generator') >= 1 },
    { get text() { return `Build an Extractor on ${resName('azurite')} crystals`; }, reward: { azurite: 150 }, done: s => count(s, 'extractor', 'azurite') >= 1 },
    { text: 'Build a Refinery next to a Generator', reward: { credits: 150 }, done: s => economy(s).tiles.some(t => t.kind === 'refinery' && t.bonusCount > 0) },
    { text: 'Build Barracks', reward: { azurite: 200, power: 100 }, done: s => count(s, 'barracks') >= 1 },
    { text: 'Recruit 4 squads (Army)', reward: { azurite: 150 }, done: s => s.formation.filter(Boolean).length >= 4 },
    { text: 'Open the World map and defeat an Axiom Camp', reward: { verdite: 300, credits: 200 }, done: s => s.stats.victories >= 1 },
    { text: 'Upgrade your Construction Hub to level 2', reward: { verdite: 400, power: 200 }, done: s => hubLevel(s) >= 2 },
    { text: 'Build a Vehicle Bay', reward: { azurite: 300 }, done: s => count(s, 'vehiclebay') >= 1 },
    { text: 'Defeat 5 Axiom bases', reward: { credits: 800 }, done: s => s.stats.victories >= 5 },
];

// ---------------------------------------------------------------- economy
export function hubLevel(s: GameState) {
    for (const row of s.grid) for (const t of row) if (t.b && BUILDINGS[t.b.kind]?.core) return t.b.level;
    return 1;
}
/** Art set of the player's faction ('paragon' / 'ascendancy'). */
export function artSetOf(s: GameState) { return FACTIONS[s.faction].artSet; }

export interface TileEcon { r: number; c: number; kind: BuildingKind; res: Res | null; rate: number; bonusCount: number; bonusPct: number; }
export interface Economy {
    rates: Record<Res, number>;
    capCrystal: number;
    capPower: number;
    slotsUsed: number;
    slotsMax: number;
    supplyUsed: number;
    supplyMax: number;
    tiles: TileEcon[];
    baseLevel: number;
}

const neighbors = (s: GameState, r: number, c: number) => {
    const out: Tile[] = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const t = s.grid[r + dr]?.[c + dc];
        if (t) out.push(t);
    }
    return out;
};

export function economy(s: GameState): Economy {
    const hub = hubLevel(s);
    const rates: Record<Res, number> = { verdite: 0.25, azurite: 0.15, power: 0.25, credits: 0.1 };
    let capCrystal = 2000 + 800 * (hub - 1);
    let capPower = 2000 + 800 * (hub - 1);
    let slotsUsed = 0, supplyMax = 0, levelSum = 0, nBuild = 0;
    const tiles: TileEcon[] = [];

    // every building's effect comes from its entry in buildings.json
    s.grid.forEach((row, r) => row.forEach((t, c) => {
        if (!t.b) return;
        const { kind, level } = t.b;
        const def = BUILDINGS[kind];
        levelSum += level; nBuild++;
        if (!def) return; // a building that was deleted on the Dev page: it just sits there
        if (!def.core) slotsUsed++;
        const st = buildingStats(kind, level);
        let res: Res | null = null, rate = 0, bonusCount = 0, bonusPct = 0;
        if (def.produces) {
            res = def.produces.res === 'field' ? (t.field ?? 'verdite') : def.produces.res;
            if (def.bonus) {
                const from = def.bonus.from;
                bonusCount = neighbors(s, r, c).filter(n => n.b?.kind === from).length;
                bonusPct = def.bonus.pct * bonusCount;
            }
            rate = (st.production / 60) * (1 + bonusPct / 100);
        }
        capCrystal += st.crystal;
        capPower += st.power;
        supplyMax += st.supply;
        if (res) rates[res] += rate;
        tiles.push({ r, c, kind, res, rate, bonusCount, bonusPct });
    }));
    if (s.faction === 'aegis') rates.power *= 1.1;
    if (s.faction === 'ember') rates.credits *= 1.1;
    const supplyUsed = s.formation.reduce((n, q) => n + (q ? unitStats(q.kind).supply : 0), 0);
    return {
        rates, capCrystal, capPower, slotsUsed, slotsMax: 5 + 2 * hub,
        supplyUsed, supplyMax, tiles, baseLevel: nBuild ? levelSum / nBuild : 1,
    };
}

export function capFor(e: Economy, r: Res) {
    return r === 'credits' ? Infinity : r === 'power' ? e.capPower : e.capCrystal;
}

/** A placed squad's level (each squad starts at 1 and is upgraded on its own). */
export function squadLevel(q: Squad) {
    return Math.max(1, Math.min(unitStats(q.kind).maxLevel, q.level ?? 1));
}
/** A placed squad's stats at its level. */
export function squadStats(q: Squad) {
    return unitStatsAt(q.kind, squadLevel(q));
}

/** Highest level a building can reach right now: its own max, and (usually) the Construction Hub's level + 2. */
export function maxLevelFor(s: GameState, kind: BuildingKind) {
    const def = BUILDINGS[kind];
    if (!def) return 1;
    const own = def.core ? Math.min(def.maxLevel, HUB_MAX_LEVEL) : def.maxLevel;
    return def.hubCap && !def.core ? Math.min(own, hubLevel(s) + 2) : own;
}

export function buildingLevelMax(s: GameState, kind: BuildingKind) {
    return s.grid.flat().filter(t => t.b?.kind === kind).reduce((m, t) => Math.max(m, t.b!.level), 0);
}

// ---------------------------------------------------------------- world
function makeCamp(s: GameState, r: () => number): Camp {
    for (let tries = 0; tries < 200; tries++) {
        const x = Math.floor(r() * WORLD_SIZE), y = Math.floor(r() * WORLD_SIZE);
        const d = Math.hypot(x - s.home.x, y - s.home.y);
        if (d < 3) continue;
        if (s.camps.some(c => Math.hypot(c.x - x, c.y - y) < 3)) continue;
        const level = Math.max(1, Math.min(14, 1 + Math.floor(d / 3.5) + (r() < 0.3 ? 1 : 0)));
        return { id: s.nextId++, x, y, level, seed: Math.floor(r() * 1e9) };
    }
    return { id: s.nextId++, x: 0, y: 0, level: 1, seed: 1 };
}

function newState(name: string, faction: FactionId): GameState {
    const seed = Date.now() % 1e9;
    const r = rng(seed);
    const grid: Tile[][] = Array.from({ length: GRID_ROWS }, () =>
        Array.from({ length: GRID_COLS }, () => ({ field: null, b: null } as Tile)));
    // crystal clusters
    const seedField = (type: FieldType, n: number, cr: number, cc: number) => {
        let placed = 0, guard = 0;
        while (placed < n && guard++ < 200) {
            const rr = Math.max(0, Math.min(GRID_ROWS - 1, cr + Math.round((r() - 0.5) * 4)));
            const cc2 = Math.max(0, Math.min(GRID_COLS - 1, cc + Math.round((r() - 0.5) * 4)));
            if ((rr === 3 && cc2 === 4) || grid[rr][cc2].field) continue;
            grid[rr][cc2].field = type; placed++;
        }
    };
    seedField('verdite', 4, 1 + Math.floor(r() * 2), 1 + Math.floor(r() * 3));
    seedField('verdite', 3, 5 + Math.floor(r() * 2), 5 + Math.floor(r() * 3));
    seedField('azurite', 3, 1 + Math.floor(r() * 2), 5 + Math.floor(r() * 3));
    seedField('azurite', 3, 5 + Math.floor(r() * 2), 1 + Math.floor(r() * 3));
    grid[3][4].b = { kind: coreBuilding(), level: 1 };

    const s: GameState = {
        v: 1, name, faction,
        res: { verdite: 600, azurite: 300, power: 300, credits: 100 },
        grid, formation: Array(SLOTS).fill(null), defence: Array(DEF_SLOTS).fill(null), tileFmt: 2, nextId: 1, cp: 6, camps: [],
        home: { x: Math.floor(WORLD_SIZE / 2), y: Math.floor(WORLD_SIZE / 2) },
        objective: 0, stats: { battles: 0, victories: 0 }, lastTime: Date.now(),
    };
    // guarantee a few easy camps right next door
    for (const [dx, dy] of [[3, 1], [-2, 3], [1, -4]]) {
        s.camps.push({ id: s.nextId++, x: s.home.x + dx, y: s.home.y + dy, level: 1, seed: Math.floor(r() * 1e9) });
    }
    for (let i = 0; i < 34; i++) s.camps.push(makeCamp(s, r));
    return s;
}

// ---------------------------------------------------------------- store
type Listener = () => void;

class Store {
    state: GameState | null = null;
    ui: UiState = {
        view: 'base', panel: 'goals', buildKind: null, selected: null, hover: null, selectedCamp: null,
        armyOpen: false, defenceOpen: false, devOpen: false, prepCamp: null,
        battle: null, battleDone: false, battleSpeed: 2, battleSkip: false, battleFollow: true, attackStart: null, squadSel: null, toasts: [],
    };
    version = 0;
    layoutVersion = 0; // bumps when buildings/camps change (Phaser redraw)
    private listeners = new Set<Listener>();
    private toastId = 0;
    private saveTimer = 0;

    subscribe = (fn: Listener) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
    getVersion = () => this.version;
    notify(layout = false) {
        this.version++;
        if (layout) this.layoutVersion++;
        this.listeners.forEach(f => f());
    }
    setUi(patch: Partial<UiState>, layout = false) { this.ui = { ...this.ui, ...patch }; this.notify(layout); }

    toast(text: string, kind: 'ok' | 'err' | 'info' = 'info') {
        const id = ++this.toastId;
        this.setUi({ toasts: [...this.ui.toasts, { id, text, kind }].slice(-4) });
        setTimeout(() => this.setUi({ toasts: this.ui.toasts.filter(t => t.id !== id) }), 3200);
    }

    // ---- lifecycle
    load(): boolean {
        try {
            const raw = localStorage.getItem(SAVE_KEY);
            if (!raw) return false;
            const s = JSON.parse(raw) as GameState;
            if (s.v !== 1) return false;
            migrate(s);
            this.state = s;
            const away = Math.min(8 * 3600, (Date.now() - s.lastTime) / 1000);
            if (away > 5) {
                const before = { ...s.res };
                this.tick(away);
                const gained = (Object.keys(before) as Res[])
                    .map(k => Math.floor(s.res[k] - before[k])).reduce((a, b) => a + b, 0);
                if (gained > 0) setTimeout(() => this.toast(`Welcome back! Your base produced ${gained.toLocaleString()} resources while you were away.`, 'ok'), 500);
            }
            this.notify(true);
            return true;
        } catch { return false; }
    }
    save() { if (this.state) { this.state.lastTime = Date.now(); localStorage.setItem(SAVE_KEY, JSON.stringify(this.state)); } }
    newGame(name: string, faction: FactionId) {
        this.state = newState(name || 'Commander', faction);
        this.ui = { ...this.ui, view: 'base', panel: 'goals', selected: null, buildKind: null };
        this.save();
        this.notify(true);
    }
    reset() { localStorage.removeItem(SAVE_KEY); this.state = null; this.notify(true); }

    tick(dt: number) {
        const s = this.state;
        if (!s) return;
        const e = economy(s);
        for (const k of Object.keys(s.res) as Res[]) {
            const cap = capFor(e, k);
            if (s.res[k] < cap) s.res[k] = Math.min(cap, s.res[k] + e.rates[k] * dt);
        }
        s.cp = Math.min(CP_MAX, s.cp + dt / CP_REGEN_SECONDS);
        for (const q of s.formation) if (q) q.hp = Math.min(1, q.hp + dt * 0.012);
        for (const q of s.defence) if (q) q.hp = Math.min(1, q.hp + dt * 0.012);
        this.checkObjective();
        this.saveTimer += dt;
        if (this.saveTimer > 5) { this.saveTimer = 0; this.save(); }
        this.notify();
    }

    private checkObjective() {
        const s = this.state!;
        const o = OBJECTIVES[s.objective];
        if (o && o.done(s)) {
            this.gain(o.reward);
            s.objective++;
            this.toast(`Objective complete: ${o.text}  (+${fmtCost(o.reward)})`, 'ok');
        }
    }

    // ---- helpers
    canAfford(cost: Cost) { const s = this.state!; return (Object.keys(cost) as Res[]).every(k => s.res[k] >= (cost[k] ?? 0)); }
    pay(cost: Cost) { const s = this.state!; for (const k of Object.keys(cost) as Res[]) s.res[k] -= cost[k] ?? 0; }
    gain(cost: Cost) {
        const s = this.state!; const e = economy(s);
        for (const k of Object.keys(cost) as Res[]) s.res[k] = Math.min(Math.max(capFor(e, k), s.res[k]), s.res[k] + (cost[k] ?? 0));
    }
    private fail(msg: string) { this.toast(msg, 'err'); return false; }

    // ---- base actions
    buildBlockReason(kind: BuildingKind, r: number, c: number): string | null {
        const s = this.state!; const t = s.grid[r]?.[c];
        const def = BUILDINGS[kind];
        if (!t) return 'Outside base';
        if (t.b) return 'Tile occupied';
        if (!def) return 'Unknown building';
        if (def.onField && !t.field) return 'Must be placed on a crystal field';
        if (!def.onField && t.field) return 'Crystal fields only hold Extractors';
        return this.buildLockReason(kind);
    }
    /** First unmet "requires" entry of a building, as text (null when all are met). */
    requirementMissing(kind: BuildingKind): string | null {
        const s = this.state!; const def = BUILDINGS[kind];
        if (!def) return 'Unknown building';
        if (!buildableBy(kind, artSetOf(s))) return 'Not available to your faction';
        for (const rq of def.requires) {
            if (buildingLevelMax(s, rq.building) < rq.level) {
                const n = BUILDINGS[rq.building]?.name ?? rq.building;
                return `Requires ${n}${rq.level > 1 ? ' level ' + rq.level : ''}`;
            }
        }
        return null;
    }
    buildLockReason(kind: BuildingKind): string | null {
        const s = this.state!; const e = economy(s);
        const req = this.requirementMissing(kind);
        if (req) return req;
        if (BUILDINGS[kind].core && buildingLevelMax(s, kind) > 0) return 'Only one allowed';
        if (e.slotsUsed >= e.slotsMax) return 'No free build slots – upgrade the Construction Hub';
        if (!this.canAfford(buildingCost(kind, 1))) return 'Not enough resources';
        return null;
    }
    build(kind: BuildingKind, r: number, c: number) {
        const why = this.buildBlockReason(kind, r, c);
        if (why) return this.fail(why);
        this.pay(buildingCost(kind, 1));
        this.state!.grid[r][c].b = { kind, level: 1 };
        this.toast(`${BUILDINGS[kind]?.name ?? kind} constructed`, 'ok');
        this.checkObjective();
        this.save();
        this.notify(true);
        return true;
    }
    upgradeBlockReason(r: number, c: number): string | null {
        const s = this.state!; const b = s.grid[r][c].b;
        if (!b) return 'Nothing here';
        const max = maxLevelFor(s, b.kind);
        const def = BUILDINGS[b.kind];
        if (!def) return 'Unknown building';
        if (b.level >= max) return b.level >= def.maxLevel || def.core ? 'Max level' : `Upgrade the Construction Hub first (max Lv ${max})`;
        if (!this.canAfford(buildingCost(b.kind, b.level + 1))) return 'Not enough resources';
        return null;
    }
    upgrade(r: number, c: number) {
        const why = this.upgradeBlockReason(r, c);
        if (why) return this.fail(why);
        const b = this.state!.grid[r][c].b!;
        this.pay(buildingCost(b.kind, b.level + 1));
        b.level++;
        this.toast(`${BUILDINGS[b.kind]?.name ?? b.kind} upgraded to level ${b.level}`, 'ok');
        this.checkObjective();
        this.save();
        this.notify(true);
        return true;
    }
    sell(r: number, c: number) {
        const s = this.state!; const b = s.grid[r][c].b;
        if (!b || BUILDINGS[b.kind]?.core) return this.fail('Cannot demolish this');
        const refund = buildingCost(b.kind, b.level);
        for (const k of Object.keys(refund) as Res[]) refund[k] = Math.round((refund[k] ?? 0) * 0.5);
        s.grid[r][c].b = null;
        this.gain(refund);
        this.ui = { ...this.ui, selected: null };
        this.toast(`Demolished. Refunded ${fmtCost(refund)}`, 'info');
        this.save();
        this.notify(true);
        return true;
    }

    // ---- army (formation of 4 waves x 9 columns)
    recruitBlockReason(kind: UnitId): string | null {
        const s = this.state!; const u = unitStats(kind); const e = economy(s);
        if (!unitExists(kind) || u.side !== 'player') return 'Unknown unit';
        if (u.faction !== artSetOf(s)) return 'Another faction\'s unit';
        if (u.category === 'defence' || u.useIn === 'defence') return 'Defence only – place it in the Defence grid';
        const req = this.unitRequirement(kind);
        if (req) return req;
        if (e.supplyUsed + u.supply > e.supplyMax) return 'Army supply full – upgrade Barracks / Vehicle Bay';
        if (!this.canAfford(u.cost)) return 'Not enough resources';
        return null;
    }
    /** The building a unit or defence needs, as text (null when it is met or it needs none). */
    unitRequirement(kind: UnitId): string | null {
        const s = this.state!; const u = unitStats(kind);
        if (!u.building) return null;
        if (buildingLevelMax(s, u.building) < u.reqLevel) return `Requires ${BUILDINGS[u.building]?.name ?? u.building}${u.reqLevel > 1 ? ' level ' + u.reqLevel : ''}`;
        return null;
    }
    /** The squad in a formation / defence slot. */
    squadAt(place: SquadPlace, slot: number): Squad | null {
        const s = this.state!;
        return (place === 'army' ? s.formation : s.defence)[slot] ?? null;
    }
    /** Why a placed squad can't be upgraded to its next level right now (null = it can). */
    squadUpgradeBlockReason(place: SquadPlace, slot: number): string | null {
        const q = this.squadAt(place, slot);
        if (!q) return 'Nothing there';
        const u = unitStats(q.kind);
        if (!unitExists(q.kind) || u.side !== 'player') return 'Unknown unit';
        const lvl = squadLevel(q);
        if (lvl >= u.maxLevel) return 'Max level';
        const lock = this.unitRequirement(q.kind);
        if (lock) return lock;
        const miss = this.unitUpgradeMissing(q.kind, lvl + 1);
        if (miss.length) return 'Needs ' + miss.map(m => `${BUILDINGS[m.building]?.name ?? m.building} level ${m.level}`).join(', ');
        if (!this.canAfford(unitUpgradeCost(q.kind, lvl + 1))) return 'Not enough resources';
        return null;
    }
    /** Building levels still missing for a unit to reach `level`. */
    unitUpgradeMissing(kind: UnitId, level: number) {
        const s = this.state!;
        return unitLevelReqs(unitStats(kind), level).filter(r => buildingLevelMax(s, r.building) < r.level);
    }
    /** Upgrade one placed squad by a level. */
    upgradeSquad(place: SquadPlace, slot: number) {
        const why = this.squadUpgradeBlockReason(place, slot);
        if (why) return this.fail(why);
        const q = this.squadAt(place, slot)!;
        const lvl = squadLevel(q) + 1;
        this.pay(unitUpgradeCost(q.kind, lvl));
        q.level = lvl;
        this.toast(`${unitStats(q.kind).name} upgraded to level ${lvl}`, 'ok');
        this.save();
        this.notify(true);
        return true;
    }
    /** Recruit a squad into formation slot `slot` (must be empty). */
    recruit(kind: UnitId, slot: number) {
        const s = this.state!;
        if (s.formation[slot]) return this.fail('That spot is taken');
        const why = this.recruitBlockReason(kind);
        if (why) return this.fail(why);
        this.pay(unitStats(kind).cost);
        s.formation[slot] = { id: s.nextId++, kind, hp: 1 };
        this.checkObjective();
        this.save();
        this.notify();
        return true;
    }
    /** Move a squad to another slot, swapping with whatever is there. */
    moveSquad(from: number, to: number) {
        const f = this.state!.formation;
        if (from === to || !f[from]) return;
        [f[from], f[to]] = [f[to], f[from]];
        this.save(); this.notify();
    }
    dismissSquad(slot: number) {
        this.state!.formation[slot] = null;
        this.save(); this.notify();
    }
    // ---- defence grid (defence units and defence buildings in front of the base)
    defenceBlockReason(kind: UnitId): string | null {
        const s = this.state!; const u = unitStats(kind);
        if (!unitExists(kind) || u.side !== 'player') return 'Unknown unit';
        if (u.faction !== artSetOf(s)) return 'Another faction\'s unit';
        if (!defenceGridUnits(artSetOf(s)).includes(kind)) return 'Army only – put it in your attack waves';
        const req = this.unitRequirement(kind);
        if (req) return req;
        if (!this.canAfford(u.cost)) return 'Not enough resources';
        return null;
    }
    placeDefence(kind: UnitId, slot: number) {
        const s = this.state!;
        if (slot < 0 || slot >= DEF_SLOTS) return false;
        if (s.defence[slot]) return this.fail('That spot is taken');
        const why = this.defenceBlockReason(kind);
        if (why) return this.fail(why);
        this.pay(unitStats(kind).cost);
        s.defence[slot] = { id: s.nextId++, kind, hp: 1 };
        this.save();
        this.notify();
        return true;
    }
    moveDefence(from: number, to: number) {
        const f = this.state!.defence;
        if (from === to || !f[from] || to < 0 || to >= DEF_SLOTS) return;
        [f[from], f[to]] = [f[to], f[from]];
        this.save(); this.notify();
    }
    /** Remove a piece from the defence grid. Defence buildings give half their cost back. */
    removeDefence(slot: number) {
        const s = this.state!; const q = s.defence[slot];
        if (!q) return;
        s.defence[slot] = null;
        if (isDefence(q.kind)) {
            const refund: Cost = {};
            const c = unitStats(q.kind).cost;
            for (const k of Object.keys(c) as Res[]) refund[k] = Math.round((c[k] ?? 0) * 0.5);
            this.gain(refund);
            this.toast(`Removed. Refunded ${fmtCost(refund)}`, 'info');
        }
        this.save(); this.notify();
    }

    repairCost(): number {
        const s = this.state!;
        return Math.ceil(s.formation.reduce((n, q) => n + (q ? (1 - q.hp) * ((unitStats(q.kind).cost.azurite ?? 0) * 0.4) : 0), 0));
    }
    repairAll() {
        const cost = this.repairCost();
        if (cost <= 0) return this.fail('Army is already at full health');
        if (!this.canAfford({ credits: cost })) return this.fail('Not enough Credits');
        this.pay({ credits: cost });
        this.state!.formation.forEach(q => { if (q) q.hp = 1; });
        this.toast('Army fully repaired', 'ok');
        this.notify();
        return true;
    }

    // ---- world / combat
    attackBlockReason(campId: number, checkArmy = true): string | null {
        const s = this.state!; const camp = s.camps.find(c => c.id === campId);
        if (!camp) return 'Target gone';
        if (!camp.test && Math.hypot(camp.x - s.home.x, camp.y - s.home.y) > ATTACK_RANGE) return 'Out of attack range';
        if (!camp.test && s.cp < attackCost(camp.level)) return 'Not enough Command Points';
        if (checkArmy && !s.formation.some(q => q && q.hp > 0.05)) return 'Place combat-ready squads in your waves first';
        return null;
    }
    /** Dev page: open the attack setup screen against a hand-made base (free, nothing is kept). */
    testBase(templateId: string, level: number) {
        const s = this.state!;
        s.camps = s.camps.filter(c => !c.test);
        const camp: Camp = { id: s.nextId++, x: s.home.x, y: s.home.y, level, seed: 1, template: templateId, test: true };
        s.camps.push(camp);
        this.setUi({ devOpen: false, view: 'prep', prepCamp: camp.id, selectedCamp: camp.id, armyOpen: false, attackStart: null }, true);
    }
    /** Open the attack setup screen for a camp (nothing is spent yet). */
    prepareAttack(campId: number) {
        const why = this.attackBlockReason(campId, false);
        if (why) return this.fail(why);
        this.setUi({ view: 'prep', prepCamp: campId, selectedCamp: campId, armyOpen: false, attackStart: null }, true);
        return true;
    }
    /** Spend Command Points, run the battle and switch to the replay. */
    attack(campId: number) {
        const why = this.attackBlockReason(campId);
        if (why) return this.fail(why);
        const s = this.state!; const camp = s.camps.find(c => c.id === campId)!;
        if (!camp.test) s.cp -= attackCost(camp.level);
        const army = s.formation.flatMap((q, slot) => q && q.hp > 0.05
            ? [{ slot, kind: q.kind, hpFrac: q.hp, level: squadLevel(q) }] : []);
        const result = simulate(camp, army, this.ui.attackStart);
        // apply the outcome now; the battle scene is a replay
        s.formation.forEach((q, slot) => { if (q && result.squadHp[slot] !== undefined) q.hp = result.squadHp[slot]; });
        s.stats.battles++;
        if (camp.test) { // Dev page test: no loot, no progress, the camp disappears
            s.camps = s.camps.filter(c => c.id !== camp.id);
            result.loot = {};
        } else this.gain(result.loot);
        camp.damage = result.damage; // the camp keeps its losses for the next attack
        camp.seen = result.seen; // and what your troops scouted stays uncovered
        if (result.victory && !camp.test) { // only a fully destroyed camp is removed
            s.stats.victories++;
            s.camps = s.camps.filter(c => c.id !== camp.id);
            s.camps.push(makeCamp(s, rng(Date.now() % 1e9)));
        }
        this.checkObjective();
        this.save();
        this.setUi({ view: 'battle', battle: result, battleDone: false, battleSkip: false, battleFollow: true, prepCamp: null, selectedCamp: null }, true);
        return true;
    }
}

/** Bring older saves up to date. */
function migrate(s: GameState) {
    const old = s as GameState & { units?: { kind: string; hp: number }[] };
    if (!s.formation) {
        s.formation = Array(SLOTS).fill(null);
        // old infantry become Rifleman squads in the first waves
        (old.units ?? []).filter(u => u.kind === 'trooper' || u.kind === 'lancer').slice(0, SLOTS)
            .forEach((u, i) => { s.formation[i] = { id: s.nextId++, kind: playerUnits(FACTIONS[s.faction].artSet)[0] ?? 'rifleman', hp: u.hp }; });
    }
    delete old.units;
    if (!s.defence) s.defence = Array(DEF_SLOTS).fill(null);
    // unit levels used to be shared by every squad of a unit: give placed squads the level they had
    const shared = (s as GameState & { unitLevels?: Record<UnitId, number> }).unitLevels;
    if (shared) {
        for (const q of [...s.formation, ...s.defence]) if (q && q.level === undefined && (shared[q.kind] ?? 1) > 1) q.level = shared[q.kind];
        delete (s as GameState & { unitLevels?: unknown }).unitLevels;
    }
    if (s.tileFmt !== 2) { // scouted tiles were numbered row * 9 + col
        for (const c of s.camps) if (c.seen) c.seen = c.seen.map(i => Math.floor(i / FIELD_W) * TILE_STRIDE + (i % FIELD_W));
        s.tileFmt = 2;
    }
}

export const store = new Store();
if (import.meta.env.DEV) (window as unknown as { store: Store }).store = store;

export function fmt(n: number) {
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e4) return (n / 1e3).toFixed(1) + 'k';
    return Math.floor(n).toLocaleString();
}
export function fmtCost(c: Cost) {
    return (Object.keys(c) as Res[]).filter(k => c[k]).map(k => `${fmt(c[k]!)} ${k[0].toUpperCase() + k.slice(1)}`).join(', ');
}
export { campName, FACTIONS };
