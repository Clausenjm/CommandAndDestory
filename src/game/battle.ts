// Axiom camp generation + deterministic wave-based battle simulation.
//
// Battlefield layout (tiles, up to 9 columns wide, y grows downward):
//   rows 0..7    the camp's base: buildings and crystal fields (scroll up to see it)
//   rows 8..15   the battlefield: Axiom defenders and defence buildings near the top, your waves enter at the bottom
// A camp can be narrower than 9 columns (BaseTemplate.cols). Your formation's middle columns are then its lanes;
// squads in columns outside them stay home. Wave 1 enters at once, each later wave WAVE_DELAY s after.
// Lanes: every squad stays in its column for the whole battle and can only shoot into its own column and the
// ones beside it. Attackers only ever move forward; defenders hold their position (see DEFENDERS_ADVANCE).
// Who blocks whom, who drives over whom and who gets shot first come from each unit's rules (units.ts).
// Fog of war hides parts of the camp until your troops get close (unit `sight`). Scouted tiles stay visible.
// Camps keep their damage between attacks (Camp.damage). A camp is beaten only when everything is destroyed.
import { CAMP_BUILDINGS, CampBuildingKind, Cost, FieldType } from './data';
import { BUILDING_TAG, UnitId, UnitStats, defenceIds, enemyUnits, ruleMatch, scaled, unitStats, reachCols, unitStatsAt } from './units';
import { BaseTemplate, baseTemplates, templatesForLevel } from './content';
import { matchup, shotDamage } from './combat';

export function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
        a |= 0; a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Width of your army formation (and of random camps). */
export const FIELD_W = 9;
export const MIN_COLS = 3;
/** Widest a hand-made camp can be. Wider than FIELD_W: the player picks which 9 columns to attack and the view scrolls sideways. */
export const MAX_COLS = 30;
/** Tile numbering stride (fog and scouting lists); a bit more than MAX_COLS. */
export const TILE_STRIDE = 32;
export const BASE_ROWS = 8;
export const FIELD_ROWS = 8;
export const TOTAL_ROWS = BASE_ROWS + FIELD_ROWS;
export const DEPLOY_Y = TOTAL_ROWS - 0.5;
/** Past this an attacker has left the field (picked up by a dropship once out of ammo). */
export const RETREAT_Y = TOTAL_ROWS + 0.6;
/** Seconds from a squad running dry to the dropship lifting it off (the ship flies in meanwhile). */
export const EVAC_ARRIVE = 1.6;
/** Seconds the dropship takes to fly away after the pickup. */
export const EVAC_LEAVE = 1.4;
/** A dropship pickup: entity, frame it was called at, frame it lifted the squad off (-1 = squad died first). */
export interface Evac { ent: number; call: number; pick: number; }
export const WAVES = 4;
export const WAVE_DELAY = 10; // seconds between waves
export const BATTLE_SECONDS = 180;
/** A battle where nothing moves, shoots or takes damage for this long is over. */
const STALL_SECONDS = 2.5;
/** ...and one where your squads haven't moved or fired for this long (only the defence is still shooting). */
const IDLE_SECONDS = 6;
/** Axiom squads step forward to meet attackers. Off for now: defenders hold their spot. */
export const DEFENDERS_ADVANCE = false;
/** How close (tiles, centre to centre) a unit gets to something that blocks it. */
const BLOCK_GAP = 0.85;
/** Same, for squads on your own side in the same lane. */
const ALLY_GAP = 0.7;

/** Columns a camp uses (3–MAX_COLS). */
export function campCols(tpl?: { cols?: number } | null) { return Math.max(MIN_COLS, Math.min(MAX_COLS, Math.round(tpl?.cols ?? FIELD_W))); }
/** Highest attack position for a camp this wide (0 when it is no wider than your formation). */
export function maxLaneStart(cols: number) { return Math.max(0, cols - FIELD_W); }
/**
 * Camp column that your formation's first column attacks down (formation column c → camp column c + laneStart).
 * Narrow camps: negative, so the formation's middle columns are the lanes. Wide camps: the player picks it
 * (`start`, 0 … cols − 9); by default the middle 9 columns.
 */
