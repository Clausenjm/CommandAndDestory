// Axiom camp generation + deterministic wave-based battle simulation.
//
// Battlefield layout (tiles, 9 columns wide, y grows downward):
//   rows 0..7    the camp's base: buildings and crystal fields (scroll up to see it)
//   rows 8..15   the battlefield: Axiom defenders near the top, your waves enter at the bottom
// Your formation's 9 columns are the 9 lanes. Wave 1 enters at once, each later wave WAVE_DELAY s after.
// Lanes: every squad stays in its column for the whole battle and can only shoot into its own column and the
// ones beside it. Attackers only ever move forward; defenders hold their position (see DEFENDERS_ADVANCE).
// Camps keep their damage between attacks (Camp.damage). A camp is beaten only when everything is destroyed.
import { CAMP_BUILDINGS, CampBuildingKind, Cost, FieldType } from './data';
import { UnitId, UnitStats, enemyUnits, scaled, unitStats } from './units';
import { BaseTemplate, baseTemplates, templatesForLevel } from './content';

export function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
        a |= 0; a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export const FIELD_W = 9;
export const BASE_ROWS = 8;
export const FIELD_ROWS = 8;
export const TOTAL_ROWS = BASE_ROWS + FIELD_ROWS;
export const DEPLOY_Y = TOTAL_ROWS - 0.5;
export const WAVES = 4;
export const WAVE_DELAY = 10; // seconds between waves
export const BATTLE_SECONDS = 180;
/** Axiom squads step forward to meet attackers. Off for now: defenders hold their spot. */
export const DEFENDERS_ADVANCE = false;

/** Damage left by earlier attacks: health per building index, health fraction per squad index. 0 = destroyed. */
export interface CampDamage { b: Record<number, number>; s: Record<number, number>; }
/** `template`: id of a hand-made base (bases.json) this camp always uses. Otherwise one matching its level, or a random layout. */
export interface Camp {
    id: number; x: number; y: number; level: number; seed: number; damage?: CampDamage; template?: string;
    test?: boolean; // made by the Dev page's "Test attack": hidden on the map, free, no loot, removed afterwards
}

export interface CampBuilding { idx: number; kind: CampBuildingKind; col: number; row: number; health: number; hp: number; loot: Cost; }
export interface CampSquad { idx: number; kind: UnitId; col: number; row: number; hp: number; }
export interface CampLayout {
    buildings: CampBuilding[]; // only what is still standing
    fields: { col: number; row: number; type: FieldType }[];
    squads: CampSquad[];
    scale: number; // strength multiplier for this camp level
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
    if (tpl) {
        // a hand-made base from the Dev page
        kinds = tpl.buildings.filter(b => CAMP_BUILDINGS[b.kind]).map(b => ({ ...b }));
        fields = tpl.fields.map(f => ({ ...f }));
        squads = tpl.squads.map((q, idx) => ({ idx, kind: q.kind, col: q.col, row: q.row, hp: 1 }));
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
    return { buildings: buildings.filter(b => b.hp > 0), fields, squads: squads.filter(q => q.hp > 0), scale };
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
    slot: number; // formation slot (attackers), -1 otherwise
    ref: number; // index in the camp (defenders), -1 otherwise
    lane: number; // column the squad is locked to
    loot: Cost;
    cd: number;
    target: number;
}

export interface Shot { from: number; to: number; }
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
}

export interface SquadInput { slot: number; kind: UnitId; hpFrac: number; power: number; }

function squadEntity(id: number, side: 'att' | 'def', kind: UnitId, x: number, y: number, power: number, hpFrac: number, deployAt: number, slot: number): Entity {
    const u = unitStats(kind);
    const maxHp = Math.round(u.health * power);
    return {
        id, side, type: 'squad', kind, x, y, hp: Math.max(1, maxHp * hpFrac), maxHp,
        armor: u.armor, damage: u.damage * power, fireRate: u.fireRate, range: u.range,
        ammo: u.ammo, maxAmmo: u.ammo, speed: u.moveSpeed, stats: u, squadSize: u.squadSize,
        deployAt, slot, ref: -1, lane: Math.floor(x), loot: {}, cd: 0.2 + (id % 7) * 0.07, target: -1,
    };
}

