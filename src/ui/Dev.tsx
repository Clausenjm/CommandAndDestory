// Dev page: edit units (stats, portrait, sprite sheet + animations) and hand-made enemy bases
// without touching code. Changes apply to the running game at once; "Save" writes
// public/data/units.json and public/data/bases.json (needs `npm run dev`; otherwise it downloads them).
import { useEffect, useRef, useState } from 'react';
import { CAMP_BUILDINGS, CampBuildingKind, Cost, FIELD_TYPES, FieldType, RES_IDS, RES_INFO, Res, ResourceDef, rawResources, setResources } from '../game/data';
import { BASE_FOG, BASE_ROWS, FIELD_W, MAX_COLS, MIN_COLS, TOTAL_ROWS, campCols, defaultFog, fogAt } from '../game/battle';
import {
    BaseTemplate, baseTemplates, basesJson, buildingsJson, canSaveToProject, defencesJson, download, resourcesJson, saveBases, saveBuildings, saveDefences,
    saveResources, saveUnits, setBaseTemplates, unitsJson, uploadImage, combatJson, saveCombat,
} from '../game/content';
import { CombatSettings, DAMAGE_VARS, DEFAULT_COMBAT, combat, matchup, matchupName, rawCombat, setCombat, shotDamage } from '../game/combat';
import { compile } from '../game/formula';
import {
    ART_SETS, ART_SET_NAME, ArtSetId, BUILDINGS, BuildingArt, BuildingDef, DEFAULT_BUILDING, RULE_VARS, UpgradeRule, costTable, rawBuildings, setBuildings,
    BUILDING_STATS, BUILDING_STAT_LABEL, BuildingStat, BuildingStatRule, buildingStatTable,
    trainingBuildings,
} from '../game/buildings';
import {
    ANIM_NAMES, AnimName, BUILDING_TAG, DEFAULT_DEFENCE, DEFAULT_LAYER, DEFAULT_UNIT, DIRS, DIR_ARROW, DIR_LABEL, DirAnimator, DirName, EDITABLE_STATS,
    SCALING_STATS, SheetAnimName, SpriteLayer, SpriteSheet, UnitSprite, UnitStats, allTags, defenceIds, dirsWith, enemyUnits, isDefence, pickDir,
    rawDefences, rawUnits, setDefences, setUnits, turnFrameIndex, unitIds, unitStats,
    REQ_VARS, UnitUpgradeReq, unitLevelReqs, LEVEL_STATS, LevelStat, STAT_RULE_VARS, StatRule, reachCols, unitStatTable,
} from '../game/units';
import { formulaError } from '../game/formula';
import { currentGame } from '../game/main';
import { reloadContentSprites } from '../game/sprites';
import { store } from '../game/store';

type Rect = [number, number, number, number];
type RawUnits = Record<string, Partial<UnitStats>>;

const STAT_LABEL: Record<string, string> = {
    health: 'Health (squad)', armor: 'Armor % blocked', damage: 'Damage / shot', fireRate: 'Shots / second', range: 'Range (tiles)',
    ammo: 'Ammo (shots)', moveSpeed: 'Move speed', squadSize: 'Soldiers / squad',
};
const ANIM_HELP: Record<AnimName | 'turn', string> = {
    idle: 'Standing still (loops)',
    move: 'Walking (loops)',
    attack: 'Shooting (plays once per shot)',
    death: 'Dying (plays once)',
    turn: 'One frame per angle, all the way round (for parts that turn to aim)',
};
const LAYER_ANIMS: readonly SheetAnimName[] = ['idle', 'move', 'attack', 'death', 'turn'];
function animTitle(a: SheetAnimName) {
    const [k, d] = a.split(':') as [string, DirName | undefined];
    if (!d) return a;
    return `${DIR_ARROW[d]} ${k === 'aim' ? 'turn to' : 'shoot'} ${DIR_LABEL[d]}`;
}
function animHelp(a: SheetAnimName, part: boolean) {
    const [k, d] = a.split(':') as [string, DirName | undefined];
    if (!d) return ANIM_HELP[a as AnimName | 'turn'];
    if (k === 'aim') return `In order, from resting to pointing ${DIR_LABEL[d]}. The last frame is held while it shoots; it plays backwards to turn back.`;
    return part ? `Each shot while pointing ${DIR_LABEL[d]}. Afterwards it shows the turn's last frame again.`
        : `Shooting at something ${DIR_LABEL[d]} of it, instead of the normal attack.`;
}

/** 3×3 grid of the eight directions around the unit. */
const COMPASS: (DirName | null)[] = ['upLeft', 'up', 'upRight', 'left', null, 'right', 'downLeft', 'down', 'downRight'];
function Compass({ sel, onSel, cell, has }: { sel?: DirName | null; onSel: (d: DirName) => void; cell?: (d: DirName) => React.ReactNode; has?: (d: DirName) => boolean }) {
    return (
        <div className="compass">
            {COMPASS.map((d, i) => d
                ? <button key={i} className={`compass-cell ${sel === d ? 'active' : ''} ${has?.(d) ? 'set' : ''}`} title={DIR_LABEL[d]} onClick={() => onSel(d)}>
                    {cell?.(d)}<span className="compass-arrow">{DIR_ARROW[d]}</span>
                </button>
                : <div key={i} className="compass-mid">unit</div>)}
        </div>
    );
}
const RES_KEYS: Res[] = ['verdite', 'azurite', 'power', 'credits'];

// unsaved changes survive closing and reopening the page
let unitsDirty = false;
let basesDirty = false;
let buildingsDirty = false;
let resourcesDirty = false;
let combatDirty = false;
let defencesDirty = false;
/** Playable factions' rosters (art set ids). */
const PLAYER_FACTIONS: { id: string; name: string }[] = [{ id: 'paragon', name: 'Paragon' }, { id: 'ascendancy', name: 'Ascendancy' }];

/** Rebuild sprites in the running game and redraw the base. */
function refreshArt() {
    if (currentGame) reloadContentSprites(currentGame).then(() => store.notify(true));
}

// ---------------------------------------------------------------- small helpers
const imageCache = new Map<string, Promise<HTMLImageElement>>();
function loadImage(url: string) {
    let p = imageCache.get(url);
    if (!p) {
        p = new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
        imageCache.set(url, p);
    }
    return p;
}
function useImage(url?: string) {
    const [img, setImg] = useState<HTMLImageElement | null>(null);
    useEffect(() => {
        setImg(null);
        if (!url) return;
        let live = true;
        loadImage(url).then(im => { if (live) setImg(im); }).catch(() => { if (live) setImg(null); });
        return () => { live = false; };
    }, [url]);
    return img;
}

/** "0-4, 6, 9-7" → [0,1,2,3,4,6,9,8,7] */
function parseFrames(text: string): number[] {
    const out: number[] = [];
    for (const part of text.split(/[,\s]+/)) {
        const m = part.match(/^(\d+)(?:-(\d+))?$/);
        if (!m) continue;
        const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
        const step = a <= b ? 1 : -1;
        for (let i = a; step > 0 ? i <= b : i >= b; i += step) { out.push(i); if (out.length > 500) return out; }
    }
    return out;
}
/** [0,1,2,3,4,6] → "0-4, 6" */
function framesText(f: number[]): string {
    const parts: string[] = [];
    for (let i = 0; i < f.length;) {
        let j = i;
        while (j + 1 < f.length && f[j + 1] === f[j] + 1) j++;
        parts.push(j - i >= 2 ? `${f[i]}-${f[j]}` : f.slice(i, j + 1).join(', '));
        i = j + 1;
    }
    return parts.join(', ');
}

function slug(name: string, taken: Record<string, unknown>) {
    const base = name.replace(/[^a-zA-Z0-9]+(.)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : '')).replace(/^./, c => c.toLowerCase()) || 'unit';
    let id = base, n = 2;
    while (taken[id]) id = base + n++;
    return id;
}

/** Draw one frame of a sheet into a canvas, centred and scaled to fit. */
function drawFrame(ctx: CanvasRenderingContext2D, img: HTMLImageElement, r: Rect, size: number, flip = false, off?: [number, number] | null) {
    const [x, y, w, h] = r;
    const k = Math.min(size / w, size / h);
    ctx.save();
    if (flip) { ctx.translate(size, 0); ctx.scale(-1, 1); }
    ctx.drawImage(img, x, y, w, h, (size - w * k) / 2 + (off?.[0] ?? 0) * k, (size - h * k) / 2 + (off?.[1] ?? 0) * k, w * k, h * k);
    ctx.restore();
}

function FrameThumb({ sprite, frame, size = 40 }: { sprite?: UnitSprite; frame?: number; size?: number }) {
    const ref = useRef<HTMLCanvasElement>(null);
    const img = useImage(sprite?.image);
    const f = frame ?? sprite?.anims?.idle?.frames?.[0] ?? 0;
    useEffect(() => {
        const c = ref.current; if (!c) return;
        const ctx = c.getContext('2d')!;
        ctx.clearRect(0, 0, size, size);
        const r = sprite?.frames?.[f];
        if (img && r) drawFrame(ctx, img, r, size);
    }, [img, sprite, f, size]);
    return <canvas ref={ref} width={size} height={size} className="frame-thumb" />;
}

function AnimPreview({ sprite, anim, size = 160 }: { sprite: UnitSprite; anim: SheetAnimName; size?: number }) {
    const ref = useRef<HTMLCanvasElement>(null);
    const img = useImage(sprite.image);
    useEffect(() => {
        const a = sprite.anims[anim] ?? sprite.anims.idle;
        let i = 0;
        const draw = () => {
            const c = ref.current; if (!c) return;
            const ctx = c.getContext('2d')!;
            ctx.clearRect(0, 0, size, size);
            const frames = a?.frames?.length ? a.frames : [];
            const fi = frames[i % Math.max(1, frames.length)];
            const r = sprite.frames[fi];
            if (img && r) drawFrame(ctx, img, r, size, false, sprite.offsets?.[fi]);
            i++;
            if (a && !a.loop && i >= frames.length) i = 0; // keep replaying one-shot animations in the preview
        };
        draw();
        const id = setInterval(draw, 1000 / Math.max(1, a?.frameRate ?? 8));
        return () => clearInterval(id);
    }, [img, sprite, anim, size]);
    return <canvas ref={ref} width={size} height={size} className="anim-preview" />;
}

function Num({ label, value, step = 1, min = 0, onChange, hint }: { label: string; value: number; step?: number; min?: number; hint?: string; onChange: (v: number) => void }) {
    return (
        <label className="dev-field" title={hint}>
            <span>{label}</span>
            <input type="number" step={step} min={min} value={Number.isFinite(value) ? value : 0} onChange={e => onChange(Number(e.target.value))} />
        </label>
    );
}

function pickFile(accept: string): Promise<File | null> {
    return new Promise(res => {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.accept = accept;
        inp.onchange = () => res(inp.files?.[0] ?? null);
        inp.click();
    });
}

// ---------------------------------------------------------------- page
export function DevPage() {
    const [tab, setTab] = useState<'units' | 'defences' | 'buildings' | 'resources' | 'bases' | 'combat'>('units');
    const [canSave, setCanSave] = useState<boolean | null>(null);
    const [msg, setMsg] = useState('');
    const [, force] = useState(0);
    useEffect(() => { canSaveToProject().then(setCanSave); }, []);
    const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 2500); };

    const save = async () => {
        try {
            if (canSave) {
                if (unitsDirty) await saveUnits(rawUnits());
                if (basesDirty) await saveBases(baseTemplates());
                if (buildingsDirty) await saveBuildings(rawBuildings());
                if (resourcesDirty) await saveResources(rawResources());
                if (defencesDirty) await saveDefences(rawDefences());
                if (combatDirty) await saveCombat(rawCombat());
                unitsDirty = basesDirty = buildingsDirty = resourcesDirty = defencesDirty = combatDirty = false;
                flash('Saved to public/data/');
            } else {
                download('units.json', unitsJson());
                download('bases.json', basesJson());
                download('buildings.json', buildingsJson());
                download('resources.json', resourcesJson());
                download('defences.json', defencesJson());
                download('combat.json', combatJson());
                unitsDirty = basesDirty = buildingsDirty = resourcesDirty = defencesDirty = combatDirty = false;
                flash('Downloaded – put the files in public/data/');
            }
        } catch (e) { flash('Save failed: ' + String(e)); }
        force(n => n + 1);
    };
    const dirty = unitsDirty || basesDirty || buildingsDirty || resourcesDirty || defencesDirty || combatDirty;
    return (
        <div className="dev-page">
            <div className="dev-head panel">
                <div className="h2" style={{ margin: 0 }}>Dev tools</div>
                <div className="tabs dev-tabs">
                    <button className={`tab ${tab === 'units' ? 'active' : ''}`} onClick={() => setTab('units')}>Units &amp; sprites</button>
                    <button className={`tab ${tab === 'defences' ? 'active' : ''}`} onClick={() => setTab('defences')}>Defences</button>
                    <button className={`tab ${tab === 'buildings' ? 'active' : ''}`} onClick={() => setTab('buildings')}>Buildings</button>
                    <button className={`tab ${tab === 'resources' ? 'active' : ''}`} onClick={() => setTab('resources')}>Resources</button>
                    <button className={`tab ${tab === 'bases' ? 'active' : ''}`} onClick={() => setTab('bases')}>Enemy bases</button>
                    <button className={`tab ${tab === 'combat' ? 'active' : ''}`} onClick={() => setTab('combat')}>Combat</button>
                </div>
                <div className="dev-status tiny muted">
                    {msg || (canSave === null ? '' : canSave
                        ? (dirty ? 'Unsaved changes (already active in the game)' : 'All changes saved')
                        : 'No dev server: Save downloads the files instead')}
                </div>
                <button className={`btn ${dirty ? 'primary' : ''}`} onClick={save}>{canSave === false ? 'Download files' : 'Save'}</button>
                <button className="btn" onClick={() => store.setUi({ devOpen: false })}>Close</button>
            </div>
            {tab === 'units' && <UnitsTab key="units" category="unit" onChange={() => { unitsDirty = true; force(n => n + 1); }} />}
            {tab === 'defences' && <UnitsTab key="defences" category="defence" onChange={() => { defencesDirty = true; force(n => n + 1); }} />}
            {tab === 'buildings' && <BuildingsTab onChange={() => { buildingsDirty = true; force(n => n + 1); }} />}
            {tab === 'resources' && <ResourcesTab onChange={() => { resourcesDirty = true; force(n => n + 1); }} />}
            {tab === 'bases' && <BasesTab onChange={() => { basesDirty = true; force(n => n + 1); }} />}
            {tab === 'combat' && <CombatTab onChange={() => { combatDirty = true; force(n => n + 1); }} />}
        </div>
    );
}