export function laneStart(cols: number, start?: number | null) {
    if (cols <= FIELD_W) return -Math.floor((FIELD_W - cols) / 2);
    return Math.max(0, Math.min(maxLaneStart(cols), Math.round(start ?? Math.floor((cols - FIELD_W) / 2))));
}
/** Index of a tile in fog / scouting lists (stays the same whatever the camp's width). */
export const tileIndex = (col: number, row: number) => row * TILE_STRIDE + col;
export const tileRow = (i: number) => Math.floor(i / TILE_STRIDE);

/** Fog of war covers only the battlefield; set true to allow fog over the base half too (painted in the Dev page). */
export const BASE_FOG = false;
/** The enemy building that ends the battle: destroy every one of them and the whole base falls. */
export const HQ_KIND: CampBuildingKind = 'command';
/** Default fog: the whole battlefield is blacked out (except your entry row); the base is in view. */
export function defaultFog(cols: number): string[] {
    return Array.from({ length: TOTAL_ROWS }, (_, r) => (r >= BASE_ROWS ? '#' : '.').repeat(cols));
}
/** Is this tile foggy in a fog map (missing map = default fog)? */
export function fogAt(fog: string[] | undefined, col: number, row: number) {
    if (row >= TOTAL_ROWS - 1) return false; // your entry row is never hidden
    if (row < BASE_ROWS && !BASE_FOG) return false;
    if (!fog) return row >= BASE_ROWS;
    return fog[row]?.[col] === '#';
}

/** Damage left by earlier attacks: health per building index, health fraction per squad index. 0 = destroyed. */
export interface CampDamage { b: Record<number, number>; s: Record<number, number>; }
/** `template`: id of a hand-made base (bases.json) this camp always uses. Otherwise one matching its level, or a random layout. */
export interface Camp {
    id: number; x: number; y: number; level: number; seed: number; damage?: CampDamage; template?: string;
    /** Tiles your troops have already uncovered (tileIndex), so they stay visible. */
    seen?: number[];
    test?: boolean; // made by the Dev page's "Test attack": hidden on the map, free, no loot, removed afterwards
}

export interface CampBuilding { idx: number; kind: CampBuildingKind; col: number; row: number; health: number; hp: number; loot: Cost; }
export interface CampSquad { idx: number; kind: UnitId; col: number; row: number; hp: number; }
export interface CampLayout {
    buildings: CampBuilding[]; // only what is still standing
    fields: { col: number; row: number; type: FieldType }[];
    squads: CampSquad[]; // defenders and defence buildings
    scale: number; // strength multiplier for this camp level
    cols: number; // lanes
    /** Hidden tiles right now (tileIndex → true): foggy and not scouted yet. */
    hidden: Set<number>;
}

export function campLoot(level: number): Cost {
    const f = Math.pow(1.38, level - 1);
    return { verdite: Math.round(220 * f), azurite: Math.round(180 * f), credits: Math.round(90 * f) };
}