export function simulate(camp: Camp, army: SquadInput[]): BattleResult {
    const layout = generateCamp(camp);
    const full = generateCamp({ ...camp, damage: undefined });
    const ents: Entity[] = [];
    for (const b of layout.buildings) {
        const def = CAMP_BUILDINGS[b.kind];
        ents.push({
            id: ents.length, side: 'def', type: 'building', kind: b.kind, x: b.col + 0.5, y: b.row + 0.5,
            hp: b.hp, maxHp: b.health, armor: def.armor, damage: 0, fireRate: 0, range: 0, ammo: 0, maxAmmo: 0,
            speed: 0, stats: null, squadSize: 0, deployAt: 0, slot: -1, ref: b.idx, lane: b.col,
            loot: b.loot, cd: 0, target: -1,
        });
    }
    for (const sq of layout.squads) {
        const e = squadEntity(ents.length, 'def', sq.kind, sq.col + 0.5, sq.row + 0.5, layout.scale, sq.hp, 0, -1);
        e.ref = sq.idx;
        ents.push(e);
    }
    for (const a of army) {
        const wave = Math.floor(a.slot / FIELD_W), col = a.slot % FIELD_W;
        ents.push(squadEntity(ents.length, 'att', a.kind, col + 0.5, DEPLOY_Y, a.power, a.hpFrac, wave * WAVE_DELAY, a.slot));
    }

    const dt = 0.1;
    const frames: Frame[] = [];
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
    const fire = (from: Entity, to: Entity, shots: Shot[]) => {
        const block = Math.min(90, stat(to, 'armor')) / 100;
        to.hp -= stat(from, 'damage') * (1 - block);
        from.ammo--;
        from.cd = 1 / Math.max(0.05, stat(from, 'fireRate'));
        shots.push({ from: from.id, to: to.id });
    };
    const lastWave = army.reduce((m, a) => Math.max(m, Math.floor(a.slot / FIELD_W)), 0) * WAVE_DELAY;

    for (let t = 0; t < BATTLE_SECONDS; t += dt) {
        const shots: Shot[] = [];
        const att = ents.filter(e => e.side === 'att' && alive(e) && t >= e.deployAt);
        const defs = ents.filter(e => e.side === 'def' && alive(e));
        const defSquads = defs.filter(e => e.type === 'squad');

        // squads are locked to their column for the whole battle; they only see their column and the ones beside it
        const inReach = (a: Entity, d: Entity) => Math.abs(laneOf(d) - a.lane) <= 1 && (d.y < a.y + 0.6 || dist(a, d) <= a.range);
        for (const a of att) {
            a.cd -= dt;
            if (a.ammo <= 0) continue; // out of ammo: holds position
            let tgt: Entity | undefined = ents[a.target];
            if (tgt && (!alive(tgt) || !inReach(a, tgt))) tgt = undefined;
            // enemy squads in range come first, then the nearest thing up the lane
            const inRange = defSquads.filter(d => inReach(a, d) && dist(a, d) <= a.range);
            if (inRange.length) tgt = inRange.reduce((b, d) => (dist(a, d) < dist(a, b) ? d : b));
            else if (!tgt || dist(a, tgt) > a.range) {
                let best: Entity | undefined, bestScore = Infinity;
                for (const d of defs) {
                    if (!inReach(a, d)) continue;
                    const score = Math.abs(d.x - a.x) * 1.6 + Math.abs(d.y - a.y) + (d.type === 'building' ? 1.5 : 0);
                    if (score < bestScore) { bestScore = score; best = d; }
                }
                tgt = best;
            }
            const speed = stat(a, 'moveSpeed') * dt;
            if (!tgt) { a.target = -1; a.y = Math.max(0.5, a.y - speed); continue; } // nothing left in reach: keep walking
            a.target = tgt.id;
            if (dist(a, tgt) > a.range) a.y = Math.max(0.5, a.y - speed); // only ever forward, never sideways
            else if (a.cd <= 0) fire(a, tgt, shots);
        }
        // squads sharing a lane keep a little distance (along the lane only)
        for (const a of att) for (const b of att) {
            if (a === b || a.lane !== b.lane) continue;
            const d = Math.abs(a.y - b.y);
            if (d < 0.7) a.y += (a.y >= b.y ? 1 : -1) * (0.7 - d) * 0.25;
            a.x = a.lane + 0.5;
            a.y = Math.max(0.5, Math.min(DEPLOY_Y, a.y));
        }
        // defenders: shoot the closest attacker in range within their reach
        for (const d of defSquads) {
            d.cd -= dt;
            if (d.ammo <= 0) continue;
            let best: Entity | null = null, bestD = Infinity;
            for (const a of att) {
                if (Math.abs(a.lane - d.lane) > 1) continue;
                const dd = dist(a, d); if (dd < bestD) { bestD = dd; best = a; }
            }
            if (!best) continue;
            if (bestD <= d.range) { if (d.cd <= 0) fire(d, best, shots); }
            else if (DEFENDERS_ADVANCE && bestD <= d.range + 2.5 && best.y > d.y) { // optional: step forward to meet them
                d.y = Math.min(TOTAL_ROWS - 1, d.y + stat(d, 'moveSpeed') * dt);
            }
        }
        snap(shots);
        if (!ents.some(e => e.side === 'def' && alive(e))) break; // camp wiped out
        if (t >= lastWave) {
            // over once no squad with ammo has anything left in its lanes
            const fighting = ents.some(a => a.side === 'att' && alive(a) && a.ammo > 0 && defs.some(d => alive(d) && inReach(a, d)));
            if (!fighting) break;
        }
    }
    // let the last frame breathe so deaths finish animating
    for (let k = 0; k < 15; k++) snap([]);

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
            hp: frames[0].pos[i * STRIDE + 2], ammo: frames[0].pos[i * STRIDE + 3],
        })),
        frames, dt,
        victory: ents.every(e => e.side === 'att' || e.hp <= 0),
        destroyedPct: Math.round((1 - leftHp / totalHp) * 100),
        damage, loot, squadHp,
    };
}
