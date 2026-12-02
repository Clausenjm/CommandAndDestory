// Combat rules shared by every unit, from public/data/combat.json (edited on the Dev page's Combat tab):
// the damage formula used for every shot, and how much "strong against" / "weak against" change it.
import { compile, Formula } from './formula';
import type { UnitStats } from './units';

export interface CombatSettings {
    /** Damage of one shot (before the target's armor). Names: see DAMAGE_VARS. */
    damageFormula: string;
    /** S when the shooter is strong against the target. */
    strong: number;
    /** S when the shooter is weak against the target. */
    weak: number;
}

/** Names the damage formula can use. */
export const DAMAGE_VARS: [string, string][] = [
    ['D', "the shooter's damage stat (at its level; enemies also get the camp's strength bonus)"],
    ['H', "the shooter's health left, 1–100"],
    ['X', "the shooter's level (enemies: the camp's level)"],
    ['Y', "the target's level (enemies and their buildings: the camp's level)"],
    ['S', 'strong / weak modifier: Strong (1.5), Normal 1 or Weak (0.8), set per unit under "Strong / weak against"'],
    ['W', "the shooter's weight: its supply (counts as 1 when its supply is 0, e.g. enemies and turrets)"],
];

export const DEFAULT_COMBAT: CombatSettings = {
    damageFormula: 'D * W * (H / 100) * max(0.2, 1 + 0.1 * (X - Y)) * S',
    strong: 1.5,
    weak: 0.8,
};

let raw: Partial<CombatSettings> = {};
let settings: CombatSettings = { ...DEFAULT_COMBAT };
let compiled: Formula | null = null;

export function setCombat(data: Partial<CombatSettings> | null | undefined) {
    raw = { ...(data ?? {}) };
    settings = { ...DEFAULT_COMBAT, ...raw };
    try { compiled = compile(settings.damageFormula); } catch { compiled = null; }
}
export function combat() { return settings; }
export function rawCombat() { return raw; }

export type DamageVars = { D: number; H: number; X: number; Y: number; S: number; W: number };
/** Damage of one shot before armor (never below 0). A broken formula falls back to D × S. */
export function shotDamage(v: DamageVars, formula: Formula | null = compiled): number {
    let n = v.D * v.S;
    if (formula) { try { n = formula.eval(v); } catch { /* keep the fallback */ } }
    return Number.isFinite(n) ? Math.max(0, n) : Math.max(0, v.D * v.S);
}

/**
 * S for a shooter against a target: its own "strong against" / "weak against" lists (tags or unit ids).
 * A list naming the exact unit beats one that only names its kind; on a tie the two cancel out (1).
 */
export function matchup(u: UnitStats, kind: string, tags: string[]): number {
    const strong = u.strongVs ?? [], weak = u.weakVs ?? [];
    const pick = (s: boolean, w: boolean) => (s === w ? null : s ? settings.strong : settings.weak);
    const byId = pick(strong.includes(kind), weak.includes(kind));
    if (byId !== null) return byId;
    if (strong.includes(kind) && weak.includes(kind)) return 1;
    return pick(tags.some(t => strong.includes(t)), tags.some(t => weak.includes(t))) ?? 1;
}
export function matchupName(s: number) { return s === settings.strong && s !== 1 ? 'strong' : s === settings.weak && s !== 1 ? 'weak' : 'normal'; }