export function generateCamp(camp: Camp): CampLayout {
    const r = rng(camp.seed);
    const L = camp.level;
    const scale = Math.pow(1.2, L - 1);
    const taken = new Set<string>();
    const spot = (rowMin: number, rowMax: number) => {
        for (let tries = 0; tries < 60; tries++) {
            const col = Math.floor(r() * FIELD_W);
            const row = rowMin + Math.floor(r() * (rowMax - rowMin + 1));
            if (!taken.has(col + ',' + row)) { taken.add(col + ',' + row); return { col, row }; }
        }
        return null;
    };
    let kinds: { kind: CampBuildingKind; col: number; row: number }[] = [];
    let fields: CampLayout['fields'] = [];
    let squads: CampSquad[] = [];
    const tpl = pickTemplate(camp, r);
    const cols = campCols(tpl);
    let fog: string[] | undefined;
    if (tpl) {
        // a hand-made base from the Dev page
        const inside = (o: { col: number }) => o.col < cols;
        kinds = tpl.buildings.filter(b => CAMP_BUILDINGS[b.kind] && inside(b)).map(b => ({ ...b }));
        fields = tpl.fields.filter(inside).map(f => ({ ...f }));
        // idx stays the template's index so damage keeps pointing at the right squad
        squads = tpl.squads.map((q, idx) => ({ idx, kind: q.kind, col: q.col, row: q.row, hp: 1 })).filter(inside);
        fog = tpl.fog;
    } else {
        taken.add('4,2');
        kinds.push({ kind: 'command', col: 4, row: 2 });
        const nFields = 4 + Math.floor(r() * 3);
        for (let i = 0; i < nFields; i++) {
            const p = spot(0, BASE_ROWS - 2);
            if (!p) continue;
            fields.push({ ...p, type: r() < 0.55 ? 'verdite' : 'azurite' });
            if (i < 1 + Math.floor(L / 4)) kinds.push({ kind: 'extractor', ...p });
        }
        const pool: CampBuildingKind[] = ['storage', 'energy', 'reactor', 'processing', 'infantry'];
        const nBuild = Math.min(10, 2 + Math.floor(L / 2));
        for (let i = 0; i < nBuild; i++) {
            const p = spot(0, BASE_ROWS - 1);
            if (p) kinds.push({ kind: pool[Math.floor(r() * pool.length)], ...p });
        }
        // defenders: any enemy unit allowed at this camp level
        const all = enemyUnits();
        const ok = all.filter(id => unitStats(id).campLevel <= L);
        const choices = ok.length ? ok : all;
        const nSquads = choices.length ? Math.min(20, 2 + L) : 0;
        for (let i = 0; i < nSquads; i++) {
            const p = spot(BASE_ROWS, BASE_ROWS + 3);
            const kind = choices.length > 1 ? choices[Math.floor(r() * choices.length)] : choices[0];
            if (p) squads.push({ idx: squads.length, kind, ...p, hp: 1 });
        }
        // defence buildings allowed at this level, a few more every 3 levels
        const defs = defenceIds('enemy').filter(id => unitStats(id).campLevel <= L);
        const nDef = defs.length ? Math.min(8, Math.floor(L / 3)) : 0;
        for (let i = 0; i < nDef; i++) {
            const p = spot(BASE_ROWS, BASE_ROWS + 1);
            if (p) squads.push({ idx: squads.length, kind: defs[Math.floor(r() * defs.length)], ...p, hp: 1 });
        }
    }
    // loot split by each building's weight
    const total = campLoot(L);
    const wSum = kinds.reduce((s, k) => s + CAMP_BUILDINGS[k.kind].lootWeight, 0) || 1;
    const buildings = kinds.map((k, idx) => {
        const def = CAMP_BUILDINGS[k.kind];
        const loot: Cost = {};
        for (const res of Object.keys(total) as (keyof Cost)[]) loot[res] = Math.round((total[res] ?? 0) * def.lootWeight / wSum);
        const health = Math.round(def.health * scale);
        return { idx, ...k, health, hp: health, loot };
    });
    // apply damage from earlier attacks; destroyed things are gone
    const dmg = camp.damage;
    if (dmg) {
        for (const b of buildings) if (dmg.b[b.idx] !== undefined) b.hp = dmg.b[b.idx];
        for (const q of squads) if (dmg.s[q.idx] !== undefined) q.hp = dmg.s[q.idx];
    }
    // fog of war, minus what earlier attacks scouted
    const seen = new Set(camp.seen ?? []);
    const hidden = new Set<number>();
    for (let row = 0; row < TOTAL_ROWS; row++) for (let col = 0; col < cols; col++) {
        if (fogAt(fog, col, row) && !seen.has(tileIndex(col, row))) hidden.add(tileIndex(col, row));
    }
    return { buildings: buildings.filter(b => b.hp > 0), fields, squads: squads.filter(q => q.hp > 0), scale, cols, hidden };
}

function pickTemplate(camp: Camp, r: () => number): BaseTemplate | null {
    if (camp.template) return baseTemplates().find(t => t.id === camp.template) ?? null;
    const list = templatesForLevel(camp.level);
    return list.length ? list[Math.floor(r() * list.length)] : null;
}

/** Loot still left in a camp (buildings not yet destroyed). */
export function campLootLeft(layout: CampLayout): Cost {
    const out: Cost = {};
    for (const b of layout.buildings) for (const k of Object.keys(b.loot) as (keyof Cost)[]) out[k] = (out[k] ?? 0) + (b.loot[k] ?? 0);
    return out;
}