// ---------------------------------------------------------------- units
function UnitsTab({ onChange, category }: { onChange: () => void; category: 'unit' | 'defence' }) {
    const isDef = category === 'defence';
    const units = (isDef ? rawDefences() : rawUnits()) as RawUnits;
    const setData = isDef ? setDefences : setUnits;
    const ids = Object.keys(units).filter(k => !k.startsWith('_'));
    const [sel, setSel] = useState<string>(ids[0] ?? '');
    const [cutting, setCutting] = useState(false);
    const [layerEdit, setLayerEdit] = useState<number | null>(null);
    const [portraitOpen, setPortraitOpen] = useState(false);

    const commit = (next: RawUnits, spriteChanged = false) => {
        setData(next);
        if (spriteChanged) refreshArt();
        store.notify();
        onChange();
    };
    const add = (side: 'player' | 'enemy', faction = 'paragon') => {
        const fname = faction === 'ascendancy' ? 'Ascendancy' : 'Paragon';
        const name = isDef ? (side === 'player' ? `New ${fname} Turret` : 'New Axiom Turret') : side === 'player' ? `New ${fname} Unit` : 'New Enemy';
        const id = slug(name, { ...rawUnits(), ...rawDefences() }); // ids are shared by units and defences
        const u: Partial<UnitStats> = isDef
            ? { ...structuredClone(DEFAULT_DEFENCE), name, side, faction }
            : { ...structuredClone(DEFAULT_UNIT), name, side, faction, building: trainingBuildings()[0] ?? 'barracks' };
        delete u.category;
        if (side === 'enemy') { u.cost = {}; u.supply = 0; }
        delete u.art;
        commit({ ...units, [id]: u });
        setSel(id);
    };
    const u = units[sel];

    return (
        <div className="dev-body">
            <div className="dev-list panel">
                {isDef && <div className="tiny muted" style={{ marginBottom: 6 }}>Turrets, walls and bunkers. They only go in a defence grid: your
                    base's Defence tab, or the battlefield of an enemy base.</div>}
                {[...PLAYER_FACTIONS.map(f => ({ key: f.id, title: `${f.name} ${isDef ? 'defences' : 'roster'}`, side: 'player' as const, faction: f.id })),
                    { key: 'enemy', title: isDef ? 'Enemy defences (Axiom)' : 'Enemy roster (Axiom)', side: 'enemy' as const, faction: 'paragon' }].map(g => (
                    <div key={g.key}>
                        <div className="h3">{g.title}</div>
                        {ids.filter(id => g.side === 'enemy' ? units[id].side === 'enemy'
                            : (units[id].side ?? 'player') === 'player' && (units[id].faction ?? 'paragon') === g.faction).map(id => (
                            <div key={id} className={`dev-item ${id === sel ? 'active' : ''}`} onClick={() => setSel(id)}>
                                {units[id].portrait ? <img src={units[id].portrait} alt="" /> : <FrameThumb sprite={units[id].sprite} size={32} />}
                                <span>{units[id].name ?? id}</span>
                            </div>
                        ))}
                        <button className="btn wide" onClick={() => add(g.side, g.faction)}>+ Add {isDef ? (g.side === 'enemy' ? 'enemy defence' : `${g.title.split(' ')[0]} defence`)
                            : g.side === 'enemy' ? 'enemy unit' : `${g.title.split(' ')[0]} unit`}</button>
                    </div>
                ))}
            </div>
            {u ? <UnitEditor key={sel} id={sel} units={units} commit={commit} setSel={setSel} openCutter={() => setCutting(true)} openLayer={setLayerEdit} openPortrait={() => setPortraitOpen(true)} />
                : <div className="dev-main panel muted">{isDef ? 'Add a defence building to get started.' : 'Add a unit to get started.'}</div>}
            {cutting && u && (
                <SpriteCutter title={unitStats(sel).name} sprite={u.sprite} dirKinds={['fire']} startDir={unitStats(sel).side === 'enemy' ? 'downLeft' : 'upLeft'}
                    onClose={() => setCutting(false)}
                    onDone={sp => { commit({ ...units, [sel]: { ...u, sprite: sp } }, true); setCutting(false); }} />
            )}
            {portraitOpen && u && (
                <PortraitMaker key={sel} id={sel} onClose={() => setPortraitOpen(false)}
                    onDone={path => { commit({ ...units, [sel]: { ...u, portrait: path } }); setPortraitOpen(false); }} />
            )}
            {layerEdit !== null && u?.layers?.[layerEdit] && (
                <LayerEditor key={`${sel}-${layerEdit}`} unitId={sel} index={layerEdit} layer={{ ...DEFAULT_LAYER, ...u.layers[layerEdit] }}
                    onClose={() => setLayerEdit(null)}
                    onDone={l => {
                        const layers = [...(u.layers ?? [])]; layers[layerEdit] = l;
                        commit({ ...units, [sel]: { ...u, layers } }, true); setLayerEdit(null);
                    }} />
            )}
        </div>
    );
}

function UnitEditor({ id, units, commit, setSel, openCutter, openLayer, openPortrait }: {
    id: string; units: RawUnits; commit: (n: RawUnits, spriteChanged?: boolean) => void; setSel: (id: string) => void; openCutter: () => void;
    openLayer: (i: number) => void; openPortrait: () => void;
}) {
    const u = units[id];
    const full = unitStats(id); // with defaults filled in
    const [busy, setBusy] = useState('');
    const [anim, setAnim] = useState<AnimName>('idle');
    const set = (patch: Partial<UnitStats>, spriteChanged = false) => commit({ ...units, [id]: { ...u, ...patch } }, spriteChanged);
    const isPlayer = full.side === 'player';
    const isDef = full.category === 'defence';
    const what = isDef ? 'defence' : 'unit';

    const remove = () => {
        const used = baseTemplates().filter(b => b.squads.some(q => q.kind === id)).length;
        if (!confirm(`Delete ${full.name}?${used ? `\nIt is used in ${used} hand-made base(s); it will be removed from them.` : ''}`)) return;
        const next = { ...units };
        delete next[id];
        if (used) {
            setBaseTemplates(baseTemplates().map(b => ({ ...b, squads: b.squads.filter(q => q.kind !== id) })));
            basesDirty = true;
        }
        commit(next);
        setSel(Object.keys(next)[0] ?? '');
    };
    const duplicate = () => {
        const nid = slug(full.name + ' copy', { ...rawUnits(), ...rawDefences() });
        commit({ ...units, [nid]: { ...structuredClone(u), name: full.name + ' (copy)' } });
        setSel(nid);
    };
    const uploadPortrait = async () => {
        const f = await pickFile('image/*'); if (!f) return;
        setBusy('Uploading…');
        try { set({ portrait: await uploadImage(f, `units/${id}-portrait.${f.name.split('.').pop() ?? 'png'}`) }); }
        catch (e) { alert(String(e)); }
        setBusy('');
    };
    const uploadSheet = async () => {
        const f = await pickFile('image/*'); if (!f) return;
        setBusy('Uploading…');
        try {
            const image = await uploadImage(f, `units/${id}-sheet.${f.name.split('.').pop() ?? 'png'}`);
            set({ sprite: { image, frames: [], anims: {}, scale: 1 } }, true);
            openCutter();
        } catch (e) { alert(String(e)); }
        setBusy('');
    };

    return (
        <div className="dev-main panel">
            <div className="dev-row">
                <label className="dev-field grow"><span>Name</span>
                    <input value={full.name} onChange={e => set({ name: e.target.value })} /></label>
                <label className="dev-field"><span>Side</span>
                    <select value={full.side === 'enemy' ? 'enemy' : full.faction}
                        onChange={e => set(e.target.value === 'enemy' ? { side: 'enemy' } : { side: 'player', faction: e.target.value })}>
                        {PLAYER_FACTIONS.map(f => <option key={f.id} value={f.id}>{f.name} ({isDef ? 'player defence' : 'recruitable'})</option>)}
                        <option value="enemy">Enemy / Axiom ({isDef ? 'in enemy bases' : 'defends bases'})</option>
                    </select></label>
                <button className="btn" onClick={duplicate}>Duplicate</button>
                <button className="btn danger" onClick={remove}>Delete</button>
            </div>
            <div className="tiny muted">Id: <code>{id}</code> {busy && <b> · {busy}</b>}</div>
            <label className="dev-field"><span>Description</span>
                <textarea rows={2} value={full.desc} onChange={e => set({ desc: e.target.value })} /></label>

            <div className="dev-cols">
                <div>
                    <div className="h3">Stats</div>
                    <div className="dev-grid">
                        {EDITABLE_STATS.filter(k => !isDef || (k !== 'moveSpeed' && k !== 'squadSize')).map(k => (
                            <Num key={k} label={isDef && k === 'health' ? 'Health' : STAT_LABEL[k]} value={full[k]} step={k === 'fireRate' || k === 'moveSpeed' ? 0.1 : k === 'range' ? 0.5 : 1}
                                hint={k === 'range' ? `How far it shoots, in tiles. It can shoot into ${reachCols(full.range)} column${reachCols(full.range) > 1 ? 's' : ''} to each side (range rounded down, at least 1). Change it per level under Upgrades.` : undefined}
                                onChange={v => set({ [k]: v })} />
                        ))}
                    </div>
                    {isDef && <div className="tiny muted">Damage 0 = a wall: it doesn't shoot, it just blocks. Ammo 999 = never runs out.</div>}
                    <RulesEditor id={id} full={full} set={set} />
                    <div className="h3">Effect of lost health</div>
                    <div className="tiny muted">0 = not affected · 1 = drops in step with health. Damage follows the damage formula
                        (H, on the Combat tab) instead.</div>
                    <div className="dev-grid">
                        {SCALING_STATS.filter(k => k !== 'damage').map(k => {
                            const v = full.healthEffect[k] ?? 0;
                            return (
                                <label key={k} className="dev-field">
                                    <span>{STAT_LABEL[k]} <b>{v.toFixed(2)}</b> <span className="muted">(at 50% health: {Math.round((1 - v * 0.5) * 100)}%)</span></span>
                                    <input type="range" min={0} max={1} step={0.05} value={v}
                                        onChange={e => set({ healthEffect: { ...full.healthEffect, [k]: Number(e.target.value) } })} />
                                </label>
                            );
                        })}
                    </div>
                    {isPlayer ? <>
                        <div className="h3">{isDef ? 'Building it' : 'Recruiting'}</div>
                        <div className="dev-grid">
                            {RES_KEYS.map(r => (
                                <Num key={r} label={`Cost: ${RES_INFO[r].name}`} value={full.cost[r] ?? 0}
                                    onChange={v => { const cost = { ...full.cost, [r]: v }; if (!v) delete cost[r]; set({ cost }); }} />
                            ))}
                            {!isDef && <Num label="Supply used (army only)" value={full.supply} onChange={v => set({ supply: v })} />}
                            {!isDef && <label className="dev-field"><span>Placed in</span>
                                <select value={full.useIn} onChange={e => set({ useIn: e.target.value as UnitStats['useIn'] })}>
                                    <option value="army">Attack waves (Army)</option>
                                    <option value="defence">Defence grid only</option>
                                    <option value="both">Both</option>
                                </select></label>}
                            <label className="dev-field"><span>{isDef ? 'Needs building' : 'Trained at'}</span>
                                <select value={full.building} onChange={e => set({ building: e.target.value })}>
                                    {isDef && <option value="">Nothing needed</option>}
                                    {(isDef ? Object.keys(BUILDINGS) : trainingBuildings()).map(k => <option key={k} value={k}>{BUILDINGS[k].name}</option>)}
                                    {full.building && !BUILDINGS[full.building]?.trains && !isDef && <option value={full.building}>{full.building} (can't train)</option>}
                                </select></label>
                            {full.building && <Num label="Building level needed" value={full.reqLevel} min={1} onChange={v => set({ reqLevel: v })} />}
                        </div>
                        <UnitUpgradesEditor full={full} set={set} />
                    </> : <>
                        <div className="h3">Enemy</div>
                        <div className="dev-grid">
                            <Num label="Appears from camp level" value={full.campLevel} min={1} hint="Random bases only. Hand-made bases use whatever you place."
                                onChange={v => set({ campLevel: v })} />
                            {isDef && <div className="tiny muted">Random bases get a few defence buildings every 3 levels.</div>}
                        </div>
                    </>}
                </div>

                <div>
                    <div className="h3">Portrait</div>
                    <div className="dev-row">
                        {full.portrait ? <img className="dev-portrait" src={full.portrait} alt="" /> : <div className="dev-portrait empty">none</div>}
                        <div className="dev-stack">
                            <button className="btn" onClick={uploadPortrait}>Upload picture…</button>
                            <button className="btn" disabled={!full.sprite?.image && !full.layers?.length} onClick={openPortrait}
                                title="Pick a frame from the sprite sheet, with or without its extra parts">Make from sprite…</button>
                            {full.portrait && <button className="btn ghost" onClick={() => set({ portrait: undefined })}>Remove</button>}
                        </div>
                    </div>

                    <div className="h3">Battle sprite</div>
                    {full.sprite?.frames?.length ? <>
                        <div className="dev-row">
                            <AnimPreview sprite={full.sprite} anim={anim} size={150} />
                            <div className="dev-stack">
                                {ANIM_NAMES.map(a => (
                                    <button key={a} className={`btn ${anim === a ? 'active' : ''}`} disabled={!full.sprite!.anims[a]?.frames?.length}
                                        onClick={() => setAnim(a)}>{a}{full.sprite!.anims[a]?.frames?.length ? ` (${full.sprite!.anims[a]!.frames.length})` : ' –'}</button>
                                ))}
                            </div>
                        </div>
                        <div className="tiny muted">{full.sprite.frames.length} frames cut. Missing animations use idle.</div>
                    </> : <div className="tiny muted">{full.sprite?.image ? 'Sheet uploaded but not cut into frames yet.' : 'No sprite yet: battles draw a simple shape.'}</div>}
                    <div className="dev-row" style={{ marginTop: 8 }}>
                        <button className="btn" onClick={uploadSheet}>Upload sprite sheet…</button>
                        <button className="btn primary" disabled={!full.sprite?.image} onClick={openCutter}>Cut frames &amp; animations…</button>
                    </div>
                    <div className="tiny muted" style={{ marginTop: 6 }}>
                        Player {what}s should face up the screen; enemy {what}s face down. Transparent PNGs work best.
                        {isDef && ' A turret can sit on its base as an extra part below.'}
                    </div>
                    <LayersPanel id={id} full={full} setLayers={layers => set({ layers: layers.length ? layers : undefined }, true)} openLayer={openLayer} setBusy={setBusy} />
                </div>
            </div>
        </div>
    );
}


// ---------------------------------------------------------------- how units meet each other
/** How a rule entry reads: a tag ("All infantry") or one unit by name. */
function ruleLabel(x: string) {
    if (unitIds().includes(x)) return unitStats(x).name;
    return x === BUILDING_TAG ? 'Enemy base buildings' : `All "${x}"`;
}

/** A list of tags and units: kinds from a menu, specific units ticked in a checklist (as many as you like). */
function RuleList({ label, help, value, onChange, tagsOnly = false, self, otherSide }: {
    label: string; help: string; value: string[]; onChange: (v: string[]) => void; tagsOnly?: boolean;
    /** the unit being edited (left out of the checklist) and the side it fights, listed first */
    self?: string; otherSide?: 'player' | 'enemy';
}) {
    const [typed, setTyped] = useState('');
    const [picking, setPicking] = useState(false);
    const [find, setFind] = useState('');
    const ids = unitIds();
    const tags = allTags().filter(t => !value.includes(t));
    const kinds = value.filter(x => !ids.includes(x)), picked = value.filter(x => ids.includes(x));
    const addTag = (t: string) => { const v = t.trim().toLowerCase(); if (v && !value.includes(v)) onChange([...value, v]); setTyped(''); };
    const toggle = (id: string) => onChange(value.includes(id) ? value.filter(y => y !== id) : [...value, id]);
    const sides: ('player' | 'enemy')[] = otherSide === 'player' ? ['player', 'enemy'] : ['enemy', 'player'];
    const q = find.trim().toLowerCase();
    const groups = sides.flatMap(side => [false, true].map(def => ({
        title: `${side === 'enemy' ? 'Enemy' : 'Player'} ${def ? 'defences' : 'units'}`,
        ids: ids.filter(id => id !== self && unitStats(id).side === side && isDefence(id) === def
            && (!q || unitStats(id).name.toLowerCase().includes(q) || id.toLowerCase().includes(q))),
    }))).filter(g => g.ids.length);
    const chip = (x: string) => (
        <span key={x} className={`chip ${ids.includes(x) ? 'chip-unit' : ''}`}>{tagsOnly ? x : ruleLabel(x)}
            <button title="Remove" onClick={() => onChange(value.filter(y => y !== x))}>✕</button></span>
    );
    return (
        <div className="rule-list">
            <div className="rule-head"><b>{label}</b> <span className="tiny muted">{help}</span></div>
            <div className="chips">
                {kinds.map(chip)}
                {!tagsOnly && picked.length > 0 && <span className="tiny muted chips-sep">units:</span>}
                {picked.map(chip)}
                {!value.length && <span className="tiny muted">nothing</span>}
            </div>
            <div className="dev-row">
                <select value="" onChange={e => { if (e.target.value) onChange([...value, e.target.value]); }}>
                    <option value="">+ Add a kind…</option>
                    {tags.map(t => <option key={t} value={t}>{tagsOnly ? t : ruleLabel(t)}</option>)}
                </select>
                <input className="tag-input" placeholder="new kind…" value={typed} onChange={e => setTyped(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') addTag(typed); }} />
                <button className="btn" disabled={!typed.trim()} onClick={() => addTag(typed)}>Add</button>
                {!tagsOnly && <button className={`btn ${picking ? 'active' : ''}`} onClick={() => setPicking(!picking)}>
                    {picking ? 'Done' : `+ Specific units${picked.length ? ` (${picked.length})` : ''}…`}</button>}
            </div>
            {picking && (
                <div className="unit-pick">
                    <div className="dev-row">
                        <input placeholder="Find a unit…" value={find} onChange={e => setFind(e.target.value)} />
                        {picked.length > 0 && <button className="btn" onClick={() => onChange(kinds)}>Untick all</button>}
                    </div>
                    {groups.map(g => (
                        <div key={g.title} className="unit-pick-group">
                            <div className="tiny muted">{g.title}</div>
                            {g.ids.map(id => (
                                <label key={id} className={`unit-pick-row ${value.includes(id) ? 'on' : ''}`}>
                                    <input type="checkbox" checked={value.includes(id)} onChange={() => toggle(id)} />
                                    {unitStats(id).portrait && <img src={unitStats(id).portrait} alt="" />}
                                    <span>{unitStats(id).name}</span>
                                    <span className="tiny muted">{unitStats(id).tags.join(', ')}</span>
                                </label>
                            ))}
                        </div>
                    ))}
                    {!groups.length && <div className="tiny muted">No units match.</div>}
                </div>
            )}
        </div>
    );
}

function RulesEditor({ id, full, set }: { id: string; full: UnitStats; set: (p: Partial<UnitStats>) => void }) {
    const isDef = full.category === 'defence';
    const foe = full.side === 'enemy' ? 'player' : 'enemy';
    // who else names this unit, so it's easy to see the effect of its tags
    const by = (k: 'blockedBy' | 'crushes' | 'focus') => unitIds().filter(o => o !== id && unitStats(o)[k].some(x => x === id || full.tags.includes(x)));
    const blockers = by('blockedBy').filter(o => !by('crushes').includes(o)), crushers = by('crushes'), hunters = by('focus');
    const names = (l: string[]) => l.slice(0, 4).map(o => unitStats(o).name).join(', ') + (l.length > 4 ? ` and ${l.length - 4} more` : '');
    return (
        <div className="rules">
            <div className="h3">How it meets other units</div>
            <RuleList label="This is" tagsOnly value={full.tags} onChange={v => set({ tags: v })}
                help="Kinds other units' rules can name, e.g. infantry, vehicle, wall." />
            {!isDef && <>
                <RuleList label="Blocked by" value={full.blockedBy} onChange={v => set({ blockedBy: v })} self={id} otherSide={foe}
                    help="Stops in front of these in its column and has to destroy them to get past (also your own squads ahead of it)." />
                <RuleList label="Drives over" value={full.crushes} onChange={v => set({ crushes: v })} self={id} otherSide={foe}
                    help="Doesn't stop for these: rolls straight over them and damages each one once." />
                {full.crushes.length > 0 && <div className="dev-grid"><Num label="Run-over damage" value={full.crushDamage} onChange={v => set({ crushDamage: v })} /></div>}
            </>}
            <RuleList label="Shoots first" value={full.focus} onChange={v => set({ focus: v })} self={id} otherSide={foe}
                help={isDef ? 'Targets these before anything else in reach.' : 'Stops to kill these before anything else in its reach, even in other columns.'} />
            {full.damage > 0 && <>
                <RuleList label="Strong against" value={full.strongVs} onChange={v => set({ strongVs: v })} self={id} otherSide={foe}
                    help={`Deals ×${combat().strong} damage to these (S in the damage formula). Kinds or single units; a single unit beats a kind.`} />
                <RuleList label="Weak against" value={full.weakVs} onChange={v => set({ weakVs: v })} self={id} otherSide={foe}
                    help={`Deals ×${combat().weak} damage to these. Listed in both (same unit, or same kind) = normal damage.`} />
            </>}
            {!isDef && <div className="dev-grid">
                <Num label="Sight (fog of war)" value={full.sight} min={0} hint="Tiles of fog it uncovers around itself. 1 = the 3×3 block around it."
                    onChange={v => set({ sight: Math.max(0, Math.round(v)) })} />
                {full.damage > 0 && <Num label="Shot reveal (fog of war)" value={full.shotReveal} min={0}
                    hint="Tiles of fog it uncovers around whatever it shoots, so shooting into fog shows what's there. 0 = just the tile it hits, 1 = the 3×3 block around it."
                    onChange={v => set({ shotReveal: Math.max(0, Math.round(v)) })} />}
            </div>}
            <div className="tiny muted">Anything not listed is passed through without stopping.
                {(blockers.length + crushers.length + hunters.length) > 0 && <> Because of its kinds:
                    {blockers.length > 0 && <> blocks {names(blockers)};</>}
                    {crushers.length > 0 && <> gets driven over by {names(crushers)};</>}
                    {hunters.length > 0 && <> is shot first by {names(hunters)}.</>}
                </>}
            </div>
        </div>
    );
}

// ---------------------------------------------------------------- sprite layers (turrets and other parts)
type FrameRect = [number, number, number, number];
const HEADINGS: Record<SpriteLayer['firstDir'], string> = { up: 'Up ↑', right: 'Right →', down: 'Down ↓', left: 'Left ←' };

/** Several images at once, keyed by url. */
function useImages(urls: (string | undefined)[]) {
    const [map, setMap] = useState<Map<string, HTMLImageElement>>(new Map());
    const key = urls.filter(Boolean).join('|');
    useEffect(() => {
        let live = true;
        const list = [...new Set(urls.filter((u): u is string => !!u))];
        Promise.all(list.map(u => loadImage(u).then(im => [u, im] as const).catch(() => null))).then(r => {
            if (live) setMap(new Map(r.filter((x): x is readonly [string, HTMLImageElement] => !!x)));
        });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    return map;
}

function sheetRect(sh: SpriteSheet, img: HTMLImageElement, i: number): FrameRect {
    return sh.frames.length ? (sh.frames[Math.max(0, Math.min(sh.frames.length - 1, i))] as FrameRect) : [0, 0, img.naturalWidth, img.naturalHeight];
}
/** The frame a layer shows when it points at `heading` (radians, clockwise from up). */
function layerFrame(l: SpriteLayer, heading: number) {
    if (l.aim === 'directions') {
        const d = DIRS.find(k => l.sheet.anims[`aim:${k}`]?.frames?.length);
        return l.sheet.anims.idle?.frames?.[0] ?? (d ? l.sheet.anims[`aim:${d}`]!.frames[0] : 0);
    }
    const turn = l.sheet.anims.turn?.frames;
    if (l.aim === 'frames' && turn?.length) return turn[turnFrameIndex(l, turn.length, heading)];
    return l.sheet.anims.idle?.frames?.[0] ?? turn?.[0] ?? 0;
}

interface StageView {
    cx: number; cy: number; k: number; // body centre on the canvas and canvas px per body px
    forward: number; // heading the unit faces
    target?: { x: number; y: number }; // canvas point the parts aim at
    bodyFrame?: number; // body frame to show (default: first idle frame)
}
/** Where a layer's turning point is on the canvas, and its angle. */
function layerPose(l: SpriteLayer, v: StageView) {
    const ox = v.cx + l.x * v.k, oy = v.cy + l.y * v.k;
    let heading = v.forward;
    if (v.target && l.aim !== 'none' && l.aim !== 'directions' && (Math.abs(v.target.x - ox) + Math.abs(v.target.y - oy)) > 2) heading = Math.atan2(v.target.x - ox, -(v.target.y - oy));
    return { ox, oy, heading, rot: l.aim === 'rotate' ? heading - v.forward : 0 };
}
/** Draw the body and its layers like the battle does. */
function drawUnitStage(ctx: CanvasRenderingContext2D, imgs: Map<string, HTMLImageElement>, body: SpriteSheet | undefined, layers: SpriteLayer[], v: StageView,
    frameOf?: (l: SpriteLayer) => number | undefined) {
    const drawLayer = (l: SpriteLayer) => {
        const im = imgs.get(l.sheet.image); if (!im) return;
        const { ox, oy, heading, rot } = layerPose(l, v);
        const fi = frameOf?.(l) ?? layerFrame(l, heading);
        const [x, y, w, h] = sheetRect(l.sheet, im, fi);
        const [dx, dy] = l.sheet.offsets?.[fi] ?? [0, 0];
        const s = v.k * (l.scale || 1);
        ctx.save();
        ctx.translate(ox, oy); ctx.rotate(rot);
        ctx.drawImage(im, x, y, w, h, (dx - l.pivot[0] * w) * s, (dy - l.pivot[1] * h) * s, w * s, h * s);
        ctx.restore();
    };
    layers.filter(l => !l.above).reverse().forEach(drawLayer);
    const bim = body?.image ? imgs.get(body.image) : undefined;
    if (body && bim) {
        const fi = v.bodyFrame ?? body.anims.idle?.frames?.[0] ?? 0;
        const [x, y, w, h] = sheetRect(body, bim, fi);
        const [dx, dy] = body.offsets?.[fi] ?? [0, 0];
        ctx.drawImage(bim, x, y, w, h, v.cx + (dx - w / 2) * v.k, v.cy + (dy - h / 2) * v.k, w * v.k, h * v.k);
    }
    layers.filter(l => l.above).forEach(drawLayer);
}
/** Size of the body picture (or the first layer's, if there is no body), in its own pixels. */
function bodySize(imgs: Map<string, HTMLImageElement>, body: SpriteSheet | undefined, layers: SpriteLayer[]) {
    const bim = body?.image ? imgs.get(body.image) : undefined;
    if (body && bim) { const r = sheetRect(body, bim, body.anims.idle?.frames?.[0] ?? 0); return Math.max(r[2], r[3]); }
    const l = layers[0], lim = l && imgs.get(l.sheet.image);
    if (l && lim) { const r = sheetRect(l.sheet, lim, layerFrame(l, 0)); return Math.max(r[2], r[3]); }
    return 100;
}

/** Small looping preview: the unit with its parts turning toward a target that circles it. */
function UnitComposite({ body, layers, forward, size = 150 }: { body?: SpriteSheet; layers: SpriteLayer[]; forward: number; size?: number }) {
    const ref = useRef<HTMLCanvasElement>(null);
    const imgs = useImages([body?.image, ...layers.map(l => l.sheet.image)]);
    useEffect(() => {
        let raf = 0;
        const t0 = performance.now();
        let last = t0, shotT = 0;
        const anims = new Map(layers.filter(l => l.aim === 'directions').map(l => [l, new DirAnimator(l.sheet)] as const));
        const frames = new Map<SpriteLayer, number>();
        const draw = (now: number) => {
            const c = ref.current; if (!c) return;
            const ctx = c.getContext('2d')!;
            ctx.clearRect(0, 0, size, size);
            const dt = Math.min(0.1, (now - last) / 1000); last = now;
            const k = (size * 0.62) / bodySize(imgs, body, layers);
            // aim at a point that hops between the front directions every couple of seconds, shooting
            const step = Math.floor((now - t0) / 2200) % 4;
            const a = forward + [0, 0.8, 0, -0.8][step];
            const target = { x: size / 2 + Math.sin(a) * size, y: size / 2 - Math.cos(a) * size };
            shotT += dt;
            const fire = shotT > 0.9; if (fire) shotT = 0;
            for (const [l, an] of anims) frames.set(l, an.update(dt, pickDir(a, dirsWith(l.sheet, 'aim'), forward ? 'down' : 'up'), fire));
            drawUnitStage(ctx, imgs, body, layers, { cx: size / 2, cy: size / 2, k, forward, target }, l => frames.get(l));
            raf = requestAnimationFrame(draw);
        };
        raf = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(raf);
    }, [imgs, body, layers, forward, size]);
    return <canvas ref={ref} width={size} height={size} className="anim-preview" />;
}

function LayersPanel({ id, full, setLayers, openLayer, setBusy }: {
    id: string; full: UnitStats; setLayers: (l: SpriteLayer[]) => void; openLayer: (i: number) => void; setBusy: (s: string) => void;
}) {
    const layers = full.layers ?? [];
    const forward = full.side === 'enemy' ? Math.PI : 0;
    const add = (sheet: SpriteSheet) => {
        const next = [...layers, { ...structuredClone(DEFAULT_LAYER), name: layers.length ? `Part ${layers.length + 1}` : 'Turret', sheet }];
        setLayers(next);
        openLayer(next.length - 1);
    };
    const addFromBody = () => {
        const b = full.sprite; if (!b?.image) return;
        add({ image: b.image, frames: structuredClone(b.frames), anims: {}, grid: b.grid ? { ...b.grid } : undefined });
    };
    const addUpload = async () => {
        const f = await pickFile('image/*'); if (!f) return;
        setBusy('Uploading…');
        try {
            const image = await uploadImage(f, `units/${id}-part${layers.length + 1}.${f.name.split('.').pop() ?? 'png'}`);
            add({ image, frames: [], anims: {} });
        } catch (e) { alert(String(e)); }
        setBusy('');
    };
    const move = (i: number, d: number) => {
        const j = i + d; if (j < 0 || j >= layers.length) return;
        const next = [...layers]; [next[i], next[j]] = [next[j], next[i]]; setLayers(next);
    };
    const remove = (i: number) => { if (confirm(`Remove the part "${layers[i].name}"?`)) setLayers(layers.filter((_, k) => k !== i)); };
    const aimText = (l: SpriteLayer) => l.aim === 'none' ? 'fixed' : l.aim === 'rotate' ? 'turns to aim'
        : l.aim === 'directions' ? `${dirsWith(l.sheet, 'aim').map(d => DIR_ARROW[d]).join(' ') || 'no'} directions set`
        : `aims with ${l.sheet.anims.turn?.frames?.length ?? 0} angle frames`;

    return <>
        <div className="h3">Extra parts (turrets, weapons…)</div>
        <div className="tiny muted" style={{ marginBottom: 6 }}>
            For units with parts that move on their own, like a tank turret on its hull. Each part has its own picture,
            sits where you put it, and can turn to face what the unit shoots at.
        </div>
        {layers.length > 0 && (
            <div className="dev-row" style={{ alignItems: 'flex-start' }}>
                <UnitComposite body={full.sprite} layers={layers} forward={forward} size={130} />
                <div className="layer-list grow">
                    {layers.map((l, i) => (
                        <div key={i} className="layer-item">
                            <FrameThumb sprite={l.sheet} frame={layerFrame(l, forward)} size={34} />
                            <div className="grow">
                                <b>{l.name}</b>
                                <div className="tiny muted">{l.above ? 'on top' : 'underneath'} · {aimText(l)}</div>
                                <div className="dev-row" style={{ marginTop: 3 }}>
                                    <button className="btn primary" onClick={() => openLayer(i)}>Set up…</button>
                                    <button className="btn ghost" title="Draw earlier (further under)" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                                    <button className="btn ghost" title="Draw later (further on top)" disabled={i === layers.length - 1} onClick={() => move(i, 1)}>↓</button>
                                    <button className="btn ghost" title="Remove this part" onClick={() => remove(i)}>✕</button>
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        )}
        <div className="dev-row" style={{ marginTop: 6 }}>
            <button className="btn" disabled={!full.sprite?.image} onClick={addFromBody}
                title="When the part is on the same sheet as the body (like the turret rows of a tank sheet)">+ Part from the body's sheet</button>
            <button className="btn" onClick={addUpload}>+ Part from a new picture…</button>
        </div>
    </>;
}

/** Place a part on the body, set where it turns, and test its aiming. */
function LayerEditor({ unitId, index, layer, onDone, onClose }: { unitId: string; index: number; layer: SpriteLayer; onDone: (l: SpriteLayer) => void; onClose: () => void }) {
    const full = unitStats(unitId);
    const forward = full.side === 'enemy' ? Math.PI : 0;
    const others = (full.layers ?? []).filter((_, i) => i !== index);
    const [l, setL] = useState<SpriteLayer>(() => structuredClone(layer));
    const [tool, setTool] = useState<'move' | 'pivot'>('move');
    const [zoom, setZoom] = useState(1);
    const [spin, setSpin] = useState(false);
    const [showOthers, setShowOthers] = useState(true);
    const [cutting, setCutting] = useState(false);
    const [dirSel, setDirSel] = useState<DirName>(forward ? 'downRight' : 'upRight');
    const [testFire, setTestFire] = useState(true);
    const SIZE = 460;
    const [target, setTarget] = useState({ x: SIZE / 2 + Math.sin(forward) * SIZE * 0.4, y: SIZE / 2 - Math.cos(forward) * SIZE * 0.4 });
    const canvas = useRef<HTMLCanvasElement>(null);
    const drag = useRef<{ what: 'target' | 'layer'; x: number; y: number; lx: number; ly: number } | null>(null);
    const imgs = useImages([full.sprite?.image, l.sheet.image, ...others.map(o => o.sheet.image)]);
    const k = ((SIZE * 0.55) / bodySize(imgs, full.sprite, [l])) * zoom;
    const view: StageView = { cx: SIZE / 2, cy: SIZE / 2, k, forward, target };
    const set = (patch: Partial<SpriteLayer>) => setL(c => ({ ...c, ...patch }));
    const turnCount = l.sheet.anims.turn?.frames?.length ?? 0;
    const forwardDir: DirName = forward ? 'down' : 'up';
    const aimDirs = dirsWith(l.sheet, 'aim');
    const pointAt = (d: DirName) => {
        const a = (Math.PI / 180) * { up: 0, upRight: 45, right: 90, downRight: 135, down: 180, downLeft: 225, left: 270, upLeft: 315 }[d];
        setSpin(false);
        setTarget({ x: SIZE / 2 + Math.sin(a) * SIZE * 0.4, y: SIZE / 2 - Math.cos(a) * SIZE * 0.4 });
    };

    // direction animations play live, like in battle
    const animator = useRef<DirAnimator | null>(null);
    const [dirFrame, setDirFrame] = useState<number | undefined>(undefined);
    const live = useRef({ target, l });
    live.current = { target, l };
    useEffect(() => {
        if (l.aim !== 'directions') { setDirFrame(undefined); return; }
        animator.current = new DirAnimator(l.sheet);
        let raf = 0, last = performance.now(), shotT = 0;
        const tick = (now: number) => {
            const dt = Math.min(0.1, (now - last) / 1000); last = now;
            const { target: t, l: cur } = live.current;
            const ox = SIZE / 2 + cur.x * k, oy = SIZE / 2 + cur.y * k;
            const heading = Math.atan2(t.x - ox, -(t.y - oy));
            const want = pickDir(heading, dirsWith(cur.sheet, 'aim'), forwardDir);
            shotT += dt;
            const fire = testFire && shotT > 0.8; if (fire) shotT = 0;
            setDirFrame(animator.current!.update(dt, want, fire));
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [l.aim, l.sheet, testFire, k]);

    // spinning test target
    useEffect(() => {
        if (!spin) return;
        let raf = 0;
        const tick = (now: number) => {
            const a = now / 1500;
            setTarget({ x: SIZE / 2 + Math.sin(a) * SIZE * 0.4, y: SIZE / 2 - Math.cos(a) * SIZE * 0.4 });
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [spin]);

    useEffect(() => {
        const c = canvas.current; if (!c) return;
        const ctx = c.getContext('2d')!;
        ctx.clearRect(0, 0, SIZE, SIZE);
        // tile-ish grid so the size is easy to judge
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        for (let g = 0; g <= SIZE; g += 23) { ctx.beginPath(); ctx.moveTo(g, 0); ctx.lineTo(g, SIZE); ctx.moveTo(0, g); ctx.lineTo(SIZE, g); ctx.stroke(); }
        const all = showOthers ? [...others, l] : [l];
        drawUnitStage(ctx, imgs, full.sprite, all, view, o => (o === l ? dirFrame : undefined));
        const { ox, oy, heading, rot } = layerPose(l, view);
        // outline of this part
        const im = imgs.get(l.sheet.image);
        if (im) {
            const [, , w, h] = sheetRect(l.sheet, im, dirFrame ?? layerFrame(l, heading));
            const s = k * (l.scale || 1);
            ctx.save(); ctx.translate(ox, oy); ctx.rotate(rot);
            ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(120,190,255,0.9)'; ctx.lineWidth = 1;
            ctx.strokeRect(-l.pivot[0] * w * s, -l.pivot[1] * h * s, w * s, h * s);
            ctx.restore(); ctx.setLineDash([]);
        }
        // aim line + target
        if (l.aim !== 'none') {
            ctx.strokeStyle = 'rgba(255,80,80,0.45)'; ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(target.x, target.y); ctx.stroke();
        }
        ctx.fillStyle = '#ff5050'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(target.x, target.y, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(target.x, target.y, 3, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
        // turning point
        ctx.strokeStyle = '#ffd84a'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(ox - 10, oy); ctx.lineTo(ox + 10, oy); ctx.moveTo(ox, oy - 10); ctx.lineTo(ox, oy + 10); ctx.stroke();
        ctx.beginPath(); ctx.arc(ox, oy, 5, 0, Math.PI * 2); ctx.stroke();
        // forward arrow
        ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(forward ? '▼ unit faces this way' : '▲ unit faces this way', SIZE / 2, forward ? SIZE - 8 : 16);
    });

    const at = (e: React.MouseEvent) => {
        const r = canvas.current!.getBoundingClientRect();
        return { x: ((e.clientX - r.left) * SIZE) / r.width, y: ((e.clientY - r.top) * SIZE) / r.height };
    };
    const down = (e: React.MouseEvent) => {
        const p = at(e);
        if (Math.hypot(p.x - target.x, p.y - target.y) < 14) { setSpin(false); drag.current = { what: 'target', x: p.x, y: p.y, lx: 0, ly: 0 }; return; }
        if (tool === 'move') { drag.current = { what: 'layer', x: p.x, y: p.y, lx: l.x, ly: l.y }; return; }
        // set the turning point here, keeping the picture where it is
        const { ox, oy, heading, rot } = layerPose(l, view);
        const im = imgs.get(l.sheet.image); if (!im) return;
        const [, , w, h] = sheetRect(l.sheet, im, dirFrame ?? layerFrame(l, heading));
        const s = k * (l.scale || 1);
        const dx = p.x - ox, dy = p.y - oy;
        const lx = (dx * Math.cos(-rot) - dy * Math.sin(-rot)) / s, ly = (dx * Math.sin(-rot) + dy * Math.cos(-rot)) / s;
        const px = Math.max(-1, Math.min(2, l.pivot[0] + lx / w)), py = Math.max(-1, Math.min(2, l.pivot[1] + ly / h));
        set({ pivot: [round3(px), round3(py)], x: round1((p.x - view.cx) / k), y: round1((p.y - view.cy) / k) });
    };
    const moveMouse = (e: React.MouseEvent) => {
        const d = drag.current; if (!d) return;
        const p = at(e);
        if (d.what === 'target') setTarget(p);
        else set({ x: round1(d.lx + (p.x - d.x) / k), y: round1(d.ly + (p.y - d.y) / k) });
    };
    const nudge = (dx: number, dy: number) => set({ x: round1(l.x + dx), y: round1(l.y + dy) });

    return (
        <div className="modal-back layer-back">
            <div className="cutter panel" onClick={e => e.stopPropagation()}>
                <div className="army-head">
                    <div className="h2" style={{ margin: 0 }}>Part: {l.name} <span className="tiny muted">on {full.name}</span></div>
                    <div className="army-actions">
                        <button className="btn" onClick={onClose}>Cancel</button>
                        <button className="btn primary" onClick={() => onDone(l)}>Done</button>
                    </div>
                </div>
                <div className="cutter-body">
                    <div className="cutter-left">
                        <div className="dev-row">
                            <div className="tabs">
                                <button className={`tab ${tool === 'move' ? 'active' : ''}`} onClick={() => setTool('move')}>✥ Move part</button>
                                <button className={`tab ${tool === 'pivot' ? 'active' : ''}`} onClick={() => setTool('pivot')}>⊕ Set turning point</button>
                            </div>
                            <label className="tiny"><input type="checkbox" checked={spin} onChange={e => setSpin(e.target.checked)} /> Spin the target</label>
                            {l.aim === 'directions' && <label className="tiny"><input type="checkbox" checked={testFire} onChange={e => setTestFire(e.target.checked)} /> Test shooting</label>}
                            {others.length > 0 && <label className="tiny"><input type="checkbox" checked={showOthers} onChange={e => setShowOthers(e.target.checked)} /> Show other parts</label>}
                            <span className="grow" />
                            <button className="btn" onClick={() => setZoom(z => Math.max(0.25, z / 1.25))}>−</button>
                            <span className="tiny">{Math.round(zoom * 100)}%</span>
                            <button className="btn" onClick={() => setZoom(z => Math.min(6, z * 1.25))}>+</button>
                        </div>
                        <div className="tiny muted">
                            {tool === 'move'
                                ? 'Drag anywhere to slide the part (dashed box) onto the body. The yellow cross moves with it.'
                                : 'Click the spot the part turns around, e.g. the middle of a turret ring. The picture stays put; only the yellow cross moves.'}
                            {' '}Drag the red dot to test aiming.
                        </div>
                        <div className="cutter-canvas layer-stage">
                            <canvas ref={canvas} width={SIZE} height={SIZE} onMouseDown={down} onMouseMove={moveMouse}
                                onMouseUp={() => { drag.current = null; }} onMouseLeave={() => { drag.current = null; }}
                                style={{ cursor: tool === 'move' ? 'move' : 'crosshair' }} />
                        </div>
                        <div className="dev-row tiny">
                            <span className="muted">Nudge:</span>
                            <button className="btn" onClick={() => nudge(-1, 0)}>←</button>
                            <button className="btn" onClick={() => nudge(0, -1)}>↑</button>
                            <button className="btn" onClick={() => nudge(0, 1)}>↓</button>
                            <button className="btn" onClick={() => nudge(1, 0)}>→</button>
                            <label className="mini-num">x<input type="number" step={0.5} value={l.x} onChange={e => set({ x: Number(e.target.value) })} /></label>
                            <label className="mini-num">y<input type="number" step={0.5} value={l.y} onChange={e => set({ y: Number(e.target.value) })} /></label>
                            <button className="btn ghost" onClick={() => set({ x: 0, y: 0, pivot: [0.5, 0.5] })}>Centre it</button>
                        </div>
                    </div>

                    <div className="cutter-right">
                        <label className="dev-field"><span>Name</span>
                            <input value={l.name} onChange={e => set({ name: e.target.value })} /></label>

                        <div className="h3">Picture</div>
                        <div className="dev-row">
                            <FrameThumb sprite={l.sheet} frame={layerFrame(l, forward)} size={64} />
                            <div className="dev-stack">
                                <button className="btn primary" onClick={() => setCutting(true)}>Cut frames &amp; animations…</button>
                                <div className="tiny muted">{l.sheet.frames.length ? `${l.sheet.frames.length} frames cut` : 'Whole picture'}</div>
                            </div>
                        </div>

                        <div className="h3">Drawn</div>
                        <div className="tabs">
                            <button className={`tab ${l.above ? 'active' : ''}`} onClick={() => set({ above: true })}>On top of the body</button>
                            <button className={`tab ${!l.above ? 'active' : ''}`} onClick={() => set({ above: false })}>Under the body</button>
                        </div>

                        <div className="h3">Turning</div>
                        <div className="choice-list">
                            {([
                                ['directions', 'Animation for each direction', 'For each direction it shoots, pick the frames that turn it there (e.g. turret frames from facing up to facing up-right). It turns back the same way.'],
                                ['none', 'Stays still', 'Fixed to the body. Plays its own idle / move / attack / death.'],
                                ['rotate', 'Turns the picture to aim', 'The game rotates the picture. Draw it pointing the way the unit faces.'],
                                ['frames', 'Uses pre-drawn angles', 'Picks the right frame from a full circle of angles (like the tank sheet). Set them in "turn" when cutting frames.'],
                            ] as const).map(([v, t, d]) => (
                                <label key={v} className={`choice ${l.aim === v ? 'active' : ''}`}>
                                    <input type="radio" checked={l.aim === v} onChange={() => set({ aim: v })} />
                                    <div><b>{t}</b><div className="tiny muted">{d}</div></div>
                                </label>
                            ))}
                        </div>
                        {l.aim === 'frames' && <>
                            {turnCount === 0
                                ? <div className="tiny warn-note">No angle frames yet. Press <b>Cut frames &amp; animations</b> and fill the <b>turn</b> row, starting with any angle and going round in order.</div>
                                : <div className="tiny muted">{turnCount} angle frames, one every {Math.round(360 / turnCount)}°.</div>}
                            <div className="dev-row">
                                <label className="dev-field"><span>First frame points</span>
                                    <select value={l.firstDir} onChange={e => set({ firstDir: e.target.value as SpriteLayer['firstDir'] })}>
                                        {Object.entries(HEADINGS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                                    </select></label>
                                <label className="dev-field"><span>Then turns</span>
                                    <select value={l.clockwise ? 'cw' : 'ccw'} onChange={e => set({ clockwise: e.target.value === 'cw' })}>
                                        <option value="cw">Clockwise ↻</option>
                                        <option value="ccw">Anticlockwise ↺</option>
                                    </select></label>
                            </div>
                            <div className="tiny muted">Tick <b>Spin the target</b>: if the part points away from the red dot, change these two.</div>
                        </>}
                        {l.aim === 'directions' && <>
                            <div className="tiny muted" style={{ marginBottom: 4 }}>
                                Click a direction to point the red dot there. Player units shoot ↖ ↑ ↗ (and ← → at the sides);
                                defenders face down and shoot ↙ ↓ ↘. Straight ahead with no frames set = its resting pose.
                            </div>
                            <Compass sel={dirSel} has={d => aimDirs.includes(d)} onSel={d => { setDirSel(d); pointAt(d); }}
                                cell={d => { const f = l.sheet.anims[`aim:${d}`]?.frames; return f?.length ? <FrameThumb sprite={l.sheet} frame={f[f.length - 1]} size={30} /> : null; }} />
                            <button className="btn primary wide" style={{ marginTop: 6 }} onClick={() => setCutting(true)}>
                                Set frames for {DIR_ARROW[dirSel]} {DIR_LABEL[dirSel]}…</button>
                            <div className="tiny muted" style={{ marginTop: 4 }}>
                                {aimDirs.length ? `Set: ${aimDirs.map(d => DIR_ARROW[d]).join(' ')}. Directions left empty use the nearest one that is set.`
                                    : 'No directions set yet. The part needs its frames cut first (the body\'s sheet is already cut if you used it).'}
                            </div>
                        </>}
                        {(l.aim === 'rotate' || l.aim === 'frames') && (
                            <label className="dev-field">
                                <span>Turn speed <b>{l.turnSpeed}°</b> per second</span>
                                <input type="range" min={30} max={1080} step={10} value={l.turnSpeed} onChange={e => set({ turnSpeed: Number(e.target.value) })} />
                            </label>
                        )}

                        <div className="h3">Size</div>
                        <label className="dev-field">
                            <span>Compared with the body <b>{(l.scale || 1).toFixed(2)}×</b></span>
                            <input type="range" min={0.2} max={3} step={0.05} value={l.scale || 1} onChange={e => set({ scale: Number(e.target.value) })} />
                        </label>
                        <div className="tiny muted">Leave at 1× when the part comes from the same artwork as the body.</div>
                    </div>
                </div>
            </div>
            {cutting && (
                <SpriteCutter title={`${full.name}: ${l.name}`} sprite={l.sheet} animNames={l.aim === 'directions' ? ['idle', 'attack', 'death'] : LAYER_ANIMS} building part
                    dirKinds={l.aim === 'directions' ? ['aim', 'fire'] : undefined} startDir={dirSel}
                    pivot={l.pivot} onPivot={pv => setL(c => {
                        const r = c.sheet.frames[layerFrame(c, forward)];
                        const im = imgs.get(c.sheet.image);
                        const w = r?.[2] ?? im?.naturalWidth ?? 0, h = r?.[3] ?? im?.naturalHeight ?? 0;
                        const sc = c.scale || 1;
                        return { ...c, pivot: pv, x: round1(c.x + (pv[0] - c.pivot[0]) * w * sc), y: round1(c.y + (pv[1] - c.pivot[1]) * h * sc) };
                    })}
                    onClose={() => setCutting(false)}
                    onDone={sp => {
                        set({ sheet: sp });
                        setCutting(false);
                    }} />
            )}
        </div>
    );
}
const round1 = (n: number) => Math.round(n * 10) / 10;
const round3 = (n: number) => Math.round(n * 1000) / 1000;


// ---------------------------------------------------------------- lining frames up
type Offsets = ([number, number] | null)[];
const maskCache = new Map<string, { w: number; h: number; a: Uint8Array; n: number }>();
/** Which pixels of a frame are solid. */
function frameMask(img: HTMLImageElement, r: Rect) {
    const key = `${img.src}|${r.join(',')}`;
    let m = maskCache.get(key);
    if (m) return m;
    const [x, y, w, h] = r;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, x, y, w, h, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const a = new Uint8Array(w * h);
    let n = 0;
    for (let i = 0; i < w * h; i++) if (d[i * 4 + 3] > 60) { a[i] = 1; n++; }
    m = { w, h, a, n };
    maskCache.set(key, m);
    return m;
}
/** Nudge for frame `cur` that best overlaps frame `ref` (as it is lined up now). */
function autoOffset(img: HTMLImageElement, sp: SpriteSheet, ref: number, cur: number, R = 32): [number, number] {
    const A = frameMask(img, sp.frames[ref] as Rect), B = frameMask(img, sp.frames[cur] as Rect);
    const [rox, roy] = sp.offsets?.[ref] ?? [0, 0];
    const pts: number[] = [];
    const step = B.n > 12000 ? 2 : 1;
    for (let v = 0; v < B.h; v += step) for (let u = 0; u < B.w; u += step) if (B.a[v * B.w + u]) pts.push(u, v);
    const bx = (A.w - B.w) / 2 - rox, by = (A.h - B.h) / 2 - roy;
    const score = (dx: number, dy: number) => {
        let ov = 0;
        for (let i = 0; i < pts.length; i += 2) {
            const s = Math.round(pts[i] + dx + bx), t = Math.round(pts[i + 1] + dy + by);
            if (s >= 0 && t >= 0 && s < A.w && t < A.h && A.a[t * A.w + s]) ov++;
        }
        const n = pts.length / 2;
        return ov / (n + A.n / (step * step) - ov);
    };
    let best: [number, number] = [0, 0], bs = -1;
    for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) { const v = score(dx, dy); if (v > bs) { bs = v; best = [dx, dy]; } }
    const [cx, cy] = best;
    for (let dy = cy - 2; dy <= cy + 2; dy++) for (let dx = cx - 2; dx <= cx + 2; dx++) { const v = score(dx, dy); if (v > bs) { bs = v; best = [dx, dy]; } }
    return best;
}

/** Solid, fully opaque pixels of a frame (soft shadows left out), with their centre. */
function rigidMask(img: HTMLImageElement, r: Rect) {
    const [x, y, w, h] = r;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, x, y, w, h, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const a = new Uint8Array(w * h);
    let n = 0, sx = 0, sy = 0;
    for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
        const i = v * w + u;
        if (d[i * 4 + 3] > 200) { a[i] = 1; n++; sx += u; sy += v; }
    }
    return { w, h, a, n, cx: n ? sx / n : w / 2, cy: n ? sy / n : h / 2, d };
}
/** Middle of the part in a frame (opaque, not-dark pixels, so a dark barrel doesn't pull it), in frame pixels. */
function partMiddle(img: HTMLImageElement, r: Rect): [number, number] {
    const m = rigidMask(img, r);
    let sx = 0, sy = 0, n = 0;
    for (let v = 0; v < m.h; v++) for (let u = 0; u < m.w; u++) {
        const i = v * m.w + u;
        if (m.a[i] && (m.d[i * 4] + m.d[i * 4 + 1] + m.d[i * 4 + 2]) / 3 > 60) { sx += u; sy += v; n++; }
    }
    return n ? [sx / n, sy / n] : [m.cx, m.cy];
}
/**
 * For a part that turns (a turret): find how far frame `cur` is turned compared with `ref`, then the nudge that puts
 * the turning point (pivot, 0..1 of the frame) on the same spot in both. Matching outlines alone fails for big turns.
 */
function turnAlign(img: HTMLImageElement, sp: SpriteSheet, ref: number, cur: number, pivot: [number, number]) {
    const A = rigidMask(img, sp.frames[ref] as Rect), B = rigidMask(img, sp.frames[cur] as Rect);
    const step = Math.max(1, Math.ceil(Math.sqrt(A.n / 2500)));
    const pts: number[] = [];
    for (let v = 0; v < A.h; v += step) for (let u = 0; u < A.w; u += step) if (A.a[v * A.w + u]) pts.push(u - A.cx, v - A.cy);
    const nA = pts.length / 2, nB = B.n / (step * step);
    const score = (th: number, tx: number, ty: number) => {
        const c = Math.cos(th), s = Math.sin(th);
        let hits = 0;
        for (let i = 0; i < pts.length; i += 2) {
            const x = Math.round(B.cx + tx + c * pts[i] - s * pts[i + 1]), y = Math.round(B.cy + ty + s * pts[i] + c * pts[i + 1]);
            if (x >= 0 && y >= 0 && x < B.w && y < B.h && B.a[y * B.w + x]) hits++;
        }
        return hits / (nA + nB - hits);
    };
    const D = Math.PI / 180;
    const coarse: [number, number][] = [];
    for (let deg = 0; deg < 360; deg += 3) coarse.push([deg, score(deg * D, 0, 0)]);
    coarse.sort((a, b) => b[1] - a[1]);
    let best = { th: 0, tx: 0, ty: 0, sc: -1 };
    for (const [deg] of coarse.slice(0, 3)) {
        for (let dd = -3; dd <= 3; dd += 0.5)
            for (let ty = -4; ty <= 4; ty++) for (let tx = -4; tx <= 4; tx++) {
                const v = score((deg + dd) * D, tx, ty);
                if (v > best.sc) best = { th: (deg + dd) * D, tx, ty, sc: v };
            }
    }
    const [rox, roy] = sp.offsets?.[ref] ?? [0, 0];
    const px = pivot[0] * A.w - rox - A.cx, py = pivot[1] * A.h - roy - A.cy; // turning point, from the ref part's centre
    const c = Math.cos(best.th), sn = Math.sin(best.th);
    const qx = B.cx + best.tx + c * px - sn * py, qy = B.cy + best.ty + sn * px + c * py; // the same point in cur
    const off: [number, number] = [Math.round(pivot[0] * B.w - qx), Math.round(pivot[1] * B.h - qy)];
    let deg = Math.round(best.th / D) % 360; if (deg > 180) deg -= 360;
    return { off, deg, match: best.sc };
}

function FrameAligner({ sp, img, list, animLabel, setOffsets, pivot: pivotProp, onPivot }: {
    sp: SpriteSheet; img: HTMLImageElement; list: number[]; animLabel: string; setOffsets: (fn: (o: Offsets) => Offsets) => void;
    /** Turning point of a part (0..1 of the frame), and how to change it. Without these the frame centre is used. */
    pivot?: [number, number]; onPivot?: (p: [number, number]) => void;
}) {
    const [localPivot, setLocalPivot] = useState<[number, number]>([0.5, 0.5]);
    const pivot = pivotProp ?? localPivot;
    const setPivot = (pv: [number, number]) => { const r: [number, number] = [round3(pv[0]), round3(pv[1])]; if (onPivot) onPivot(r); else setLocalPivot(r); };
    const [method, setMethod] = useState<'turn' | 'shape'>(pivotProp ? 'turn' : 'shape');
    const [picking, setPicking] = useState(false);
    const [info, setInfo] = useState<Record<number, string>>({});
    const frames = (list.length ? list : sp.frames.map((_, i) => i)).filter(i => i < sp.frames.length);
    const [pos, setPos] = useState(0);
    const [ghost, setGhost] = useState<'rest' | 'first' | 'prev'>('rest');
    const [play, setPlay] = useState(false);
    const [zoom, setZoom] = useState(1);
    const [playI, setPlayI] = useState(0);
    const canvas = useRef<HTMLCanvasElement>(null);
    const drag = useRef<{ x: number; y: number; o: [number, number] } | null>(null);
    const SIZE = 420;
    const p = Math.min(pos, Math.max(0, frames.length - 1));
    const cur = frames[p];
    const restF = sp.anims.idle?.frames?.[0] ?? frames[0];
    const refF = ghost === 'rest' ? restF : ghost === 'first' ? frames[0] : frames[Math.max(0, p - 1)];
    const off = (i: number): [number, number] => sp.offsets?.[i] ?? [0, 0];
    const sizes = [...frames, refF].map(i => sp.frames[i]).filter(Boolean);
    const k = Math.min((SIZE * 0.85) / Math.max(1, ...sizes.map(r => r[2])), (SIZE * 0.85) / Math.max(1, ...sizes.map(r => r[3]))) * zoom;
    const setOff = (i: number, o: [number, number]) => setOffsets(prev => {
        const a = [...prev];
        while (a.length < sp.frames.length) a.push(null);
        a[i] = o[0] || o[1] ? o : null;
        return a;
    });

    useEffect(() => {
        if (!play) return;
        const rate = sp.anims[Object.keys(sp.anims).find(a => sp.anims[a as SheetAnimName]?.frames === list) as SheetAnimName]?.frameRate ?? 8;
        const id = setInterval(() => setPlayI(i => i + 1), 1000 / Math.max(1, rate));
        return () => clearInterval(id);
    }, [play, sp, list]);

    useEffect(() => {
        const c = canvas.current; if (!c) return;
        const ctx = c.getContext('2d')!;
        ctx.clearRect(0, 0, SIZE, SIZE);
        const drawAt = (i: number, alpha: number) => {
            const r = sp.frames[i]; if (!r) return;
            const [x, y, w, h] = r, [ox, oy] = off(i);
            ctx.globalAlpha = alpha;
            ctx.drawImage(img, x, y, w, h, SIZE / 2 + (ox - w / 2) * k, SIZE / 2 + (oy - h / 2) * k, w * k, h * k);
            ctx.globalAlpha = 1;
        };
        if (play) drawAt(frames[playI % frames.length], 1);
        else if (picking) drawAt(refF, 1);
        else {
            if (refF !== cur) drawAt(refF, 0.35);
            drawAt(cur, refF !== cur ? 0.8 : 1);
        }
        // the turning point: every frame should have the same spot (e.g. the turret ring's middle) under it
        const r = sp.frames[picking ? refF : cur];
        const pxp = SIZE / 2 + (pivot[0] - 0.5) * (r?.[2] ?? 0) * k, pyp = SIZE / 2 + (pivot[1] - 0.5) * (r?.[3] ?? 0) * k;
        ctx.strokeStyle = 'rgba(255,216,74,0.35)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(pxp, 0); ctx.lineTo(pxp, SIZE); ctx.moveTo(0, pyp); ctx.lineTo(SIZE, pyp); ctx.stroke();
        ctx.strokeStyle = '#ffd84a'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(pxp, pyp, 6, 0, Math.PI * 2); ctx.moveTo(pxp - 11, pyp); ctx.lineTo(pxp + 11, pyp); ctx.moveTo(pxp, pyp - 11); ctx.lineTo(pxp, pyp + 11); ctx.stroke();
    });

    // arrow keys nudge the frame
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || cur === undefined) return;
            const d = e.shiftKey ? 5 : 1;
            const m: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] };
            if (m[e.key]) { e.preventDefault(); const [ox, oy] = off(cur); setOff(cur, [ox + m[e.key][0], oy + m[e.key][1]]); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    const at = (e: React.MouseEvent) => {
        const r = canvas.current!.getBoundingClientRect();
        return { x: ((e.clientX - r.left) * SIZE) / r.width, y: ((e.clientY - r.top) * SIZE) / r.height };
    };
    const solve = (i: number): [number, number] => {
        if (method === 'shape') return autoOffset(img, sp, refF, i);
        const res = turnAlign(img, sp, refF, i, pivot);
        setInfo(m => ({ ...m, [i]: `turned ${res.deg}° from the faded frame · match ${Math.round(res.match * 100)}%` }));
        return res.off;
    };
    const autoOne = () => { if (cur !== refF) setOff(cur, solve(cur)); };
    const findMiddle = () => {
        const r = sp.frames[refF] as Rect; if (!r) return;
        const [mx, my] = partMiddle(img, r), [rox, roy] = off(refF);
        setPivot([(mx + rox) / r[2], (my + roy) / r[3]]);
    };
    /** Every frame used by a turning animation (all directions, angle frames). */
    const turnFrames = [...new Set(Object.entries(sp.anims).filter(([a]) => /^(aim|fire):|^turn$/.test(a)).flatMap(([, d]) => d?.frames ?? []))]
        .filter(i => i < sp.frames.length);
    const autoEveryDir = () => {
        const out = turnFrames.map(i => [i, i === refF ? off(i) : solve(i)] as const);
        setOffsets(prev => {
            const a = [...prev];
            while (a.length < sp.frames.length) a.push(null);
            for (const [i, o] of out) a[i] = o[0] || o[1] ? o : null;
            return a;
        });
    };
    const autoAll = () => {
        const out: [number, number][] = frames.map(i => (i === refF ? off(i) : solve(i)));
        setOffsets(prev => {
            const a = [...prev];
            while (a.length < sp.frames.length) a.push(null);
            frames.forEach((i, j) => { a[i] = out[j][0] || out[j][1] ? out[j] : null; });
            return a;
        });
    };
    if (cur === undefined) return <div className="muted pad">This sheet has no frames yet.</div>;
    const [ox, oy] = off(cur);

    return (
        <div className="aligner">
            <div className="tiny muted">
                Lining up <b>{list.length ? animLabel : 'all frames'}</b> (click another animation on the right to switch). The faded picture is the
                {' '}{ghost === 'rest' ? 'resting (first idle)' : ghost === 'first' ? 'first' : 'previous'} frame. Drag the frame, or use the arrow keys
                (Shift = 5px), until the parts that shouldn't move, like a turret's base, sit exactly on top of it.
            </div>
            <div className="dev-row">
                <label className="tiny">Faded frame{' '}
                    <select value={ghost} onChange={e => setGhost(e.target.value as typeof ghost)}>
                        <option value="rest">Resting pose</option>
                        <option value="first">First of this animation</option>
                        <option value="prev">Previous frame</option>
                    </select></label>
                <label className="tiny"><input type="checkbox" checked={play} onChange={e => setPlay(e.target.checked)} /> Play to check</label>
                <span className="grow" />
                <button className="btn" onClick={() => setZoom(z => Math.max(0.25, z / 1.25))}>−</button>
                <span className="tiny">{Math.round(zoom * 100)}%</span>
                <button className="btn" onClick={() => setZoom(z => Math.min(6, z * 1.25))}>+</button>
            </div>
            <div className="dev-row tiny">
                <span className="muted">Auto line up for</span>
                <div className="tabs">
                    <button className={`tab ${method === 'turn' ? 'active' : ''}`} onClick={() => setMethod('turn')}
                        title="The picture turns (turret, gun): keeps the turning point in the same place">a turning part</button>
                    <button className={`tab ${method === 'shape' ? 'active' : ''}`} onClick={() => setMethod('shape')}
                        title="The picture changes shape but doesn't turn (walking, recoil): matches the outlines">same direction</button>
                </div>
                <span className="grow" />
                <button className={`btn ${picking ? 'primary' : ''}`} onClick={() => setPicking(v => !v)}
                    title="Click the spot the part turns around on the resting frame">{picking ? 'Click the turning point…' : '⊕ Set turning point'}</button>
                <button className="btn" onClick={findMiddle} title="Put the turning point in the middle of the part (dark barrels ignored)">Find middle</button>
            </div>
            {method === 'turn' && <div className="tiny muted">
                The yellow circle is the turning point. Put it on the middle of the turret ring on the resting frame
                ({picking ? 'click it now' : 'Set turning point or Find middle'}), then press Auto line up all.
            </div>}
            <div className="cutter-canvas layer-stage">
                <canvas ref={canvas} width={SIZE} height={SIZE} style={{ cursor: picking ? 'crosshair' : 'move' }}
                    onMouseDown={e => {
                        const q = at(e);
                        if (picking) {
                            const r = sp.frames[refF]; if (!r) return;
                            setPivot([(q.x - SIZE / 2) / (k * r[2]) + 0.5, (q.y - SIZE / 2) / (k * r[3]) + 0.5]);
                            setPicking(false);
                            return;
                        }
                        drag.current = { x: q.x, y: q.y, o: off(cur) };
                    }}
                    onMouseMove={e => {
                        const d = drag.current; if (!d) return;
                        const q = at(e);
                        setOff(cur, [Math.round(d.o[0] + (q.x - d.x) / k), Math.round(d.o[1] + (q.y - d.y) / k)]);
                    }}
                    onMouseUp={() => { drag.current = null; }} onMouseLeave={() => { drag.current = null; }} />
            </div>
            <div className="dev-row tiny">
                <button className="btn" disabled={p === 0} onClick={() => setPos(p - 1)}>◀</button>
                <b>Frame {cur}</b> <span className="muted">({p + 1} of {frames.length})</span>
                <button className="btn" disabled={p >= frames.length - 1} onClick={() => setPos(p + 1)}>▶</button>
                <label className="mini-num">x<input type="number" value={ox} onChange={e => setOff(cur, [Number(e.target.value), oy])} /></label>
                <label className="mini-num">y<input type="number" value={oy} onChange={e => setOff(cur, [ox, Number(e.target.value)])} /></label>
                <button className="btn ghost" onClick={() => setOff(cur, [0, 0])}>Reset</button>
                {info[cur] && <span className="muted">{info[cur]}</span>}
                <span className="grow" />
                <button className="btn" disabled={cur === refF} onClick={autoOne} title="Find the nudge that best covers the faded frame">Auto line up</button>
                <button className="btn primary" onClick={autoAll} title="Line every frame of this animation up with the faded frame">Auto line up all</button>
                {method === 'turn' && turnFrames.length > frames.length && <button className="btn primary" onClick={autoEveryDir}
                    title="Every frame of every direction (and angle frames), all at once">Every direction ({turnFrames.length})</button>}
                <button className="btn ghost" onClick={() => { if (confirm('Reset the nudges of every frame in this animation?')) setOffsets(prev => prev.map((o, i) => (frames.includes(i) ? null : o))); }}>Reset all</button>
            </div>
            <div className="aligner-strip">
                {frames.map((f, j) => (
                    <div key={j} className={`aligner-thumb ${j === p ? 'active' : ''} ${sp.offsets?.[f] ? 'moved' : ''}`} onClick={() => setPos(j)} title={`Frame ${f}`}>
                        <FrameThumb sprite={sp} frame={f} size={40} />
                    </div>
                ))}
            </div>
        </div>
    );
}

// ---------------------------------------------------------------- portrait from the sprite
function PortraitMaker({ id, onDone, onClose }: { id: string; onDone: (path: string) => void; onClose: () => void }) {
    const full = unitStats(id);
    const body = full.sprite;
    const layers = full.layers ?? [];
    const forward = full.side === 'enemy' ? Math.PI : 0;
    const [bodyFrame, setBodyFrame] = useState(body?.anims.idle?.frames?.[0] ?? 0);
    const [withParts, setWithParts] = useState(layers.length > 0);
    const [poses, setPoses] = useState<Record<number, string>>({});
    const [zoom, setZoom] = useState(1);
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const [busy, setBusy] = useState(false);
    const imgs = useImages([body?.image, ...layers.map(l => l.sheet.image)]);
    const canvas = useRef<HTMLCanvasElement>(null);
    const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
    const SIZE = 256;

    const render = (ctx: CanvasRenderingContext2D) => {
        ctx.clearRect(0, 0, SIZE, SIZE);
        const k = ((SIZE * 0.8) / bodySize(imgs, body, layers)) * zoom;
        const shown = withParts ? layers.filter((_, i) => poses[i] !== 'hide') : [];
        drawUnitStage(ctx, imgs, body, shown, { cx: SIZE / 2 + pan.x, cy: SIZE / 2 + pan.y, k, forward, bodyFrame }, l => {
            const pose = poses[layers.indexOf(l)] ?? 'rest';
            if (pose === 'rest' || pose === 'hide') return undefined;
            const f = l.sheet.anims[`aim:${pose as DirName}`]?.frames;
            return f?.length ? f[f.length - 1] : undefined;
        });
    };
    useEffect(() => { const c = canvas.current; if (c) render(c.getContext('2d')!); });

    const save = async () => {
        const c = document.createElement('canvas'); c.width = c.height = SIZE;
        render(c.getContext('2d')!);
        const blob = await new Promise<Blob | null>(res => c.toBlob(res, 'image/png'));
        if (!blob) return;
        setBusy(true);
        try { onDone(await uploadImage(blob, `units/${id}-portrait.png`)); } catch (e) { alert(String(e)); }
        setBusy(false);
    };
    const at = (e: React.MouseEvent) => {
        const r = canvas.current!.getBoundingClientRect();
        return { x: ((e.clientX - r.left) * SIZE) / r.width, y: ((e.clientY - r.top) * SIZE) / r.height };
    };

    return (
        <div className="modal-back layer-back">
            <div className="cutter panel portrait-maker" onClick={e => e.stopPropagation()}>
                <div className="army-head">
                    <div className="h2" style={{ margin: 0 }}>Portrait: {full.name}</div>
                    <div className="army-actions">
                        <button className="btn" onClick={onClose}>Cancel</button>
                        <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Use as portrait'}</button>
                    </div>
                </div>
                <div className="cutter-body">
                    <div className="dev-stack" style={{ alignItems: 'center' }}>
                        <canvas ref={canvas} width={SIZE} height={SIZE} className="anim-preview" style={{ width: 300, height: 300, cursor: 'move' }}
                            onMouseDown={e => { const q = at(e); drag.current = { x: q.x, y: q.y, px: pan.x, py: pan.y }; }}
                            onMouseMove={e => { const d = drag.current; if (!d) return; const q = at(e); setPan({ x: d.px + q.x - d.x, y: d.py + q.y - d.y }); }}
                            onMouseUp={() => { drag.current = null; }} onMouseLeave={() => { drag.current = null; }} />
                        <label className="dev-field" style={{ width: 300 }}>
                            <span>Zoom <b>{zoom.toFixed(2)}×</b> · drag the picture to move it</span>
                            <input type="range" min={0.5} max={4} step={0.05} value={zoom} onChange={e => setZoom(Number(e.target.value))} />
                        </label>
                        <button className="btn ghost" onClick={() => { setPan({ x: 0, y: 0 }); setZoom(1); }}>Centre</button>
                    </div>
                    <div className="cutter-right grow" style={{ width: 'auto' }}>
                        <div className="h3">Body frame</div>
                        {body?.frames?.length ? (
                            <div className="aligner-strip wrap">
                                {body.frames.map((_, f) => (
                                    <div key={f} className={`aligner-thumb ${f === bodyFrame ? 'active' : ''}`} onClick={() => setBodyFrame(f)} title={`Frame ${f}`}>
                                        <FrameThumb sprite={body} frame={f} size={44} />
                                    </div>
                                ))}
                            </div>
                        ) : <div className="tiny muted">{body?.image ? 'The body is one picture.' : 'No body sprite.'}</div>}
                        {layers.length > 0 && <>
                            <div className="h3">Extra parts</div>
                            <label className="tiny"><input type="checkbox" checked={withParts} onChange={e => setWithParts(e.target.checked)} /> Include extra parts</label>
                            {withParts && layers.map((l, i) => {
                                const dirs = dirsWith(l.sheet, 'aim');
                                return (
                                    <label key={i} className="dev-field">
                                        <span>{l.name}</span>
                                        <select value={poses[i] ?? 'rest'} onChange={e => setPoses(ps => ({ ...ps, [i]: e.target.value }))}>
                                            <option value="rest">Resting pose</option>
                                            {dirs.map(d => <option key={d} value={d}>Aiming {DIR_ARROW[d]} {DIR_LABEL[d]}</option>)}
                                            <option value="hide">Leave it out</option>
                                        </select>
                                    </label>
                                );
                            })}
                        </>}
                    </div>
                </div>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------- sprite cutter
const DEFAULT_GRID = { frameWidth: 128, frameHeight: 128, offsetX: 0, offsetY: 0, gapX: 0, gapY: 0 };

function gridFrames(img: HTMLImageElement, g: typeof DEFAULT_GRID): Rect[] {
    const out: Rect[] = [];
    const fw = Math.max(1, g.frameWidth), fh = Math.max(1, g.frameHeight);
    for (let y = g.offsetY; y + fh <= img.naturalHeight + 0.5; y += fh + g.gapY)
        for (let x = g.offsetX; x + fw <= img.naturalWidth + 0.5; x += fw + g.gapX) out.push([x, y, fw, fh]);
    return out.slice(0, 1000);
}

/** Find frames by looking for transparent gaps between the drawings. */
function detectFrames(img: HTMLImageElement): Rect[] {
    const W = img.naturalWidth, H = img.naturalHeight;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, W, H).data;
    const solid = (x: number, y: number) => d[(y * W + x) * 4 + 3] > 20;
    const bands = (has: boolean[], minGap = 3, minSize = 4) => {
        const out: [number, number][] = [];
        let start = -1, gap = 0;
        has.forEach((h, i) => {
            if (h) { if (start < 0) start = i; gap = 0; }
            else if (start >= 0 && ++gap >= minGap) { out.push([start, i - gap]); start = -1; gap = 0; }
        });
        if (start >= 0) out.push([start, has.length - 1 - gap]);
        return out.filter(([a, b]) => b - a + 1 >= minSize);
    };
    const rowHas = Array.from({ length: H }, (_, y) => { for (let x = 0; x < W; x++) if (solid(x, y)) return true; return false; });
    const frames: Rect[] = [];
    const rowBands = bands(rowHas);
    const boxes: [number, number, number, number][] = []; // x0, x1, y0, y1 of each drawing
    const perRow = rowBands.map(([y0, y1]) => {
        const colHas = Array.from({ length: W }, (_, x) => { for (let y = y0; y <= y1; y++) if (solid(x, y)) return true; return false; });
        const cols = bands(colHas);
        cols.forEach(([x0, x1]) => boxes.push([x0, x1, y0, y1]));
        return cols;
    });
    // Drawings laid out on an even grid (like most exported sheets): cut exact, equal cells so every
    // frame has the same centre. Centring each frame on its drawing makes turning parts drift.
    const nCols = Math.max(0, ...perRow.map(c => c.length)), nRows = rowBands.length;
    if (nCols * nRows > 1) {
        const cw = W / nCols, ch = H / nRows;
        const used = new Set<string>();
        const even = boxes.every(([x0, x1, y0, y1]) => {
            const c = Math.floor(x0 / cw), r = Math.floor(y0 / ch), key = `${c},${r}`;
            if (c !== Math.floor(x1 / cw) || r !== Math.floor(y1 / ch) || used.has(key)) return false;
            used.add(key); return true;
        });
        if (even) {
            for (let r = 0; r < nRows; r++)
                for (let c = 0; c < nCols; c++) frames.push([Math.round(c * cw), Math.round(r * ch), Math.floor(cw), Math.floor(ch)]);
            return frames;
        }
    }
    for (let ri = 0; ri < rowBands.length; ri++) {
        const [y0, y1] = rowBands[ri];
        const cols = perRow[ri];
        // same size for every frame in a row, centred on each drawing, so animations don't wobble
        const w = Math.max(...cols.map(([a, b]) => b - a + 1)) + 4;
        const h = y1 - y0 + 1 + 4;
        for (const [x0, x1] of cols) {
            const cx = (x0 + x1 + 1) / 2;
            const x = Math.round(Math.max(0, Math.min(W - w, cx - w / 2)));
            frames.push([x, Math.max(0, y0 - 2), Math.min(w, W), Math.min(h, H - Math.max(0, y0 - 2))]);
        }
    }
    return frames;
}

function SpriteCutter({ title, sprite, onDone, onClose, animNames = ANIM_NAMES, building = false, part = false, dirKinds, startDir = 'upRight', pivot, onPivot }: {
    title: string; sprite?: SpriteSheet; onDone: (s: SpriteSheet) => void; onClose: () => void; animNames?: readonly SheetAnimName[]; building?: boolean;
    /** A unit part: whole picture allowed, sized in the part editor instead. */
    part?: boolean;
    /** Show the direction compass with these animation kinds per direction. */
    dirKinds?: ('aim' | 'fire')[];
    startDir?: DirName;
    /** A part's turning point, so Line up can keep it in place. */
    pivot?: [number, number];
    onPivot?: (p: [number, number]) => void;
}) {
    const [dirSel, setDirSel] = useState<DirName>(startDir);
    const [sp, setSp] = useState<SpriteSheet>(() => structuredClone(sprite ?? { image: '', frames: [], anims: {} }));
    const img = useImage(sp.image);
    const [mode, setMode] = useState<'grid' | 'manual' | 'align'>(sp.grid ? 'grid' : sp.frames.length ? 'manual' : 'grid');
    const canAlign = !building || part;
    const [zoom, setZoom] = useState(1);
    const [sel, setSel] = useState(-1);
    const [picking, setPicking] = useState<SheetAnimName | null>(null);
    const [anim, setAnim] = useState<SheetAnimName>(part && dirKinds ? `${dirKinds[0]}:${startDir}` : 'idle');
    const [drawing, setDrawing] = useState<Rect | null>(null);
    const [note, setNote] = useState('');
    const canvas = useRef<HTMLCanvasElement>(null);
    const grid = sp.grid ?? DEFAULT_GRID;

    // first open: fit the sheet on screen and guess the frames
    useEffect(() => {
        if (!img) return;
        setZoom(Math.max(0.25, Math.min(3, 760 / img.naturalWidth, 560 / img.naturalHeight)));
        if (!sp.frames.length && building) { setMode('manual'); setNote(`Using the whole picture. Only cut frames if the ${part ? 'part' : 'building'} is animated${part ? ' or has angle frames' : ''}.`); return; }
        if (!sp.frames.length) {
            const found = detectFrames(img);
            if (found.length > 1) { setSp(s => ({ ...s, frames: found, grid: undefined, offsets: undefined })); setMode('manual'); setNote(`Found ${found.length} frames automatically. Check them, then set up the animations.`); }
            else { setSp(s => ({ ...s, grid: DEFAULT_GRID, frames: gridFrames(img, DEFAULT_GRID) })); setMode('grid'); }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [img]);

    const setGrid = (patch: Partial<typeof DEFAULT_GRID>) => {
        if (!img) return;
        const g = { ...grid, ...patch };
        setSp(s => ({ ...s, grid: g, frames: gridFrames(img, g), offsets: undefined }));
    };
    const setAnimDef = (a: SheetAnimName, patch: Partial<{ frames: number[]; frameRate: number; loop: boolean }>) => setSp(s => {
        const cur = s.anims[a] ?? { frames: [], frameRate: a === 'attack' ? 14 : a === 'idle' ? 6 : 10, loop: a === 'idle' || a === 'move' };
        const next = { ...cur, ...patch };
        const anims = { ...s.anims, [a]: next };
        if (!next.frames.length) delete anims[a];
        return { ...s, anims };
    });

    // draw the sheet and the frame boxes
    useEffect(() => {
        const c = canvas.current; if (!c || !img) return;
        c.width = Math.round(img.naturalWidth * zoom); c.height = Math.round(img.naturalHeight * zoom);
        const ctx = c.getContext('2d')!;
        ctx.imageSmoothingEnabled = zoom < 1;
        ctx.clearRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        const inAnim = sp.anims[picking ?? anim]?.frames ?? [];
        ctx.font = '11px sans-serif';
        sp.frames.forEach(([x, y, w, h], i) => {
            const order = inAnim.indexOf(i);
            ctx.lineWidth = i === sel ? 2.5 : 1;
            ctx.strokeStyle = i === sel ? '#ffd84a' : order >= 0 ? '#5ee06a' : 'rgba(120,190,255,0.85)';
            if (order >= 0) { ctx.fillStyle = 'rgba(94,224,106,0.12)'; ctx.fillRect(x * zoom, y * zoom, w * zoom, h * zoom); }
            ctx.strokeRect(x * zoom + 0.5, y * zoom + 0.5, w * zoom - 1, h * zoom - 1);
            ctx.fillStyle = 'rgba(0,0,0,0.7)'; ctx.fillRect(x * zoom + 1, y * zoom + 1, order >= 0 ? 34 : 18, 14);
            ctx.fillStyle = '#fff'; ctx.fillText(order >= 0 ? `${i} ▸${order + 1}` : String(i), x * zoom + 3, y * zoom + 12);
        });
        if (drawing) {
            ctx.strokeStyle = '#ffd84a'; ctx.setLineDash([4, 3]);
            ctx.strokeRect(drawing[0] * zoom, drawing[1] * zoom, drawing[2] * zoom, drawing[3] * zoom);
            ctx.setLineDash([]);
        }
    }, [img, sp, zoom, sel, picking, anim, drawing]);

    const toImg = (e: React.MouseEvent) => {
        const r = canvas.current!.getBoundingClientRect();
        return [Math.round((e.clientX - r.left) / zoom), Math.round((e.clientY - r.top) / zoom)] as const;
    };
    const frameAt = (x: number, y: number) => {
        for (let i = sp.frames.length - 1; i >= 0; i--) {
            const [fx, fy, fw, fh] = sp.frames[i];
            if (x >= fx && x < fx + fw && y >= fy && y < fy + fh) return i;
        }
        return -1;
    };
    const down = (e: React.MouseEvent) => {
        const [x, y] = toImg(e);
        const hit = frameAt(x, y);
        if (picking && hit >= 0) { setAnimDef(picking, { frames: [...(sp.anims[picking]?.frames ?? []), hit] }); return; }
        if (hit >= 0) { setSel(hit); return; }
        if (mode === 'manual') { setSel(-1); setDrawing([x, y, 0, 0]); }
    };
    const move = (e: React.MouseEvent) => {
        if (!drawing) return;
        const [x, y] = toImg(e);
        setDrawing([drawing[0], drawing[1], x - drawing[0], y - drawing[1]]);
    };
    const up = () => {
        if (!drawing) return;
        let [x, y, w, h] = drawing;
        if (w < 0) { x += w; w = -w; }
        if (h < 0) { y += h; h = -h; }
        setDrawing(null);
        if (w >= 4 && h >= 4) { setSp(s => ({ ...s, grid: undefined, frames: [...s.frames, [x, y, w, h]] })); setSel(sp.frames.length); }
    };
    const deleteFrame = (i: number) => setSp(s => {
        // keep animations pointing at the same pictures
        const anims: UnitSprite['anims'] = {};
        for (const [a, def] of Object.entries(s.anims)) {
            if (!def) continue;
            anims[a as SheetAnimName] = { ...def, frames: def.frames.filter(f => f !== i).map(f => (f > i ? f - 1 : f)) };
        }
        return { ...s, grid: undefined, frames: s.frames.filter((_, k) => k !== i), anims, offsets: s.offsets?.filter((_, k) => k !== i) };
    });
    const editSel = (k: number, v: number) => setSp(s => ({
        ...s, grid: undefined, frames: s.frames.map((f, i) => (i === sel ? (f.map((n, j) => (j === k ? v : n)) as Rect) : f)),
    }));

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0 && mode === 'manual' && !(e.target instanceof HTMLInputElement)) { deleteFrame(sel); setSel(-1); }
            if (e.key === 'Escape') setPicking(null);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    const autodetect = () => {
        if (!img) return;
        const found = detectFrames(img);
        if (found.length <= 1) { setNote('Could not find gaps between drawings (the sheet needs a transparent background). Use Grid instead.'); return; }
        // keep animations on the same pictures: old frame -> the new frame holding its centre
        const map = sp.frames.map(([x, y, w, h]) => found.findIndex(([X, Y, W, H]) => x + w / 2 >= X && x + w / 2 < X + W && y + h / 2 >= Y && y + h / 2 < Y + H));
        setSp(s => {
            const anims: SpriteSheet['anims'] = {};
            for (const [a, def] of Object.entries(s.anims)) {
                if (!def) continue;
                const frames = def.frames.map(f => map[f] ?? -1).filter(f => f >= 0);
                if (frames.length) anims[a as SheetAnimName] = { ...def, frames };
            }
            return { ...s, frames: found, grid: undefined, offsets: undefined, anims };
        });
        setMode('manual'); setSel(-1);
        setNote(`Found ${found.length} frames. Animations were moved to the matching new frames; check them.`);
    };

    const row = (a: SheetAnimName) => {
        const def = sp.anims[a];
        return (
            <div key={a} className={`anim-row ${anim === a ? 'active' : ''}`} onClick={() => setAnim(a)}>
                <div className="anim-title"><b>{animTitle(a)}</b> <span className="tiny muted">{animHelp(a, part)}</span></div>
                <div className="dev-row">
                    <input className="grow" placeholder="frames, e.g. 0-4" defaultValue={framesText(def?.frames ?? [])}
                        key={a + framesText(def?.frames ?? [])}
                        onBlur={e => setAnimDef(a, { frames: parseFrames(e.target.value).filter(f => f < sp.frames.length) })}
                        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                    <button className={`btn ${picking === a ? 'primary' : ''}`} onClick={e => { e.stopPropagation(); setAnim(a); setPicking(picking === a ? null : a); }}>
                        {picking === a ? 'Done' : 'Pick'}</button>
                    <button className="btn ghost" title="Clear" onClick={e => { e.stopPropagation(); setAnimDef(a, { frames: [] }); }}>✕</button>
                </div>
                <div className="dev-row tiny">
                    <label className="mini-num">speed (fps)<input type="number" min={1} max={60} value={def?.frameRate ?? (a === 'attack' ? 14 : a === 'idle' ? 6 : 10)}
                        onChange={e => setAnimDef(a, { frameRate: Number(e.target.value) })} /></label>
                    <label><input type="checkbox" checked={def?.loop ?? (a === 'idle' || a === 'move')}
                        onChange={e => setAnimDef(a, { loop: e.target.checked })} /> loop</label>
                </div>
            </div>
        );
    };

    return (
        <div className="modal-back cutter-back">
            <div className="cutter panel" onClick={e => e.stopPropagation()}>
                <div className="army-head">
                    <div className="h2" style={{ margin: 0 }}>Sprite sheet: {title}</div>
                    <div className="army-actions">
                        <button className="btn" onClick={onClose}>Cancel</button>
                        {building && sp.frames.length > 0 && <button className="btn" onClick={() => setSp(s => ({ ...s, frames: [], anims: {}, grid: undefined, offsets: undefined }))}>Use whole picture</button>}
                        <button className="btn primary" disabled={!sp.frames.length && !building} onClick={() => onDone(sp)}>Done</button>
                    </div>
                </div>
                <div className="cutter-body">
                    <div className="cutter-left">
                        <div className="dev-row">
                            <div className="tabs">
                                <button className={`tab ${mode === 'grid' ? 'active' : ''}`} onClick={() => { setMode('grid'); setGrid({}); }}>Grid</button>
                                <button className={`tab ${mode === 'manual' ? 'active' : ''}`} onClick={() => setMode('manual')}>Manual</button>
                                {canAlign && sp.frames.length > 0 && <button className={`tab ${mode === 'align' ? 'active' : ''}`} title="Make frames sit in the same place"
                                    onClick={() => { setMode('align'); setPicking(null); }}>Line up</button>}
                            </div>
                            {mode !== 'align' && <>
                                <button className="btn" onClick={autodetect} title="Find each drawing by the transparent space around it">Auto-detect</button>
                                <span className="grow" />
                                <button className="btn" onClick={() => setZoom(z => Math.max(0.1, z / 1.25))}>−</button>
                                <span className="tiny">{Math.round(zoom * 100)}%</span>
                                <button className="btn" onClick={() => setZoom(z => Math.min(8, z * 1.25))}>+</button>
                            </>}
                        </div>
                        {mode === 'grid' && img && (
                            <div className="dev-grid six">
                                <Num label="Frame width" value={grid.frameWidth} min={1} onChange={v => setGrid({ frameWidth: v })} />
                                <Num label="Frame height" value={grid.frameHeight} min={1} onChange={v => setGrid({ frameHeight: v })} />
                                <Num label="Columns" value={Math.max(1, Math.round((img.naturalWidth - grid.offsetX + grid.gapX) / (grid.frameWidth + grid.gapX)))} min={1}
                                    hint="Sets the frame width from the number of columns"
                                    onChange={v => v > 0 && setGrid({ frameWidth: Math.floor((img.naturalWidth - grid.offsetX - grid.gapX * (v - 1)) / v) })} />
                                <Num label="Rows" value={Math.max(1, Math.round((img.naturalHeight - grid.offsetY + grid.gapY) / (grid.frameHeight + grid.gapY)))} min={1}
                                    hint="Sets the frame height from the number of rows"
                                    onChange={v => v > 0 && setGrid({ frameHeight: Math.floor((img.naturalHeight - grid.offsetY - grid.gapY * (v - 1)) / v) })} />
                                <Num label="Start X" value={grid.offsetX} onChange={v => setGrid({ offsetX: v })} />
                                <Num label="Start Y" value={grid.offsetY} onChange={v => setGrid({ offsetY: v })} />
                                <Num label="Gap X" value={grid.gapX} onChange={v => setGrid({ gapX: v })} />
                                <Num label="Gap Y" value={grid.gapY} onChange={v => setGrid({ gapY: v })} />
                            </div>
                        )}
                        {mode === 'manual' && (
                            <div className="dev-row tiny">
                                <span className="muted">Drag on empty space to draw a frame · click a frame to select it · Delete key removes it</span>
                                {sel >= 0 && sp.frames[sel] && <>
                                    <b>Frame {sel}</b>
                                    {(['x', 'y', 'w', 'h'] as const).map((k, j) => (
                                        <label key={k} className="mini-num">{k}<input type="number" value={sp.frames[sel][j]} onChange={e => editSel(j, Number(e.target.value))} /></label>
                                    ))}
                                    <button className="btn danger" onClick={() => { deleteFrame(sel); setSel(-1); }}>Delete frame</button>
                                </>}
                                <button className="btn ghost" onClick={() => { if (confirm('Remove all frames?')) setSp(s => ({ ...s, frames: [], anims: {}, grid: undefined, offsets: undefined })); }}>Clear all</button>
                            </div>
                        )}
                        {note && mode !== 'align' && <div className="tiny warn-note">{note}</div>}
                        {mode === 'align' && img ? (
                            <FrameAligner sp={sp} img={img} list={sp.anims[anim]?.frames ?? []} animLabel={animTitle(anim)} pivot={pivot} onPivot={onPivot}
                                setOffsets={fn => setSp(s => ({ ...s, offsets: fn(s.offsets ?? []) }))} />
                        ) : <div className="cutter-canvas">
                            {img ? <canvas ref={canvas} onMouseDown={down} onMouseMove={move} onMouseUp={up} onMouseLeave={up}
                                style={{ cursor: picking ? 'copy' : mode === 'manual' ? 'crosshair' : 'pointer' }} />
                                : <div className="muted pad">Loading image…</div>}
                        </div>}
                        <div className="tiny muted">{img ? `${img.naturalWidth}×${img.naturalHeight}px` : ''} · {sp.frames.length} frames</div>
                    </div>

                    <div className="cutter-right">
                        <div className="h3">Animations</div>
                        <div className="tiny muted" style={{ marginBottom: 6 }}>
                            Type frame numbers (e.g. <code>0-4</code> or <code>5, 6, 9</code>) or press <b>Pick</b> and click frames on the sheet in order.
                        </div>
                        {animNames.map(row)}
                        {dirKinds && <>
                            <div className="h3">By direction</div>
                            <div className="tiny muted" style={{ marginBottom: 6 }}>
                                Pick a direction, then give it frames. Directions left empty use the nearest one that has frames.
                            </div>
                            <Compass sel={dirSel} onSel={d => { setDirSel(d); setAnim(`${dirKinds[0]}:${d}`); }}
                                has={d => dirKinds.some(k => !!sp.anims[`${k}:${d}`]?.frames?.length)}
                                cell={d => { const f = sp.anims[`${dirKinds[0]}:${d}`]?.frames; return f?.length ? <FrameThumb sprite={sp} frame={f[f.length - 1]} size={30} /> : null; }} />
                            {dirKinds.map(k => row(`${k}:${dirSel}` as SheetAnimName))}
                        </>}
                        <div className="h3">Preview: {animTitle(anim)}</div>
                        {sp.anims[anim]?.frames?.length || sp.anims.idle?.frames?.length
                            ? <AnimPreview sprite={sp} anim={anim} size={170} />
                            : building && !sp.frames.length ? <img className="anim-preview" src={sp.image} alt="" style={{ width: 170, height: 170, objectFit: 'contain' }} />
                            : <div className="tiny muted">Give this animation some frames to see it play.</div>}
                        {!part && <label className="dev-field">
                            <span>Size {building ? 'on the base' : 'in battle'} <b>{(sp.scale ?? 1).toFixed(2)}×</b></span>
                            <input type="range" min={0.4} max={2.5} step={0.05} value={sp.scale ?? 1} onChange={e => setSp(s => ({ ...s, scale: Number(e.target.value) }))} />
                        </label>}
                        {building && !part && <label className="dev-field">
                            <span>Raise / lower <b>{(sp.offsetY ?? 0).toFixed(2)}</b> tiles</span>
                            <input type="range" min={-0.5} max={0.5} step={0.01} value={sp.offsetY ?? 0} onChange={e => setSp(s => ({ ...s, offsetY: Number(e.target.value) }))} />
                        </label>}
                    </div>
                </div>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------- buildings
type RawBuildings = Record<string, Partial<BuildingDef>>;
const PRODUCE_OPTIONS: { v: string; label: string }[] = [
    { v: '', label: 'Nothing' }, { v: 'field', label: 'Crystal it stands on' },
    ...RES_KEYS.map(r => ({ v: r, label: RES_INFO[r].name })),
];

function BuildingsTab({ onChange }: { onChange: () => void }) {
    const data = rawBuildings() as RawBuildings;
    const ids = Object.keys(data).filter(k => !k.startsWith('_'));
    const [filter, setFilter] = useState<string>('all');
    const [sel, setSel] = useState<string>(ids[0] ?? '');
    const [cutting, setCutting] = useState<ArtSetId | null>(null);

    const commit = (next: RawBuildings, artChanged = false) => {
        setBuildings(next);
        if (artChanged) refreshArt();
        store.notify(true);
        onChange();
    };
    const add = () => {
        const id = slug('New Building', data);
        commit({ ...data, [id]: { ...structuredClone(DEFAULT_BUILDING), factions: filter === 'all' ? [] : [filter] } });
        setSel(id);
    };
    const shown = ids.filter(id => {
        const f = data[id].factions ?? [];
        return filter === 'all' || !f.length || f.includes(filter);
    });
    const b = data[sel];

    return (
        <div className="dev-body">
            <div className="dev-list panel">
                <div className="h3">Player buildings</div>
                <div className="tabs" style={{ marginBottom: 6 }}>
                    {[{ id: 'all', name: 'All' }, ...PLAYER_FACTIONS].map(f => (
                        <button key={f.id} className={`tab ${filter === f.id ? 'active' : ''}`} onClick={() => setFilter(f.id)}>{f.name}</button>
                    ))}
                </div>
                {shown.map(id => {
                    const def = BUILDINGS[id];
                    const icon = def?.art[filter as ArtSetId]?.icon ?? def?.art.default?.icon ?? def?.art.paragon?.icon;
                    const f = data[id].factions ?? [];
                    return (
                        <div key={id} className={`dev-item ${id === sel ? 'active' : ''}`} onClick={() => setSel(id)}>
                            {icon ? <img src={icon} alt="" /> : <span className="dev-swatch" style={{ background: def?.color }} />}
                            <span>{def?.name ?? id}<br /><span className="tiny muted">
                                {def?.core ? 'Core · ' : ''}{f.length ? f.map(x => ART_SET_NAME[x as ArtSetId] ?? x).join(', ') + ' only' : 'All factions'}
                            </span></span>
                        </div>
                    );
                })}
                <button className="btn wide" onClick={add}>+ Add building</button>
                <div className="tiny muted" style={{ marginTop: 10 }}>The order here is the order on the Construct bar.</div>
            </div>
            {b ? <BuildingEditor key={sel} id={sel} data={data} commit={commit} setSel={setSel} openCutter={setCutting} onUnitsChanged={onChange} />
                : <div className="dev-main panel muted">Add a building to get started.</div>}
            {cutting && b && (
                <SpriteCutter title={`${BUILDINGS[sel]?.name ?? sel} (${ART_SET_NAME[cutting]})`} building animNames={['idle']}
                    sprite={b.art?.[cutting]?.sprite} onClose={() => setCutting(null)}
                    onDone={sp => {
                        const art = { ...b.art, [cutting]: { ...b.art?.[cutting], sprite: sp } };
                        commit({ ...data, [sel]: { ...b, art } }, true);
                        setCutting(null);
                    }} />
            )}
        </div>
    );
}

function BuildingEditor({ id, data, commit, setSel, openCutter, onUnitsChanged }: {
    id: string; data: RawBuildings; commit: (n: RawBuildings, artChanged?: boolean) => void; setSel: (id: string) => void;
    openCutter: (set: ArtSetId) => void; onUnitsChanged: () => void;
}) {
    const raw = data[id];
    const def = BUILDINGS[id] ?? { ...DEFAULT_BUILDING, colorHex: 0 };
    const [artSet, setArtSet] = useState<ArtSetId>('default');
    const [busy, setBusy] = useState('');
    const set = (patch: Partial<BuildingDef>, artChanged = false) => commit({ ...data, [id]: { ...raw, ...patch } }, artChanged);
    const others = Object.keys(data).filter(k => k !== id && !k.startsWith('_'));

    const remove = () => {
        const placed = store.state?.grid.flat().filter(t => t.b?.kind === id).length ?? 0;
        if (def.core) { alert('The core building (Construction Hub) cannot be deleted. Untick "Core" on it first if you made a new one.'); return; }
        if (!confirm(`Delete ${def.name}?${placed ? `\nYour base has ${placed} of them; they stay as unknown buildings you can demolish.` : ''}`)) return;
        const next = { ...data };
        delete next[id];
        // drop requirements that pointed at it
        for (const k of Object.keys(next)) {
            const r = next[k].requires;
            if (r?.some(q => q.building === id)) next[k] = { ...next[k], requires: r.filter(q => q.building !== id) };
        }
        commit(next, true);
        setSel(Object.keys(next)[0] ?? '');
    };
    const duplicate = () => {
        const nid = slug(def.name + ' copy', data);
        commit({ ...data, [nid]: { ...structuredClone(raw), name: def.name + ' (copy)', core: false } });
        setSel(nid);
    };
    const move = (dir: -1 | 1) => {
        const keys = Object.keys(data);
        const i = keys.indexOf(id), j = i + dir;
        if (j < 0 || j >= keys.length) return;
        [keys[i], keys[j]] = [keys[j], keys[i]];
        commit(Object.fromEntries(keys.map(k => [k, data[k]])));
    };

    // art for the chosen faction
    const art: BuildingArt = raw.art?.[artSet] ?? {};
    const setArt = (patch: Partial<BuildingArt>, artChanged = true) => {
        const nextArt = { ...raw.art, [artSet]: { ...art, ...patch } };
        if (!nextArt[artSet]!.icon && !nextArt[artSet]!.sprite) delete nextArt[artSet];
        set({ art: nextArt }, artChanged);
    };
    const upload = async (what: 'icon' | 'sheet') => {
        const f = await pickFile('image/*'); if (!f) return;
        setBusy('Uploading…');
        try {
            const path = await uploadImage(f, `buildings/${id}-${artSet}-${what}.${f.name.split('.').pop() ?? 'png'}`);
            if (what === 'icon') setArt({ icon: path }, false);
            else { setArt({ sprite: { image: path, frames: [], anims: {}, scale: 1.15, offsetY: -0.06 } }); openCutter(artSet); }
        } catch (e) { alert(String(e)); }
        setBusy('');
    };

    // units this building trains (player units only)
    const units = rawUnits() as RawUnits;
    const playerIds = Object.keys(units).filter(u => (units[u].side ?? 'player') === 'player');
    const setTrains = (unit: string, on: boolean) => {
        const other = trainingBuildings().find(k => k !== id) ?? '';
        setUnits({ ...units, [unit]: { ...units[unit], building: on ? id : other } });
        unitsDirty = true;
        store.notify();
        onUnitsChanged();
    };

    const sp = art.sprite;
    return (
        <div className="dev-main panel">
            <div className="dev-row">
                <label className="dev-field grow"><span>Name</span><input value={def.name} onChange={e => set({ name: e.target.value })} /></label>
                <label className="dev-field"><span>Colour (no art)</span><input type="color" value={def.color} onChange={e => set({ color: e.target.value })} /></label>
                <button className="btn" title="Earlier on the Construct bar" onClick={() => move(-1)}>▲</button>
                <button className="btn" title="Later on the Construct bar" onClick={() => move(1)}>▼</button>
                <button className="btn" onClick={duplicate}>Duplicate</button>
                <button className="btn danger" onClick={remove}>Delete</button>
            </div>
            <div className="tiny muted">Id: <code>{id}</code> {busy && <b> · {busy}</b>}</div>
            <label className="dev-field"><span>Description</span>
                <textarea rows={2} value={def.desc} onChange={e => set({ desc: e.target.value })} /></label>

            <div className="dev-cols">
                <div>
                    <div className="h3">Who can build it</div>
                    <div className="dev-row">
                        {PLAYER_FACTIONS.map(f => {
                            const list = def.factions;
                            const on = !list.length || list.includes(f.id);
                            return (
                                <label key={f.id} className="check"><input type="checkbox" checked={on} onChange={e => {
                                    const cur = list.length ? list : PLAYER_FACTIONS.map(x => x.id);
                                    const next = e.target.checked ? [...new Set([...cur, f.id])] : cur.filter(x => x !== f.id);
                                    set({ factions: next.length === PLAYER_FACTIONS.length ? [] : next });
                                }} /> {f.name}</label>
                            );
                        })}
                    </div>

                    <div className="h3">Cost &amp; upgrades</div>
                    <div className="dev-grid">
                        {RES_KEYS.map(r => (
                            <Num key={r} label={`Cost: ${RES_INFO[r].name}`} value={def.cost[r] ?? 0}
                                onChange={v => { const cost = { ...def.cost, [r]: v }; if (!v) delete cost[r]; set({ cost }); }} />
                        ))}
                        <Num label="Cost × per level" value={def.costGrowth} step={0.05} hint="Each level costs this many times the one before"
                            onChange={v => set({ costGrowth: v })} />
                        <Num label="Max level" value={def.maxLevel} min={1} onChange={v => {
                            const maxLevel = Math.max(1, v);
                            // rules that ran to the old max level keep running to the new one
                            const stretch = <R extends { to: number }>(rs?: R[]) => rs?.map(r => (r.to === def.maxLevel ? { ...r, to: maxLevel } : r));
                            set({ maxLevel, statRules: stretch(def.statRules) ?? def.statRules, upgradeRules: stretch(def.upgradeRules) ?? def.upgradeRules });
                        }} />
                    </div>
                    {!def.core && <label className="check"><input type="checkbox" checked={def.hubCap} onChange={e => set({ hubCap: e.target.checked })} />
                        {' '}Can't be more than 2 levels above the Construction Hub</label>}
                    <UpgradeEditor cost={def.cost} growth={def.costGrowth} rules={def.upgradeRules} max={def.maxLevel} first={1}
                        setRules={r => set({ upgradeRules: r })} />

                    <div className="h3">Requirements</div>
                    <div className="tiny muted">Locked until these are built (at least this level).</div>
                    {def.requires.map((rq, i) => (
                        <div key={i} className="dev-row">
                            <select value={rq.building} onChange={e => set({ requires: def.requires.map((q, j) => (j === i ? { ...q, building: e.target.value } : q)) })}>
                                {others.map(k => <option key={k} value={k}>{BUILDINGS[k]?.name ?? k}</option>)}
                            </select>
                            <label className="mini-num">level<input type="number" min={1} value={rq.level}
                                onChange={e => set({ requires: def.requires.map((q, j) => (j === i ? { ...q, level: Number(e.target.value) } : q)) })} /></label>
                            <button className="btn ghost" onClick={() => set({ requires: def.requires.filter((_, j) => j !== i) })}>✕</button>
                        </div>
                    ))}
                    <button className="btn" disabled={!others.length} onClick={() => set({ requires: [...def.requires, { building: others[0], level: 1 }] })}>+ Add requirement</button>

                    <div className="h3">Type</div>
                    <label className="check"><input type="checkbox" checked={def.onField} onChange={e => set({ onField: e.target.checked })} /> Built on a crystal field (shows harvester drones)</label>
                    <label className="check"><input type="checkbox" checked={def.core} onChange={e => set({ core: e.target.checked })} /> Core building (one per base, placed at the start, sets build slots)</label>

                    <BuildingStatsEditor def={def} set={set} />
                </div>

                <div>
                    <div className="h3">Production</div>
                    <div className="dev-grid">
                        <label className="dev-field"><span>Makes</span>
                            <select value={def.produces?.res ?? ''} onChange={e => set({ produces: e.target.value ? { res: e.target.value as Res | 'field', perMinute: def.produces?.perMinute ?? 20 } : undefined })}>
                                {PRODUCE_OPTIONS.map(o => <option key={o.v} value={o.v}>{o.label}</option>)}
                            </select></label>
                        {def.produces && <Num label="Per minute (level 1)" value={def.produces.perMinute} step={0.5} onChange={v => set({ produces: { ...def.produces!, perMinute: v } })} />}
                    </div>
                    {def.produces && <div className="dev-grid">
                        <label className="dev-field"><span>Bonus from neighbouring</span>
                            <select value={def.bonus?.from ?? ''} onChange={e => set({ bonus: e.target.value ? { from: e.target.value, pct: def.bonus?.pct ?? 25 } : undefined })}>
                                <option value="">No bonus</option>
                                {Object.keys(data).filter(k => !k.startsWith('_')).map(k => <option key={k} value={k}>{BUILDINGS[k]?.name ?? k}</option>)}
                            </select></label>
                        {def.bonus && <Num label="+% per neighbour" value={def.bonus.pct} onChange={v => set({ bonus: { ...def.bonus!, pct: v } })} />}
                    </div>}

                    <div className="h3">Storage added (level 1)</div>
                    <div className="tiny muted">Production, storage and supply at other levels: Stats per level.</div>
                    <div className="dev-grid">
                        <Num label="Crystal (Verdite & Azurite)" value={def.storage?.crystal ?? 0} onChange={v => set({ storage: { ...def.storage, crystal: v || undefined } })} />
                        <Num label="Power" value={def.storage?.power ?? 0} onChange={v => set({ storage: { ...def.storage, power: v || undefined } })} />
                    </div>

                    <div className="h3">Army</div>
                    <div className="dev-grid">
                        <Num label="Supply (level 1)" value={def.supply?.base ?? 0} onChange={v => set({ supply: v || def.supply?.perLevel ? { base: v, perLevel: def.supply?.perLevel ?? 0 } : undefined })} />
                        <Num label="+ supply per level" value={def.supply?.perLevel ?? 0} onChange={v => set({ supply: v || def.supply?.base ? { base: def.supply?.base ?? 0, perLevel: v } : undefined })} />
                    </div>
                    <label className="check"><input type="checkbox" checked={def.trains} onChange={e => set({ trains: e.target.checked })} /> Trains units (its level makes them stronger)</label>
                    {def.trains && <div className="trains-list">
                        {playerIds.map(u => {
                            const us = unitStats(u);
                            return (
                                <label key={u} className="check">
                                    <input type="checkbox" checked={us.building === id} onChange={e => setTrains(u, e.target.checked)} />
                                    {' '}{us.name} <span className="tiny muted">({us.faction === 'ascendancy' ? 'Ascendancy' : 'Paragon'}{us.building !== id && BUILDINGS[us.building] ? ` · now at ${BUILDINGS[us.building].name}` : ''})</span>
                                </label>
                            );
                        })}
                    </div>}

                    <div className="h3">Pictures</div>
                    <div className="tabs" style={{ marginBottom: 6 }}>
                        {ART_SETS.map(a => (
                            <button key={a} className={`tab ${artSet === a ? 'active' : ''}`} onClick={() => setArtSet(a)}>
                                {ART_SET_NAME[a]}{raw.art?.[a] ? ' •' : ''}</button>
                        ))}
                    </div>
                    <div className="tiny muted" style={{ marginBottom: 6 }}>
                        {artSet === 'default' ? 'Used by any faction without its own pictures.' : `Only for ${ART_SET_NAME[artSet]} players; empty = use Default.`}
                    </div>
                    <div className="dev-row">
                        <div className="dev-stack" style={{ alignItems: 'center' }}>
                            {art.icon ? <img className="dev-portrait" src={art.icon} alt="" /> : <div className="dev-portrait empty">no icon</div>}
                            <span className="tiny muted">Construct bar icon</span>
                        </div>
                        <div className="dev-stack">
                            <button className="btn" onClick={() => upload('icon')}>Upload icon…</button>
                            {art.icon && <button className="btn ghost" onClick={() => setArt({ icon: undefined }, false)}>Remove icon</button>}
                        </div>
                    </div>
                    <div className="dev-row" style={{ marginTop: 8 }}>
                        <div className="dev-stack" style={{ alignItems: 'center' }}>
                            {sp?.image ? (sp.frames.length ? <AnimPreview sprite={sp} anim="idle" size={96} /> : <img className="dev-portrait" src={sp.image} alt="" />)
                                : <div className="dev-portrait empty">no sprite</div>}
                            <span className="tiny muted">On the base map</span>
                        </div>
                        <div className="dev-stack">
                            <button className="btn" onClick={() => upload('sheet')}>Upload picture / sheet…</button>
                            <button className="btn primary" disabled={!sp?.image} onClick={() => openCutter(artSet)}>Size &amp; animation…</button>
                            {sp && <button className="btn ghost" onClick={() => setArt({ sprite: undefined })}>Remove sprite</button>}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------- building health / production / storage / supply by level
const BUILDING_RULE_HELP: [string, string][] = [
    ['1500', 'exactly 1500'],
    ['+200 / +10%', 'add 200, or 10% more'],
    ['prev + 250', 'the level before, plus 250'],
    ['start * (1 + 0.5 * (L - 1))', '+50% of level 1 for each level'],
    ['start * 1.4 ^ (L - 1)', '×1.4 per level'],
    ['if(L >= 10, base * 2, base)', 'doubles from level 10'],
];
function BuildingStatsEditor({ def, set }: { def: BuildingDef; set: (p: Partial<BuildingDef>) => void }) {
    const rules = def.statRules ?? [];
    const max = Math.max(1, def.maxLevel);
    const table = buildingStatTable(def, max);
    const [help, setHelp] = useState(false);
    const setRules = (r: BuildingStatRule[]) => set({ statRules: r }); // [] = no rules (undefined would bring back the old ×1.3)
    const upd = (i: number, patch: Partial<BuildingStatRule>) => setRules(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    const moveRule = (i: number, d: -1 | 1) => {
        const j = i + d; if (j < 0 || j >= rules.length) return;
        const next = [...rules]; [next[i], next[j]] = [next[j], next[i]]; setRules(next);
    };
    // rules can set any stat; production needs something to make
    const editable = BUILDING_STATS.filter(k => k !== 'production' || def.produces);
    // the table only shows what this building has at some level
    const cols = editable.filter(k => k === 'health' || table.some(r => r.stats[k] > 0));
    const label = (k: BuildingStat) => k === 'production' && def.produces
        ? `${def.produces.res === 'field' ? 'Crystal' : RES_INFO[def.produces.res].name} /min` : BUILDING_STAT_LABEL[k];
    const customLevel = (L: number) => {
        const have = rules.findIndex(r => r.from === L && r.to === L);
        if (have >= 0) { document.getElementById(`brule-${have}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
        setRules([...rules, { from: L, to: L, stats: {} }]);
    };
    return (
        <div className="upgrades">
            <div className="h3">Stats per level</div>
            <div className="dev-grid">
                <Num label="Health (level 1)" value={def.health} onChange={v => set({ health: v })} />
            </div>
            <div className="tiny muted">Level 1 comes from Health above and the Production, Storage and Army sections. Without a rule a stat stays
                at its level-1 value (supply adds its "+ per level"). Make it grow with a formula, e.g. <code>start * 1.3 ^ (L - 1)</code> for +30% a
                level, for one level or a range of levels; a lower rule wins. Highlighted = set by a rule.</div>
            <table className="cost-grid tiny">
                <thead><tr><th>Lv</th>{cols.map(k => <th key={k}>{label(k)}</th>)}<th /></tr></thead>
                <tbody>
                    {table.map((row, i) => (
                        <tr key={i}>
                            <td><b>{i + 1}</b></td>
                            {cols.map(k => (
                                <td key={k} className={row.rule[k] !== undefined ? 'by-rule' : ''}
                                    title={row.rule[k] !== undefined ? `Set by rule ${row.rule[k]! + 1}` : ''}>{row.stats[k]}</td>
                            ))}
                            <td><button className="btn mini" title={`Change stats at level ${i + 1}`} onClick={() => customLevel(i + 1)}>✎</button></td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {rules.map((r, i) => (
                <div key={i} id={`brule-${i}`} className="rule-card">
                    <div className="dev-row">
                        <b>{i + 1}. {r.from === r.to ? `Level ${r.from}` : 'Levels'}</b>
                        <label className="mini-num">from<input type="number" min={1} max={max} value={r.from}
                            onChange={e => { const v = Math.max(1, Number(e.target.value)); upd(i, { from: v, to: Math.max(v, r.to) }); }} /></label>
                        <label className="mini-num">to<input type="number" min={1} max={max} value={r.to}
                            onChange={e => upd(i, { to: Math.max(r.from, Number(e.target.value)) })} /></label>
                        <span className="rule-btns">
                            <button className="btn mini" title="Earlier (a later rule wins)" onClick={() => moveRule(i, -1)}>▲</button>
                            <button className="btn mini" title="Later (a later rule wins)" onClick={() => moveRule(i, 1)}>▼</button>
                            <button className="btn mini ghost" title="Delete this rule" onClick={() => setRules(rules.filter((_, j) => j !== i))}>✕</button>
                        </span>
                    </div>
                    <div className="rule-costs">
                        {editable.map(k => {
                            const text = r.stats[k] ?? '';
                            const err = formulaError(text, STAT_RULE_VARS);
                            return (
                                <label key={k} className="dev-field">
                                    <span>{label(k)}</span>
                                    <input className={err ? 'bad-input' : ''} placeholder="unchanged" value={text} title={err ?? ''}
                                        onChange={e => {
                                            const st = { ...r.stats, [k]: e.target.value };
                                            if (!e.target.value) delete st[k];
                                            upd(i, { stats: st });
                                        }} />
                                    {err && <span className="bad tiny">{err}</span>}
                                </label>
                            );
                        })}
                    </div>
                    {r.from > max && <div className="warn tiny">Starts above the max level ({max}), so it does nothing.</div>}
                </div>
            ))}
            <div className="dev-row">
                <button className="btn" onClick={() => setRules([...rules, { from: Math.min(2, max), to: max, stats: {} }])}>+ Stat formula for a level range</button>
                <button className="btn" onClick={() => customLevel(Math.min(max, (rules[rules.length - 1]?.to ?? 1) + 1))}>+ Stats for one level</button>
                <button className="btn ghost" onClick={() => setHelp(!help)}>{help ? 'Hide' : 'Formula'} help</button>
            </div>
            {help && <div className="formula-help tiny">
                <div>Type a number or a formula for each stat. Empty = leave it as it is.</div>
                <div>Names: <b>L</b> level · <b>base</b> the stat before this rule · <b>prev</b> the level before · <b>start</b> its level-1 value · <b>n</b> levels since “from” · <b>from</b>, <b>to</b>.</div>
                <table><tbody>{BUILDING_RULE_HELP.map(([f, d]) => <tr key={f}><td><code>{f}</code></td><td className="muted">{d}</td></tr>)}</tbody></table>
            </div>}
        </div>
    );
}


// ---------------------------------------------------------------- upgrade costs: custom levels + formulas for level ranges
const RULE_HELP: [string, string][] = [
    ['500', 'exactly 500'],
    ['+100 / -100', 'add or take away 100'],
    ['+10% / -25%', 'percent more or less'],
    ['*1.5', '1.5 times as much'],
    ['L * 300', 'L is the level'],
    ['prev + 150', 'the level before, plus 150'],
    ['base * 1.1 ^ n', 'grows 10% per level in the range (n = 0, 1, 2…)'],
    ['round(L ^ 2 * 40, 50)', 'rounded to 50'],
    ['if(L >= 10, base * 2, base)', 'doubles from level 10'],
    ['0', 'remove this resource'],
];

/**
 * Cost table + custom levels + formulas for level ranges. Buildings: `first` = 1 (level 1 = building it).
 * Units: `first` = 2 (they start at level 1; the table lists what each upgrade costs). `extra`: more columns per level.
 */
function UpgradeEditor({ cost, growth, rules: rulesIn, max: maxIn, first, setRules: setRulesOut, extra = [] }: {
    cost: Cost; growth: number; rules?: UpgradeRule[]; max: number; first: number;
    setRules: (r: UpgradeRule[] | undefined) => void;
    extra?: { title: string; value: (L: number) => React.ReactNode }[];
}) {
    const rules = rulesIn ?? [];
    const max = Math.max(first, maxIn);
    const table = costTable({ cost, costGrowth: growth, upgradeRules: rulesIn }, max, first);
    const [showAll, setShowAll] = useState(false);
    const [help, setHelp] = useState(false);
    const setRules = (r: UpgradeRule[]) => setRulesOut(r.length ? r : undefined);
    const upd = (i: number, patch: Partial<UpgradeRule>) => setRules(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    const moveRule = (i: number, d: -1 | 1) => {
        const j = i + d; if (j < 0 || j >= rules.length) return;
        const next = [...rules]; [next[i], next[j]] = [next[j], next[i]]; setRules(next);
    };
    const customLevel = (L: number) => {
        const have = rules.findIndex(r => r.from === L && r.to === L);
        if (have >= 0) { document.getElementById(`rule-${have}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
        const c = table[L - first]?.cost ?? {};
        setRules([...rules, { from: L, to: L, costs: Object.fromEntries(RES_KEYS.filter(r => c[r]).map(r => [r, String(c[r])])) }]);
    };
    const shown = showAll || max <= 15 ? table : table.slice(0, 15);
    return (
        <div className="upgrades">
            <div className="tiny muted">Start from cost × growth above, then fine-tune with custom levels and formulas. Rules go top to bottom; a lower one wins.</div>
            <table className="cost-grid tiny">
                <thead><tr><th>Lv</th>{RES_KEYS.map(r => <th key={r} style={{ color: RES_INFO[r].color }}>{RES_INFO[r].name}</th>)}
                    {extra.map(x => <th key={x.title}>{x.title}</th>)}<th /></tr></thead>
                <tbody>
                    {shown.map((row, i) => {
                        const L = i + first;
                        return (
                            <tr key={i}>
                                <td><b>{L}</b>{L === 1 && <span className="muted"> build</span>}</td>
                                {RES_KEYS.map(r => (
                                    <td key={r} className={row.rule[r] !== undefined ? 'by-rule' : ''}
                                        title={row.rule[r] !== undefined ? `Set by rule ${row.rule[r]! + 1}` : 'From cost × growth'}>{row.cost[r] ?? '–'}</td>
                                ))}
                                {extra.map(x => <td key={x.title} className="muted">{x.value(L)}</td>)}
                                <td><button className="btn mini" title={`Set level ${L}'s cost by hand`} onClick={() => customLevel(L)}>✎</button></td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
            {table.length > 15 && <button className="btn ghost" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer levels' : `Show all ${max} levels`}</button>}

            {rules.map((r, i) => {
                const single = r.from === r.to;
                return (
                    <div key={i} id={`rule-${i}`} className="rule-card">
                        <div className="dev-row">
                            <b>{i + 1}. {single ? 'Custom level' : 'Formula for levels'}</b>
                            <label className="mini-num">from<input type="number" min={first} max={max} value={r.from}
                                onChange={e => { const v = Math.max(first, Number(e.target.value)); upd(i, { from: v, to: Math.max(v, r.to) }); }} /></label>
                            <label className="mini-num">to<input type="number" min={first} max={max} value={r.to}
                                onChange={e => upd(i, { to: Math.max(r.from, Number(e.target.value)) })} /></label>
                            <span className="rule-btns">
                                <button className="btn mini" title="Earlier (a later rule wins)" onClick={() => moveRule(i, -1)}>▲</button>
                                <button className="btn mini" title="Later (a later rule wins)" onClick={() => moveRule(i, 1)}>▼</button>
                                <button className="btn mini ghost" title="Delete this rule" onClick={() => setRules(rules.filter((_, j) => j !== i))}>✕</button>
                            </span>
                        </div>
                        <div className="rule-costs">
                            {RES_KEYS.map(res => {
                                const text = r.costs[res] ?? '';
                                const err = formulaError(text, RULE_VARS);
                                return (
                                    <label key={res} className="dev-field">
                                        <span style={{ color: RES_INFO[res].color }}>{RES_INFO[res].name}</span>
                                        <input className={err ? 'bad-input' : ''} placeholder="unchanged" value={text} title={err ?? ''}
                                            onChange={e => {
                                                const costs = { ...r.costs, [res]: e.target.value };
                                                if (!e.target.value) delete costs[res];
                                                upd(i, { costs });
                                            }} />
                                        {err && <span className="bad tiny">{err}</span>}
                                    </label>
                                );
                            })}
                        </div>
                        {r.from > max && <div className="warn tiny">Starts above the max level ({max}), so it does nothing.</div>}
                    </div>
                );
            })}
            <div className="dev-row">
                <button className="btn" onClick={() => setRules([...rules, { from: Math.min(first + 1, max), to: max, costs: {} }])}>+ Formula for a level range</button>
                <button className="btn" onClick={() => customLevel(Math.min(max, (rules[rules.length - 1]?.to ?? first - 1) + 1))}>+ Custom level</button>
                <button className="btn ghost" onClick={() => setHelp(!help)}>{help ? 'Hide' : 'Formula'} help</button>
            </div>
            {help && <div className="formula-help tiny">
                <div>Type a number or a formula for each resource. Empty = leave it as it is.</div>
                <div>Names: <b>L</b> level · <b>base</b> the cost before this rule · <b>prev</b> the level before · <b>n</b> levels since “from” (0, 1, 2…) · <b>from</b>, <b>to</b>.</div>
                <div>Maths: + − * / ^ ( ) · min max round floor ceil abs sqrt log if(test, yes, no) clamp(x, low, high).</div>
                <table><tbody>{RULE_HELP.map(([f, d]) => <tr key={f}><td><code>{f}</code></td><td className="muted">{d}</td></tr>)}</tbody></table>
            </div>}
        </div>
    );
}

// ---------------------------------------------------------------- resources
/** A crystal field's picture (first idle frame of its sprite, else a coloured gem). */
function FieldPic({ type, size = 30 }: { type: FieldType; size?: number }) {
    const sp = RES_INFO[type].fieldSprite;
    if (sp?.image && sp.frames?.length) return <FrameThumb sprite={sp} size={size} />;
    if (sp?.image) return <img src={sp.image} alt="" style={{ width: size, height: size, objectFit: 'contain' }} />;
    return <span style={{ color: RES_INFO[type].color, fontSize: size * 0.6 }}>◆</span>;
}

function ResourcesTab({ onChange }: { onChange: () => void }) {
    const [cutting, setCutting] = useState<FieldType | null>(null);
    const [busy, setBusy] = useState('');
    const data = rawResources();
    const commit = (k: Res, patch: Partial<ResourceDef>, artChanged = false) => {
        const cur = { ...data[k] };
        for (const [f, v] of Object.entries(patch)) {
            if (v === undefined) delete (cur as Record<string, unknown>)[f]; else (cur as Record<string, unknown>)[f] = v;
        }
        setResources({ ...data, [k]: cur });
        if (artChanged) refreshArt();
        store.notify(true);
        onChange();
    };
    const upload = async (k: Res, what: 'icon' | 'field') => {
        const f = await pickFile('image/*'); if (!f) return;
        setBusy('Uploading…');
        try {
            const path = await uploadImage(f, `resources/${k}-${what}.${f.name.split('.').pop() ?? 'png'}`);
            if (what === 'icon') commit(k, { icon: path });
            else { commit(k, { fieldSprite: { image: path, frames: [], anims: {}, scale: 1.05, offsetY: 0 } }, true); setCutting(k as FieldType); }
        } catch (e) { alert(String(e)); }
        setBusy('');
    };
    return (
        <div className="dev-body">
            <div className="dev-main panel">
                <div className="tiny muted" style={{ marginBottom: 8 }}>
                    Rename resources and change how they look. The game's text uses these names automatically (except
                    building and unit descriptions, which you write yourself). {busy && <b>{busy}</b>}
                </div>
                <div className="res-cards">
                    {RES_IDS.map(k => {
                        const r = RES_INFO[k];
                        const isField = (FIELD_TYPES as Res[]).includes(k);
                        const sp = isField ? r.fieldSprite : undefined;
                        return (
                            <div key={k} className="res-card">
                                <div className="dev-row">
                                    <label className="dev-field grow"><span>Name</span>
                                        <input value={r.name} onChange={e => commit(k, { name: e.target.value })} /></label>
                                    <label className="dev-field"><span>Colour</span>
                                        <input type="color" value={r.color} onChange={e => commit(k, { color: e.target.value })} /></label>
                                </div>
                                <div className="tiny muted">Id: <code>{k}</code>{isField ? ' · crystal (mined from fields)' : ''}</div>
                                <div className="h3">Icon</div>
                                <div className="dev-row" style={{ alignItems: 'center' }}>
                                    <div className="res-icon-preview">
                                        {r.icon ? <img src={r.icon} alt="" /> : <span className={`gem gem-${k}`} style={{ background: r.color, color: r.color }} />}
                                        <span>1,250</span>
                                    </div>
                                    <button className="btn" onClick={() => upload(k, 'icon')}>Upload icon…</button>
                                    {r.icon && <button className="btn ghost" onClick={() => commit(k, { icon: undefined })}>Use coloured gem</button>}
                                </div>
                                {isField && <>
                                    <div className="h3">Crystal field on the map</div>
                                    <div className="dev-row">
                                        {sp?.image ? (sp.frames.length ? <AnimPreview sprite={sp} anim="idle" size={96} /> : <img className="dev-portrait" src={sp.image} alt="" />)
                                            : <div className="dev-portrait empty">drawn shape</div>}
                                        <div className="dev-stack">
                                            <button className="btn" onClick={() => upload(k, 'field')}>Upload picture / sheet…</button>
                                            <button className="btn primary" disabled={!sp?.image} onClick={() => setCutting(k as FieldType)}>Size &amp; animation…</button>
                                            {sp && <button className="btn ghost" onClick={() => commit(k, { fieldSprite: undefined }, true)}>Use drawn shape</button>}
                                        </div>
                                    </div>
                                </>}
                            </div>
                        );
                    })}
                </div>
            </div>
            {cutting && (
                <SpriteCutter title={`${RES_INFO[cutting].name} field`} building animNames={['idle']} sprite={RES_INFO[cutting].fieldSprite}
                    onClose={() => setCutting(null)}
                    onDone={sp => { commit(cutting, { fieldSprite: sp }, true); setCutting(null); }} />
            )}
        </div>
    );
}

// ---------------------------------------------------------------- bases
type Tool = { t: 'building'; kind: CampBuildingKind } | { t: 'field'; kind: FieldType } | { t: 'unit'; kind: string } | { t: 'erase' } | { t: 'fog' } | { t: 'unfog' };

let manifestArt: Record<string, string> | null = null;
function useArtImages() {
    const [map, setMap] = useState(manifestArt);
    useEffect(() => {
        if (manifestArt) return;
        fetch('assets/sprites/manifest.json').then(r => r.json()).then((m: { sheets: { key: string; image: string }[]; art: Record<string, { sheet: string }> }) => {
            const sheets = Object.fromEntries(m.sheets.map(s => [s.key, 'assets/sprites/' + s.image]));
            manifestArt = Object.fromEntries(Object.entries(m.art).map(([k, a]) => [k, sheets[a.sheet]]));
            setMap(manifestArt);
        }).catch(() => setMap({}));
    }, []);
    return map ?? {};
}

function UnitIcon({ kind, size = 34 }: { kind: string; size?: number }) {
    const u = unitStats(kind);
    return u.portrait ? <img src={u.portrait} alt="" style={{ width: size, height: size, objectFit: 'contain' }} /> : <FrameThumb sprite={u.sprite} size={size} />;
}

function BasesTab({ onChange }: { onChange: () => void }) {
    const list = baseTemplates();
    const [sel, setSel] = useState(list[0]?.id ?? '');
    const [tool, setTool] = useState<Tool>({ t: 'building', kind: 'command' });
    const art = useArtImages();
    const enemies = enemyUnits();
    const enemyDefs = defenceIds('enemy');
    const base = list.find(b => b.id === sel);
    const cols = campCols(base);

    const commit = (next: BaseTemplate[]) => { setBaseTemplates(next); store.notify(); onChange(); };
    const update = (patch: Partial<BaseTemplate>) => commit(list.map(b => (b.id === sel ? { ...b, ...patch } : b)));
    const add = (copy?: BaseTemplate) => {
        const taken = Object.fromEntries(list.map(b => [b.id, true]));
        const id = slug(copy ? copy.name + ' copy' : 'Axiom Base', taken);
        const b: BaseTemplate = copy ? { ...structuredClone(copy), id, name: copy.name + ' (copy)' }
            : { id, name: 'New Axiom Base', minLevel: 1, maxLevel: 1, buildings: [{ kind: 'command', col: 4, row: 2 }], fields: [], squads: [] };
        commit([...list, b]);
        setSel(id);
    };
    const remove = () => {
        if (!base || !confirm(`Delete "${base.name}"?`)) return;
        const next = list.filter(b => b.id !== sel);
        commit(next);
        setSel(next[0]?.id ?? '');
    };

    /** Fog map as wide as the base (missing columns follow the default: base half foggy). */
    const fogMap = () => {
        const def = defaultFog(cols);
        return Array.from({ length: TOTAL_ROWS }, (_, r) => {
            const have = base?.fog?.length ? base.fog[r] ?? '' : def[r];
            return Array.from({ length: cols }, (_, c) => have[c] ?? (base?.fog?.length ? '.' : def[r][c])).join('');
        });
    };
    const setFog = (fn: (col: number, row: number) => boolean, width = cols) => {
        const next = Array.from({ length: TOTAL_ROWS }, (_, r) => Array.from({ length: width }, (_, c) => (r < TOTAL_ROWS - 1 && fn(c, r) ? '#' : '.')).join(''));
        update({ fog: next.some(r => r.includes('#')) ? next : [] });
    };
    const setCols = (n: number) => {
        if (!base) return;
        const c = Math.max(MIN_COLS, Math.min(MAX_COLS, Math.round(n)));
        const out = (o: { col: number }) => o.col >= c;
        const lost = base.buildings.filter(out).length + base.fields.filter(out).length + base.squads.filter(out).length;
        if (lost && !confirm(`${lost} thing(s) are in the columns you're removing. Delete them?`)) return;
        const keep = <T extends { col: number }>(a: T[]) => a.filter(o => o.col < c);
        // new columns get the same fog as the rightmost column had (base half foggy by default)
        let fog = base.fog;
        if (fog?.length) { const m = fogMap(); fog = m.map((row, r) => Array.from({ length: c }, (_, k) => row[k] ?? (r < TOTAL_ROWS - 1 ? row[row.length - 1] ?? '.' : '.')).join('')); }
        update({ cols: c === FIELD_W ? undefined : c, buildings: keep(base.buildings), fields: keep(base.fields), squads: keep(base.squads), fog });
    };
    const paint = (col: number, row: number, erase = false) => {
        if (!base) return;
        if (tool.t === 'fog' || tool.t === 'unfog') {
            if (row >= TOTAL_ROWS - 1 || (row < BASE_ROWS && !BASE_FOG)) return;
            const m = fogMap(), want = erase ? tool.t !== 'fog' : tool.t === 'fog';
            if ((m[row][col] === '#') === want) return;
            setFog((c, r) => (c === col && r === row ? want : m[r]?.[c] === '#'));
            return;
        }
        const at = <T extends { col: number; row: number }>(a: T[]) => a.filter(o => !(o.col === col && o.row === row));
        const inBase = row < BASE_ROWS;
        if (erase || tool.t === 'erase') { update({ buildings: at(base.buildings), fields: at(base.fields), squads: at(base.squads) }); return; }
        if (tool.t === 'building' && inBase) update({ buildings: [...at(base.buildings), { kind: tool.kind, col, row }], squads: at(base.squads) });
        if (tool.t === 'field' && inBase) update({ fields: [...at(base.fields), { type: tool.kind, col, row }] });
        if (tool.t === 'unit' && !inBase && row < TOTAL_ROWS - 1) update({ squads: [...at(base.squads), { kind: tool.kind, col, row }] });
    };

    const toolBtn = (t: Tool, label: string, icon: React.ReactNode) => {
        const on = tool.t === t.t && ('kind' in tool ? tool.kind : '') === ('kind' in t ? t.kind : '');
        return <button key={label} className={`tool ${on ? 'active' : ''}`} title={label} onClick={() => setTool(t)}>{icon}<span>{label}</span></button>;
    };

    return (
        <div className="dev-body">
            <div className="dev-list panel">
                <div className="h3">Hand-made Axiom bases</div>
                {list.map(b => (
                    <div key={b.id} className={`dev-item ${b.id === sel ? 'active' : ''}`} onClick={() => setSel(b.id)}>
                        <span>{b.name}<br /><span className="tiny muted">Level {b.minLevel}{b.maxLevel !== b.minLevel ? `–${b.maxLevel}` : ''}</span></span>
                    </div>
                ))}
                <button className="btn wide" onClick={() => add()}>+ New base</button>
                <div className="tiny muted" style={{ marginTop: 10 }}>
                    Camps whose level falls in a base's range use that base instead of a random layout.
                    Levels with no hand-made base stay random.
                </div>
            </div>
            {base ? (
                <div className="dev-main panel base-editor">
                    <div className="dev-row">
                        <label className="dev-field grow"><span>Name</span><input value={base.name} onChange={e => update({ name: e.target.value })} /></label>
                        <Num label="From level" value={base.minLevel} min={1} onChange={v => update({ minLevel: v, maxLevel: Math.max(v, base.maxLevel) })} />
                        <Num label="To level" value={base.maxLevel} min={1} onChange={v => update({ maxLevel: Math.max(v, base.minLevel) })} />
                        <button className="btn" onClick={() => add(base)}>Duplicate</button>
                        <button className="btn danger" onClick={remove}>Delete</button>
                        <Num label="Columns (lanes)" value={cols} min={MIN_COLS}
                            hint={`${MIN_COLS}–${MAX_COLS}. Each column is a lane. Wider than ${FIELD_W}: the player picks which ${FIELD_W} columns to attack and the battle scrolls sideways.`}
                            onChange={setCols} />
                        <button className="btn primary" title="Attack this base now with your army (free, nothing is kept)"
                            disabled={!base.buildings.length && !base.squads.length}
                            onClick={() => store.testBase(base.id, base.minLevel)}>Test attack</button>
                    </div>
                    <div className="base-edit-body">
                        <div className="palette">
                            <div className="h3">Buildings</div>
                            {(Object.keys(CAMP_BUILDINGS) as CampBuildingKind[]).map(k =>
                                toolBtn({ t: 'building', kind: k }, CAMP_BUILDINGS[k].name, art[CAMP_BUILDINGS[k].art] ? <img src={art[CAMP_BUILDINGS[k].art]} alt="" /> : <span>▣</span>))}
                            <div className="h3">Crystal fields</div>
                            {FIELD_TYPES.map(k =>
                                toolBtn({ t: 'field', kind: k }, RES_INFO[k].name + ' field', <FieldPic type={k} />))}
                            <div className="h3">Defenders</div>
                            {enemies.map(k => toolBtn({ t: 'unit', kind: k }, unitStats(k).name, <UnitIcon kind={k} />))}
                            {!enemies.length && <div className="tiny muted">Add an enemy unit on the Units tab first.</div>}
                            <div className="h3">Defence buildings</div>
                            {enemyDefs.map(k => toolBtn({ t: 'unit', kind: k }, unitStats(k).name, unitStats(k).portrait || unitStats(k).sprite ? <UnitIcon kind={k} /> : <span>▣</span>))}
                            {!enemyDefs.length && <div className="tiny muted">Add an enemy defence on the Defences tab first.</div>}
                            <div className="h3">Fog of war</div>
                            {toolBtn({ t: 'fog' }, 'Paint fog', <span>☁</span>)}
                            {toolBtn({ t: 'unfog' }, 'Clear fog', <span>☀</span>)}
                            <div className="dev-stack fog-presets">
                                <button className="btn mini" onClick={() => update({ fog: undefined })}>Hide the battlefield</button>
                                {BASE_FOG && <button className="btn mini" onClick={() => setFog(() => true)}>Hide everything</button>}
                                <button className="btn mini" onClick={() => setFog(() => false)}>No fog</button>
                            </div>
                            <div className="h3">Other</div>
                            {toolBtn({ t: 'erase' }, 'Eraser', <span>✕</span>)}
                            <div className="tiny muted" style={{ marginTop: 8 }}>
                                Click a square to place. Right-click erases. Buildings and fields go in the base (top); defenders and defence
                                buildings go on the battlefield (bottom), their defence grid. Fog only covers the battlefield: foggy squares are
                                blacked out and enemies in them show as red targets until the player's troops get close or shoot at them.
                                Destroying every Command Center wins the battle.
                            </div>
                        </div>
                        <div className="base-grid" onContextMenu={e => e.preventDefault()}>
                            {cols > FIELD_W && <div className="base-grid-cols tiny muted">{Array.from({ length: cols }, (_, c) => <span key={c}>{c + 1}</span>)}</div>}
                            {Array.from({ length: TOTAL_ROWS }, (_, row) => (
                                <div key={row} className={`base-grid-row ${row === BASE_ROWS ? 'divider' : ''} ${row < BASE_ROWS ? 'in-base' : row === TOTAL_ROWS - 1 ? 'entry' : 'in-field'}`}>
                                    {Array.from({ length: cols }, (_, col) => {
                                        const b = base.buildings.find(o => o.col === col && o.row === row);
                                        const f = base.fields.find(o => o.col === col && o.row === row);
                                        const q = base.squads.find(o => o.col === col && o.row === row);
                                        return (
                                            <div key={col} className={`cell ${fogAt(base.fog, col, row) ? 'fogged' : ''}`}
                                                title={row === TOTAL_ROWS - 1 ? 'Your troops enter here' : `${col},${row}${fogAt(base.fog, col, row) ? ' · fog' : ''}`}
                                                onMouseDown={e => paint(col, row, e.button === 2)}
                                                onMouseEnter={e => { if (e.buttons === 1) paint(col, row); else if (e.buttons === 2) paint(col, row, true); }}>
                                                {f && <span className="cell-field"><FieldPic type={f.type} size={44} /></span>}
                                                {b && (art[CAMP_BUILDINGS[b.kind]?.art] ? <img className="cell-building" src={art[CAMP_BUILDINGS[b.kind].art]} alt="" /> : <span className="cell-glyph">▣</span>)}
                                                {q && <span className="cell-unit"><UnitIcon kind={q.kind} size={30} /></span>}
                                            </div>
                                        );
                                    })}
                                </div>
                            ))}
                        </div>
                        <div className="base-summary small">
                            <div className="h3">This base</div>
                            <div>{base.buildings.length} buildings</div>
                            <div>{base.fields.length} crystal fields</div>
                            <div>{base.squads.filter(q => !isDefence(q.kind)).length} defender squads</div>
                            <div>{base.squads.filter(q => isDefence(q.kind)).length} defence buildings</div>
                            <div>{cols} lanes wide</div>
                            <div>{Array.from({ length: TOTAL_ROWS * cols }).filter((_, i) => fogAt(base.fog, i % cols, Math.floor(i / cols))).length} foggy squares</div>
                            {!base.buildings.length && <div className="warn small">Add at least one building.</div>}
                            <div className="tiny muted" style={{ marginTop: 8 }}>
                                Building health, defenders' strength and loot grow with the camp's level, the same as random bases.
                            </div>
                        </div>
                    </div>
                </div>
            ) : <div className="dev-main panel muted">No hand-made bases yet. Press “New base”.</div>}
        </div>
    );
}

// ---------------------------------------------------------------- unit levels: cost per level + building requirements
function UnitUpgradesEditor({ full, set }: { full: UnitStats; set: (p: Partial<UnitStats>) => void }) {
    const reqs = full.upgradeReqs;
    const setReqs = (r: UnitUpgradeReq[]) => set({ upgradeReqs: r });
    const upd = (i: number, patch: Partial<UnitUpgradeReq>) => setReqs(reqs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    const max = Math.max(1, full.maxLevel);
    const buildings = Object.keys(BUILDINGS);
    const needs = (L: number) => unitLevelReqs(full, L).map(r => `${BUILDINGS[r.building]?.name ?? r.building} ${r.level}`).join(', ') || '–';
    return (
        <div className="unit-upgrades">
            <div className="h3">Upgrades</div>
            <div className="tiny muted">The player upgrades a unit on the Army (or Defence) screen. Each level makes every squad of it stronger.
                Level 1 is free; the table lists what each upgrade costs.</div>
            <div className="dev-grid">
                <Num label="Max level" value={full.maxLevel} min={1} onChange={v => set({ maxLevel: Math.max(1, Math.round(v)) })} />
                <Num label="Strength × per level" value={full.levelBoost} step={0.01} hint="Health and damage are multiplied by this for each level (1.15 = +15%)"
                    onChange={v => set({ levelBoost: Math.max(0, v) })} />
                {RES_KEYS.map(r => (
                    <Num key={r} label={`Level 2: ${RES_INFO[r].name}`} value={full.upgradeCost[r] ?? 0}
                        onChange={v => { const upgradeCost = { ...full.upgradeCost, [r]: v }; if (!v) delete upgradeCost[r]; set({ upgradeCost }); }} />
                ))}
                <Num label="Cost × per level" value={full.upgradeGrowth} step={0.05} hint="Each upgrade costs this many times the one before"
                    onChange={v => set({ upgradeGrowth: v })} />
            </div>
            {max >= 2 ? <UpgradeEditor cost={full.upgradeCost} growth={full.upgradeGrowth} rules={full.upgradeRules} max={max} first={2}
                setRules={r => set({ upgradeRules: r })}
                extra={[{ title: 'Needs', value: needs }]} /> : <div className="tiny muted">Max level 1: this unit can't be upgraded.</div>}
            <StatLevelsEditor full={full} set={set} />

            <div className="h3">Buildings needed to upgrade</div>
            <div className="tiny muted">Each row: to upgrade to a level in the range, that building must be at least that level. Add as many rows as you
                like (several buildings, or different levels for different ranges). The level can be a number or a formula: <b>L</b> = the unit level being
                bought, <b>n</b> = levels since “from”, e.g. <code>L</code>, <code>L + 2</code>, <code>ceil(L / 2)</code>.</div>
            {reqs.map((r, i) => {
                const err = formulaError(String(r.level), REQ_VARS);
                return (
                    <div key={i} className="rule-card req-row">
                        <select value={r.building} onChange={e => upd(i, { building: e.target.value })}>
                            {buildings.map(k => <option key={k} value={k}>{BUILDINGS[k].name}</option>)}
                            {r.building && !BUILDINGS[r.building] && <option value={r.building}>{r.building} (missing)</option>}
                        </select>
                        <label className="mini-num">at level<input className={err ? 'bad-input' : ''} style={{ width: 90 }} value={r.level} title={err ?? ''}
                            onChange={e => upd(i, { level: e.target.value })} /></label>
                        <span className="tiny muted">for unit levels</span>
                        <label className="mini-num">from<input type="number" min={2} max={max} value={r.from}
                            onChange={e => { const v = Math.max(2, Number(e.target.value)); upd(i, { from: v, to: Math.max(v, r.to) }); }} /></label>
                        <label className="mini-num">to<input type="number" min={2} max={max} value={r.to}
                            onChange={e => upd(i, { to: Math.max(r.from, Number(e.target.value)) })} /></label>
                        <button className="btn mini ghost" title="Delete this requirement" onClick={() => setReqs(reqs.filter((_, j) => j !== i))}>✕</button>
                        {err && <span className="bad tiny">{err}</span>}
                    </div>
                );
            })}
            <div className="dev-row">
                <button className="btn" disabled={!buildings.length || max < 2} onClick={() => setReqs([...reqs, {
                    building: full.building && BUILDINGS[full.building] ? full.building : buildings[0], level: 'L', from: 2, to: max,
                }])}>+ Building requirement</button>
                {!reqs.length && <span className="tiny muted">None: it can be upgraded whenever the player can pay.</span>}
            </div>
        </div>
    );
}

// ---------------------------------------------------------------- unit stats per level (range, armor… by level)
const LEVEL_STAT_LABEL: Record<LevelStat, string> = {
    health: 'HP', damage: 'DMG', range: 'Range', armor: 'Armor', fireRate: 'Shots/s', ammo: 'Ammo', moveSpeed: 'Speed', sight: 'Sight', shotReveal: 'Shot reveal',
};
const STAT_RULE_HELP: [string, string][] = [
    ['3', 'exactly 3'],
    ['+0.5 / -1', 'add or take away'],
    ['+10%', 'percent more'],
    ['start + 0.25 * (L - 1)', 'grows 0.25 per level from its level-1 value'],
    ['prev + 0.5', 'the level before, plus 0.5'],
    ['if(L >= 5, 3, base)', '3 from level 5'],
];
function StatLevelsEditor({ full, set }: { full: UnitStats; set: (p: Partial<UnitStats>) => void }) {
    const rules = full.statRules ?? [];
    const max = Math.max(1, full.maxLevel);
    const table = unitStatTable(full, max);
    const [help, setHelp] = useState(false);
    const setRules = (r: StatRule[]) => set({ statRules: r.length ? r : undefined });
    const upd = (i: number, patch: Partial<StatRule>) => setRules(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    const moveRule = (i: number, d: -1 | 1) => {
        const j = i + d; if (j < 0 || j >= rules.length) return;
        const next = [...rules]; [next[i], next[j]] = [next[j], next[i]]; setRules(next);
    };
    const stats = LEVEL_STATS.filter(k => !(full.category === 'defence' && k === 'moveSpeed'));
    const customLevel = (L: number) => {
        const have = rules.findIndex(r => r.from === L && r.to === L);
        if (have >= 0) { document.getElementById(`srule-${have}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
        setRules([...rules, { from: L, to: L, stats: {} }]);
    };
    return (
        <div className="upgrades">
            <div className="h3">Stats per level</div>
            <div className="tiny muted">Health and damage grow by “Strength × per level”. Change any stat (range, armor, ammo…) for a level or a range
                of levels with the rules below; a lower rule wins. Highlighted = set by a rule.</div>
            <table className="cost-grid tiny">
                <thead><tr><th>Lv</th>{stats.map(k => <th key={k}>{LEVEL_STAT_LABEL[k]}</th>)}<th>Reach</th><th /></tr></thead>
                <tbody>
                    {table.map((row, i) => (
                        <tr key={i}>
                            <td><b>{i + 1}</b></td>
                            {stats.map(k => (
                                <td key={k} className={row.rule[k] !== undefined ? 'by-rule' : ''}
                                    title={row.rule[k] !== undefined ? `Set by rule ${row.rule[k]! + 1}` : ''}>{row.stats[k]}</td>
                            ))}
                            <td className="muted" title="Columns to each side it can shoot into">±{reachCols(row.stats.range)}</td>
                            <td><button className="btn mini" title={`Change stats at level ${i + 1}`} onClick={() => customLevel(i + 1)}>✎</button></td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {rules.map((r, i) => (
                <div key={i} id={`srule-${i}`} className="rule-card">
                    <div className="dev-row">
                        <b>{i + 1}. {r.from === r.to ? `Level ${r.from}` : 'Levels'}</b>
                        <label className="mini-num">from<input type="number" min={1} max={max} value={r.from}
                            onChange={e => { const v = Math.max(1, Number(e.target.value)); upd(i, { from: v, to: Math.max(v, r.to) }); }} /></label>
                        <label className="mini-num">to<input type="number" min={1} max={max} value={r.to}
                            onChange={e => upd(i, { to: Math.max(r.from, Number(e.target.value)) })} /></label>
                        <span className="rule-btns">
                            <button className="btn mini" title="Earlier (a later rule wins)" onClick={() => moveRule(i, -1)}>▲</button>
                            <button className="btn mini" title="Later (a later rule wins)" onClick={() => moveRule(i, 1)}>▼</button>
                            <button className="btn mini ghost" title="Delete this rule" onClick={() => setRules(rules.filter((_, j) => j !== i))}>✕</button>
                        </span>
                    </div>
                    <div className="rule-costs">
                        {stats.map(k => {
                            const text = r.stats[k] ?? '';
                            const err = formulaError(text, STAT_RULE_VARS);
                            return (
                                <label key={k} className="dev-field">
                                    <span>{STAT_LABEL[k] ?? LEVEL_STAT_LABEL[k]}</span>
                                    <input className={err ? 'bad-input' : ''} placeholder="unchanged" value={text} title={err ?? ''}
                                        onChange={e => {
                                            const st = { ...r.stats, [k]: e.target.value };
                                            if (!e.target.value) delete st[k];
                                            upd(i, { stats: st });
                                        }} />
                                    {err && <span className="bad tiny">{err}</span>}
                                </label>
                            );
                        })}
                    </div>
                    {r.from > max && <div className="warn tiny">Starts above the max level ({max}), so it does nothing.</div>}
                </div>
            ))}
            <div className="dev-row">
                <button className="btn" onClick={() => setRules([...rules, { from: Math.min(2, max), to: max, stats: {} }])}>+ Stat formula for a level range</button>
                <button className="btn" onClick={() => customLevel(Math.min(max, (rules[rules.length - 1]?.to ?? 1) + 1))}>+ Stats for one level</button>
                <button className="btn ghost" onClick={() => setHelp(!help)}>{help ? 'Hide' : 'Formula'} help</button>
            </div>
            {help && <div className="formula-help tiny">
                <div>Type a number or a formula for each stat. Empty = leave it as it is.</div>
                <div>Names: <b>L</b> level · <b>base</b> the stat before this rule · <b>prev</b> the level before · <b>start</b> its level-1 value · <b>n</b> levels since “from” · <b>from</b>, <b>to</b>.</div>
                <div>Range 2.5 shoots 2 columns to each side; 3 shoots 3. Armor tops out at 90.</div>
                <table><tbody>{STAT_RULE_HELP.map(([f, d]) => <tr key={f}><td><code>{f}</code></td><td className="muted">{d}</td></tr>)}</tbody></table>
            </div>}
        </div>
    );
}

// ---------------------------------------------------------------- combat (damage formula, strong / weak)
const DAMAGE_NAMES = DAMAGE_VARS.map(([k]) => k);
const DAMAGE_EXAMPLES: [string, string][] = [
    ['D * W * (H / 100) * max(0.2, 1 + 0.1 * (X - Y)) * S', 'the default: +10% per level above the target, −10% per level below (never under 20%)'],
    ['1 * W * (H / 100) * (0.1 * (X - Y)) * S', 'exactly as on the sheet: no damage at equal levels, and none when lower'],
    ['D * (H / 100) * S', 'no levels or weight: damage stat, health and strong / weak only'],
    ['D * S * if(X > Y, 1.25, 1)', '+25% when the shooter has the higher level'],
];
function CombatTab({ onChange }: { onChange: () => void }) {
    const c = combat();
    const set = (patch: Partial<CombatSettings>) => {
        const next: Partial<CombatSettings> = { ...rawCombat(), ...patch };
        for (const k of Object.keys(patch) as (keyof CombatSettings)[]) if (patch[k] === DEFAULT_COMBAT[k]) delete next[k];
        setCombat(next);
        onChange();
    };
    const err = formulaError(c.damageFormula, DAMAGE_NAMES);
    // try it out
    const shooters = unitIds().filter(id => unitStats(id).damage > 0);
    const [att, setAtt] = useState(shooters.find(id => unitStats(id).side === 'player') ?? shooters[0] ?? '');
    const [tgt, setTgt] = useState(unitIds().find(id => unitStats(id).side === 'enemy') ?? unitIds()[0] ?? '');
    const [H, setH] = useState(100), [X, setX] = useState(1), [Y, setY] = useState(1);
    const a = att ? unitStats(att) : null, t = tgt ? unitStats(tgt) : null;
    const S = a && t ? matchup(a, tgt, t.tags) : 1;
    const W = Math.max(1, a?.supply || 1);
    let f = null; try { f = compile(c.damageFormula); } catch { /* the error is shown above */ }
    const dmg = a ? shotDamage({ D: a.damage, H, X, Y, S, W }, f) : 0;
    const afterArmor = dmg * (1 - Math.min(90, t?.armor ?? 0) / 100);
    const round = (n: number) => Math.round(n * 100) / 100;
    return (
        <div className="dev-body">
            <div className="dev-main panel combat-tab">
                <div className="h3">Damage formula</div>
                <div className="tiny muted">Every shot in battle deals this much damage; the target's armor then blocks its share.
                    Results below 0 count as 0.</div>
                <label className="dev-field combat-formula">
                    <span>Damage per shot</span>
                    <input className={err ? 'bad-input' : ''} value={c.damageFormula} spellCheck={false}
                        onChange={e => set({ damageFormula: e.target.value })} />
                    {err && <span className="bad tiny">{err}</span>}
                </label>
                <div className="dev-row">
                    <button className="btn mini" onClick={() => set({ damageFormula: DEFAULT_COMBAT.damageFormula })}>Reset to default</button>
                </div>
                <table className="formula-vars tiny"><tbody>
                    {DAMAGE_VARS.map(([k, d]) => <tr key={k}><td><b>{k}</b></td><td className="muted">{d}</td></tr>)}
                </tbody></table>
                <div className="tiny muted">Also: + − * / ^, ( ), min, max, round, floor, ceil, abs, sqrt, pow, clamp(x, lo, hi), if(test, yes, no).
                    Click an example to use it:</div>
                <table className="formula-vars tiny"><tbody>
                    {DAMAGE_EXAMPLES.map(([ex, d]) => (
                        <tr key={ex}><td><code className="click" title="Use this" onClick={() => set({ damageFormula: ex })}>{ex}</code></td><td className="muted">{d}</td></tr>
                    ))}
                </tbody></table>

                <div className="h3">Strong / weak against</div>
                <div className="tiny muted">S in the formula. Pick who each unit is strong or weak against in its editor (Units &amp; sprites or
                    Defences tab → "How it meets other units"): whole kinds (infantry, vehicle…) or single units. Everything else is 1.</div>
                <div className="dev-grid">
                    <Num label="Strong against (S)" value={c.strong} step={0.05} onChange={v => set({ strong: v })} />
                    <Num label="Weak against (S)" value={c.weak} step={0.05} onChange={v => set({ weak: v })} />
                </div>

                <div className="h3">Try it</div>
                <div className="dev-grid">
                    <label className="dev-field"><span>Shooter (D, W)</span>
                        <select value={att} onChange={e => setAtt(e.target.value)}>{shooters.map(id => <option key={id} value={id}>{unitStats(id).name}</option>)}</select></label>
                    <label className="dev-field"><span>Target</span>
                        <select value={tgt} onChange={e => setTgt(e.target.value)}>{unitIds().map(id => <option key={id} value={id}>{unitStats(id).name}</option>)}</select></label>
                    <Num label="Shooter health H (1–100)" value={H} min={1} onChange={v => setH(Math.max(1, Math.min(100, v)))} />
                    <Num label="Shooter level X" value={X} min={1} onChange={v => setX(Math.max(1, Math.round(v)))} />
                    <Num label="Target level Y" value={Y} min={1} onChange={v => setY(Math.max(1, Math.round(v)))} />
                </div>
                {a && t && <div className="small combat-result">
                    D {a.damage} · W {W} · S {S} ({matchupName(S)}) → <b>{round(dmg)}</b> damage per shot,
                    <b> {round(afterArmor)}</b> after {t.name}'s {t.armor}% armor
                    {a.fireRate > 0 && <span className="muted"> · about {round(afterArmor * a.fireRate)} per second</span>}
                </div>}
                <div className="tiny muted">Uses level-1 stats. In battle, D includes the shooter's level upgrades, and enemy units also get the
                    camp's strength bonus.</div>
            </div>
        </div>
    );
}