// ---------------------------------------------------------------- simulation
export interface Entity {
    id: number;
    side: 'att' | 'def';
    type: 'squad' | 'building';
    kind: string; // UnitId or CampBuildingKind
    x: number;
    y: number;
    hp: number;
    maxHp: number;
    armor: number;
    damage: number;
    fireRate: number;
    range: number;
    ammo: number;
    maxAmmo: number;
    speed: number;
    stats: UnitStats | null; // squads only (health scaling)
    squadSize: number;
    deployAt: number; // seconds; attackers wait off-field until their wave
    level: number; // for the damage formula (X / Y): your unit's level, or the camp's level
    left?: boolean; // attacker that ran out of ammo and was flown out
    evacAt?: number; // battle time the dropship picks it up
    slot: number; // formation slot (attackers), -1 otherwise
    ref: number; // index in the camp (defenders), -1 otherwise
    lane: number; // column the squad is locked to
    loot: Cost;
    cd: number;
    target: number;
    tags: string[]; // what other units' rules see (unit tags; camp buildings are 'building')
    structure: boolean; // a defence building (drawn as one piece, never moves)
    crushed: number[]; // things this squad has already driven over
}

/** crush = it drove over the target (no tracer). */
export interface Shot { from: number; to: number; crush?: boolean; }
/** Per entity: x, y, hp, ammo (STRIDE floats). */
export interface Frame { pos: Float32Array; shots: Shot[]; }
export const STRIDE = 4;

export interface BattleResult {
    campId: number;
    campLevel: number;
    layout: CampLayout;
    entities: Entity[]; // initial state
    frames: Frame[];
    dt: number;
    victory: boolean; // everything in the camp destroyed
    destroyedPct: number; // of the camp's buildings, counting earlier attacks
    damage: CampDamage; // camp state after this attack
    loot: Cost;
    squadHp: Record<number, number>; // formation slot -> health left (0..1)
    /** Fog: tileIndex → frame number it was uncovered at (tiles that start visible aren't listed). */
    revealAt: Map<number, number>;
    /** Every scouted tile after this attack (to keep on the camp). */
    seen: number[];
    /** Attack position used for a wide camp (see laneStart). */
    start: number | null;
    /** Dropships sent for squads out of ammo. */
    evacs: Evac[];
}

/** One of your squads going into battle; `level` = the unit's level (its stats come from unitStatsAt). */
export interface SquadInput { slot: number; kind: UnitId; hpFrac: number; level: number; }

/** `power` multiplies health and damage (camp level for defenders); `u` = the stats to use (your units: at their level). */
function squadEntity(id: number, side: 'att' | 'def', kind: UnitId, x: number, y: number, power: number, hpFrac: number, deployAt: number, slot: number, u: UnitStats = unitStats(kind)): Entity {
    const maxHp = Math.round(u.health * power);
    return {
        id, side, type: 'squad', kind, x, y, hp: Math.max(1, maxHp * hpFrac), maxHp,
        armor: u.armor, damage: u.damage * power, fireRate: u.fireRate, range: u.range,
        ammo: u.ammo, maxAmmo: u.ammo, speed: u.moveSpeed, stats: u, squadSize: u.squadSize,
        deployAt, slot, ref: -1, level: 1, lane: Math.floor(x), loot: {}, cd: 0.2 + (id % 7) * 0.07, target: -1,
        tags: u.tags, structure: u.category === 'defence', crushed: [],
    };
}

/** `start`: for camps wider than your formation, the camp column your formation's first column attacks (see laneStart). */
export function simulate(camp: Camp, army: SquadInput[], start?: number | null): BattleResult {
    const layout = generateCamp(camp);
    const full = generateCamp({ ...camp, damage: undefined });
    const cols = layout.cols, first = laneStart(cols, start);
    const ents: Entity[] = [];
    for (const b of layout.buildings) {
        const def = CAMP_BUILDINGS[b.kind];
        ents.push({
            id: ents.length, side: 'def', type: 'building', kind: b.kind, x: b.col + 0.5, y: b.row + 0.5,
            hp: b.hp, maxHp: b.health, armor: def.armor, damage: 0, fireRate: 0, range: 0, ammo: 0, maxAmmo: 0,
            speed: 0, stats: null, squadSize: 0, deployAt: 0, slot: -1, ref: b.idx, level: camp.level, lane: b.col,
            loot: b.loot, cd: 0, target: -1, tags: [BUILDING_TAG], structure: true, crushed: [],
        });
    }
    for (const sq of layout.squads) {
        const e = squadEntity(ents.length, 'def', sq.kind, sq.col + 0.5, sq.row + 0.5, layout.scale, sq.hp, 0, -1);
        e.ref = sq.idx; e.level = camp.level;
        ents.push(e);
    }
    for (const a of army) {
        const wave = Math.floor(a.slot / FIELD_W), lane = (a.slot % FIELD_W) + first;
        if (lane < 0 || lane >= cols) continue; // no lane for this column in a narrow camp: it stays home
        const e = squadEntity(ents.length, 'att', a.kind, lane + 0.5, DEPLOY_Y, 1, a.hpFrac, wave * WAVE_DELAY, a.slot, unitStatsAt(a.kind, a.level));
        e.level = Math.max(1, Math.round(a.level));
        ents.push(e);
    }

    const dt = 0.1;
    const frames: Frame[] = [];
    const revealAt = new Map<number, number>();
    const reveal = (col: number, row: number) => {
        const i = tileIndex(col, row);
        if (layout.hidden.has(i) && !revealAt.has(i)) revealAt.set(i, frames.length);
    };
    const snap = (shots: Shot[]) => {
        const pos = new Float32Array(ents.length * STRIDE);
        ents.forEach((e, i) => {
            pos[i * STRIDE] = e.x; pos[i * STRIDE + 1] = e.y;
            pos[i * STRIDE + 2] = Math.max(0, e.hp); pos[i * STRIDE + 3] = e.ammo;
        });
        frames.push({ pos, shots });
    };
    snap([]);
    const alive = (e: Entity) => e.hp > 0;
    const laneOf = (e: Entity) => Math.floor(e.x);
    const dist = (a: Entity, b: Entity) => Math.hypot(a.x - b.x, a.y - b.y);
    const frac = (e: Entity) => e.hp / e.maxHp;
    const stat = (e: Entity, s: 'damage' | 'fireRate' | 'moveSpeed' | 'armor') => {
        const base = s === 'moveSpeed' ? e.speed : e[s];
        if (!e.stats) return base;
        return base * (scaled(e.stats, s, frac(e)) / (e.stats[s] || 1));
    };
    const hit = (to: Entity, dmg: number) => { to.hp -= dmg * (1 - Math.min(90, stat(to, 'armor')) / 100); };
    // damage of one shot: the Combat tab's formula (then the target's armor)
    const fire = (from: Entity, to: Entity, shots: Shot[]) => {
        const u = from.stats;
        hit(to, shotDamage({
            D: from.damage, H: Math.max(1, Math.min(100, frac(from) * 100)), X: from.level, Y: to.level,
            S: u ? matchup(u, to.kind, to.tags) : 1, W: Math.max(1, u?.supply || 1),
        }));
        from.ammo--;
        from.cd = 1 / Math.max(0.05, stat(from, 'fireRate'));
        shots.push({ from: from.id, to: to.id });
        if (from.side === 'def') reveal(laneOf(from), Math.floor(from.y)); // muzzle flash gives a hidden shooter away
        else revealAround(laneOf(to), Math.floor(to.y), from.stats?.shotReveal ?? 1); // your squads uncover what they shoot at
    };
    const revealAround = (tc: number, tr: number, radius: number) => {
        const r = Math.max(0, Math.round(radius));
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
            const c = tc + dx, rr = tr + dy;
            if (c >= 0 && c < cols && rr >= 0 && rr < TOTAL_ROWS) reveal(c, rr);
        }
    };
    // dropships: squads out of ammo wait where they are and get lifted off
    const evacs: Evac[] = [];
    const pickUps = (t: number) => {
        for (const ev of evacs) {
            const a = ents[ev.ent];
            if (ev.pick !== -2 || a.evacAt === undefined || t < a.evacAt - 1e-6) continue;
            ev.pick = alive(a) ? frames.length : -1;
            if (alive(a)) { a.left = true; a.y = RETREAT_Y + 1; }
        }
    };
    // each unit's rules (tags or unit ids)
    const blocks = (a: Entity, d: Entity) => !!a.stats && ruleMatch(a.stats.blockedBy, d.kind, d.tags) && !ruleMatch(a.stats.crushes, d.kind, d.tags);
    const crushes = (a: Entity, d: Entity) => !!a.stats && ruleMatch(a.stats.crushes, d.kind, d.tags);
    const focuses = (a: Entity, d: Entity) => !!a.stats && ruleMatch(a.stats.focus, d.kind, d.tags);
    const nearest = (a: Entity, list: Entity[]) => list.reduce((b, d) => (dist(a, d) < dist(a, b) ? d : b));
    const lastWave = army.reduce((m, a) => Math.max(m, Math.floor(a.slot / FIELD_W)), 0) * WAVE_DELAY;

    // command centers still standing (a camp whose command center fell earlier falls at once)
    const hqs = ents.filter(e => e.type === 'building' && e.kind === HQ_KIND);
    if (!hqs.length && full.buildings.some(b => b.kind === HQ_KIND)) for (const e of ents) if (e.side === 'def') e.hp = 0;
    let stillFor = 0, idleFor = 0;
    const lastY = new Map<number, number>();
    for (let t = 0; t < BATTLE_SECONDS; t += dt) {
        const shots: Shot[] = [];
        const att = ents.filter(e => e.side === 'att' && alive(e) && t >= e.deployAt && !e.left);
        const defs = ents.filter(e => e.side === 'def' && alive(e));
        const canShoot = (a: Entity) => a.ammo > 0 && a.damage > 0;
        // out of ammo, it can only still drive over things in its own column that nothing blocks it from reaching
        const canRunOver = (a: Entity, d: Entity) => laneOf(d) === a.lane && d.y < a.y && crushes(a, d) && !a.crushed.includes(d.id)
            && !defs.some(w => w !== d && laneOf(w) === a.lane && w.y < a.y && w.y > d.y && blocks(a, w));
        const defSquads = defs.filter(e => e.type === 'squad');

        // squads are locked to their column for the whole battle; they see as many columns to each side as their range reaches
        const inReach = (a: Entity, d: Entity) => Math.abs(laneOf(d) - a.lane) <= reachCols(a.range) && (d.y < a.y + 0.6 || dist(a, d) <= a.range);
        // front-most first, so the ones behind see where the ones ahead ended up
        lastY.clear(); for (const a of att) lastY.set(a.id, a.y);
        for (const a of [...att].sort((p, q) => p.y - q.y)) {
            a.cd -= dt;
            // nothing left to shoot with and nothing to drive over: hold still and call a dropship to fly it out
            if (a.evacAt !== undefined || (!canShoot(a) && !defs.some(d => canRunOver(a, d)))) {
                a.target = -1;
                if (a.evacAt === undefined) { a.evacAt = t + EVAC_ARRIVE; evacs.push({ ent: a.id, call: frames.length, pick: -2 }); }
                continue;
            }
            // the closest thing straight ahead in its lane that it can't pass
            let blocker: Entity | undefined;
            for (const d of defs) {
                if (laneOf(d) !== a.lane || d.y >= a.y || !blocks(a, d)) continue;
                if (!blocker || d.y > blocker.y) blocker = d;
            }
            let tgt: Entity | undefined = ents[a.target];
            if (tgt && (!alive(tgt) || !inReach(a, tgt))) tgt = undefined;
            if (a.ammo > 0) {
                const inRange = defs.filter(d => inReach(a, d) && dist(a, d) <= a.range);
                const focus = inRange.filter(d => focuses(a, d));
                const squads = inRange.filter(d => d.type === 'squad' && !crushes(a, d));
                if (focus.length) tgt = nearest(a, focus); // its favourite targets, wherever they are in reach
                else if (squads.length) tgt = nearest(a, squads); // then enemy squads and defences in range
                else if (tgt && dist(a, tgt) <= a.range) { /* keep shooting what it was shooting */ }
                else if (inRange.length) tgt = nearest(a, inRange);
                else {
                    let best: Entity | undefined, bestScore = Infinity;
                    for (const d of defs) {
                        if (!inReach(a, d)) continue;
                        const score = Math.abs(d.x - a.x) * 1.6 + Math.abs(d.y - a.y) + (d.type === 'building' ? 1.5 : 0);
                        if (score < bestScore) { bestScore = score; best = d; }
                    }
                    tgt = best;
                }
                // stuck in front of something: shoot that unless there's something better in range
                if (blocker && a.y - blocker.y <= BLOCK_GAP + 0.05 && (!tgt || dist(a, tgt) > a.range)) tgt = blocker;
            } else tgt = undefined; // out of ammo: only drives on (and over things)
            a.target = tgt?.id ?? -1;

            // move: forward unless something worth stopping for is in range
            const inRangeT = !!tgt && dist(a, tgt) <= a.range;
            // out of ammo: holds position, unless it can still drive over things
            const stop = a.ammo > 0 ? inRangeT && !(crushes(a, tgt!) && !focuses(a, tgt!)) : !a.stats?.crushes.length;
            if (!stop && a.speed > 0) {
                let ny = a.y - stat(a, 'moveSpeed') * dt;
                if (blocker) ny = Math.max(ny, blocker.y + BLOCK_GAP);
                for (const b of att) { // your own squads ahead in the lane, if this one can't pass them
                    if (b === a || b.lane !== a.lane || !(b.y < a.y || (b.y === a.y && b.id < a.id)) || !blocks(a, b)) continue;
                    ny = Math.max(ny, b.y + ALLY_GAP);
                }
                a.y = Math.max(0.5, Math.min(a.y, ny));
                a.x = a.lane + 0.5;
            }
            if (tgt && inRangeT && a.cd <= 0 && a.ammo > 0 && a.damage > 0) fire(a, tgt, shots);
            // driving over things: damage each one once as it rolls over it
            if (a.stats?.crushes.length) {
                for (const d of defs) {
                    if (laneOf(d) !== a.lane || Math.abs(d.y - a.y) > 0.45 || !crushes(a, d) || a.crushed.includes(d.id)) continue;
                    a.crushed.push(d.id);
                    hit(d, a.stats.crushDamage);
                    shots.push({ from: a.id, to: d.id, crush: true });
                }
            }
        }
        // fog: every deployed squad uncovers the tiles around it
        for (const a of att) if (!a.left) revealAround(a.lane, Math.floor(a.y), a.stats?.sight ?? 1);
        pickUps(t);
        // defenders: shoot their favourite targets first, else the closest attacker in range within their reach
        for (const d of defSquads) {
            d.cd -= dt;
            if (d.ammo <= 0 || d.damage <= 0) continue; // walls and empty guns don't shoot
            let best: Entity | null = null, bestD = Infinity, bestFocus = false;
            for (const a of att) {
                if (!alive(a) || Math.abs(a.lane - d.lane) > reachCols(d.range)) continue;
                const dd = dist(a, d), f = focuses(d, a) && dd <= d.range;
                if ((f && !bestFocus) || (f === bestFocus && dd < bestD)) { bestD = dd; best = a; bestFocus = f; }
            }
            if (!best) continue;
            if (bestD <= d.range) { if (d.cd <= 0) fire(d, best, shots); }
            else if (DEFENDERS_ADVANCE && !d.structure && bestD <= d.range + 2.5 && best.y > d.y) { // optional: step forward to meet them
                d.y = Math.min(TOTAL_ROWS - 1, d.y + stat(d, 'moveSpeed') * dt);
            }
        }
        // their command center is gone: the whole base falls with it
        if (hqs.length && hqs.every(h => !alive(h))) for (const e of ents) if (e.side === 'def' && alive(e)) e.hp = 0;
        snap(shots);
        if (!ents.some(e => e.side === 'def' && alive(e))) break; // camp wiped out
        if (t >= lastWave) {
            // over once no squad has anything left in its lanes it can still shoot or drive over
            const fighting = ents.some(a => a.side === 'att' && alive(a) && !a.left && a.evacAt === undefined && defs.some(d => alive(d)
                && (canShoot(a) ? inReach(a, d) : canRunOver(a, d))));
            if (!fighting) break;
            // ...or once nothing has happened for a while (everyone stuck: out of ammo behind a wall,
            // waiting behind a squad that can't move, nothing left it can reach)
            const now = frames[frames.length - 1].pos, before = frames[frames.length - 2].pos;
            let changed = shots.length > 0;
            for (let k = 0; !changed && k < now.length; k++) if (Math.abs(now[k] - before[k]) > 1e-4) changed = true;
            const reloading = att.some(a => canShoot(a) && a.target >= 0 && alive(ents[a.target]) && dist(a, ents[a.target]) <= a.range)
                || defSquads.some(d => canShoot(d) && att.some(a => alive(a) && Math.abs(a.lane - d.lane) <= reachCols(d.range) && dist(a, d) <= d.range));
            stillFor = changed || reloading ? 0 : stillFor + dt;
            // defenders chipping at a squad that can't do anything doesn't keep a battle going
            const attActive = shots.some(sh => ents[sh.from].side === 'att') || att.some(a => Math.abs(a.y - (lastY.get(a.id) ?? a.y)) > 1e-4)
                || att.some(a => canShoot(a) && a.target >= 0 && alive(ents[a.target]) && dist(a, ents[a.target]) <= a.range);
            idleFor = attActive ? 0 : idleFor + dt;
            if (stillFor >= STALL_SECONDS || idleFor >= IDLE_SECONDS) break;
        }
    }
    // let the last frame breathe so deaths finish animating (and any dropship still coming finishes its pickup and flies off)
    const endT = frames.length * dt;
    const lastPick = evacs.reduce((m, ev) => (ev.pick === -2 ? Math.max(m, ents[ev.ent].evacAt ?? 0) : m), 0);
    const lastLeave = Math.max(lastPick, ...evacs.filter(ev => ev.pick >= 0).map(ev => ev.pick * dt)) + EVAC_LEAVE;
    const tail = Math.max(15, Math.ceil((lastLeave - endT) / dt) + 2);
    for (let k = 0; k < tail; k++) { pickUps(endT + k * dt); snap([]); }

    const defBuildings = ents.filter(e => e.side === 'def' && e.type === 'building');
    // camp state to keep for the next attack
    const damage: CampDamage = { b: { ...camp.damage?.b }, s: { ...camp.damage?.s } };
    for (const e of ents) {
        if (e.side !== 'def') continue;
        if (e.type === 'building') damage.b[e.ref] = Math.max(0, Math.round(e.hp));
        else damage.s[e.ref] = Math.max(0, e.hp) / e.maxHp;
    }
    const totalHp = full.buildings.reduce((s, b) => s + b.health, 0);
    const leftHp = defBuildings.reduce((s, e) => s + Math.max(0, e.hp), 0);
    const loot: Cost = {};
    for (const e of defBuildings) {
        if (e.hp > 0) continue;
        for (const k of Object.keys(e.loot) as (keyof Cost)[]) loot[k] = (loot[k] ?? 0) + (e.loot[k] ?? 0);
    }
    const squadHp: Record<number, number> = {};
    for (const e of ents) if (e.side === 'att') squadHp[e.slot] = Math.max(0, e.hp) / e.maxHp;

    return {
        campId: camp.id, campLevel: camp.level, layout,
        entities: ents.map((e, i) => ({
            ...e, x: frames[0].pos[i * STRIDE], y: frames[0].pos[i * STRIDE + 1],
            hp: frames[0].pos[i * STRIDE + 2], ammo: frames[0].pos[i * STRIDE + 3], crushed: [],
        })),
        frames, dt,
        victory: ents.every(e => e.side === 'att' || e.hp <= 0),
        destroyedPct: totalHp ? Math.round((1 - leftHp / totalHp) * 100) : 100,
        damage, loot, squadHp,
        revealAt, seen: [...new Set([...(camp.seen ?? []), ...revealAt.keys()])], start: cols > FIELD_W ? first : null,
        evacs,
    };
}
