// Dev page: edit units (stats, portrait, sprite sheet + animations) and hand-made enemy bases
// without touching code. Changes apply to the running game at once; "Save" writes
// public/data/units.json and public/data/bases.json (needs `npm run dev`; otherwise it downloads them).
import { useEffect, useRef, useState } from 'react';
import { CAMP_BUILDINGS, CampBuildingKind, FIELD_TYPES, FieldType, RES_IDS, RES_INFO, Res, ResourceDef, rawResources, setResources } from '../game/data';
import { BASE_ROWS, FIELD_W, TOTAL_ROWS } from '../game/battle';
import {
    BaseTemplate, baseTemplates, basesJson, buildingsJson, canSaveToProject, download, resourcesJson, saveBases, saveBuildings, saveResources, saveUnits,
    setBaseTemplates, unitsJson, uploadImage,
} from '../game/content';
import {
    ART_SETS, ART_SET_NAME, ArtSetId, BUILDINGS, BuildingArt, BuildingDef, DEFAULT_BUILDING, buildingCost, rawBuildings, setBuildings, trainingBuildings,
} from '../game/buildings';
import {
    ANIM_NAMES, AnimName, DEFAULT_UNIT, EDITABLE_STATS, SCALING_STATS, SpriteSheet, UnitSprite, UnitStats, rawUnits, setUnits, unitStats,
} from '../game/units';
import { currentGame } from '../game/main';
import { reloadContentSprites } from '../game/sprites';
import { store } from '../game/store';

type Rect = [number, number, number, number];
type RawUnits = Record<string, Partial<UnitStats>>;

const STAT_LABEL: Record<string, string> = {
    health: 'Health (squad)', armor: 'Armor % blocked', damage: 'Damage / shot', fireRate: 'Shots / second', range: 'Range (tiles)',
    ammo: 'Ammo (shots)', moveSpeed: 'Move speed', squadSize: 'Soldiers / squad',
};
const ANIM_HELP: Record<AnimName, string> = {
    idle: 'Standing still (loops)',
    move: 'Walking (loops)',
    attack: 'Shooting (plays once per shot)',
    death: 'Dying (plays once)',
};
const RES_KEYS: Res[] = ['verdite', 'azurite', 'power', 'credits'];

// unsaved changes survive closing and reopening the page
let unitsDirty = false;
let basesDirty = false;
let buildingsDirty = false;
let resourcesDirty = false;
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
function drawFrame(ctx: CanvasRenderingContext2D, img: HTMLImageElement, r: Rect, size: number, flip = false) {
    const [x, y, w, h] = r;
    const k = Math.min(size / w, size / h);
    ctx.save();
    if (flip) { ctx.translate(size, 0); ctx.scale(-1, 1); }
    ctx.drawImage(img, x, y, w, h, (size - w * k) / 2, (size - h * k) / 2, w * k, h * k);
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

function AnimPreview({ sprite, anim, size = 160 }: { sprite: UnitSprite; anim: AnimName; size?: number }) {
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
            const r = sprite.frames[frames[i % Math.max(1, frames.length)]];
            if (img && r) drawFrame(ctx, img, r, size);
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
    const [tab, setTab] = useState<'units' | 'buildings' | 'resources' | 'bases'>('units');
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
                unitsDirty = basesDirty = buildingsDirty = resourcesDirty = false;
                flash('Saved to public/data/');
            } else {
                download('units.json', unitsJson());
                download('bases.json', basesJson());
                download('buildings.json', buildingsJson());
                download('resources.json', resourcesJson());
                unitsDirty = basesDirty = buildingsDirty = resourcesDirty = false;
                flash('Downloaded – put the files in public/data/');
            }
        } catch (e) { flash('Save failed: ' + String(e)); }
        force(n => n + 1);
    };
    const dirty = unitsDirty || basesDirty || buildingsDirty || resourcesDirty;
    return (
        <div className="dev-page">
            <div className="dev-head panel">
                <div className="h2" style={{ margin: 0 }}>Dev tools</div>
                <div className="tabs dev-tabs">
                    <button className={`tab ${tab === 'units' ? 'active' : ''}`} onClick={() => setTab('units')}>Units &amp; sprites</button>
                    <button className={`tab ${tab === 'buildings' ? 'active' : ''}`} onClick={() => setTab('buildings')}>Buildings</button>
                    <button className={`tab ${tab === 'resources' ? 'active' : ''}`} onClick={() => setTab('resources')}>Resources</button>
                    <button className={`tab ${tab === 'bases' ? 'active' : ''}`} onClick={() => setTab('bases')}>Enemy bases</button>
                </div>
                <div className="dev-status tiny muted">
                    {msg || (canSave === null ? '' : canSave
                        ? (dirty ? 'Unsaved changes (already active in the game)' : 'All changes saved')
                        : 'No dev server: Save downloads the files instead')}
                </div>
                <button className={`btn ${dirty ? 'primary' : ''}`} onClick={save}>{canSave === false ? 'Download files' : 'Save'}</button>
                <button className="btn" onClick={() => store.setUi({ devOpen: false })}>Close</button>
            </div>
            {tab === 'units' && <UnitsTab onChange={() => { unitsDirty = true; force(n => n + 1); }} />}
            {tab === 'buildings' && <BuildingsTab onChange={() => { buildingsDirty = true; force(n => n + 1); }} />}
            {tab === 'resources' && <ResourcesTab onChange={() => { resourcesDirty = true; force(n => n + 1); }} />}
            {tab === 'bases' && <BasesTab onChange={() => { basesDirty = true; force(n => n + 1); }} />}
        </div>
    );
}

// ---------------------------------------------------------------- units
function UnitsTab({ onChange }: { onChange: () => void }) {
    const units = rawUnits() as RawUnits;
    const ids = Object.keys(units).filter(k => !k.startsWith('_'));
    const [sel, setSel] = useState<string>(ids[0] ?? '');
    const [cutting, setCutting] = useState(false);

    const commit = (next: RawUnits, spriteChanged = false) => {
        setUnits(next);
        if (spriteChanged) refreshArt();
        store.notify();
        onChange();
    };
    const add = (side: 'player' | 'enemy', faction = 'paragon') => {
        const name = side === 'player' ? `New ${faction === 'ascendancy' ? 'Ascendancy' : 'Paragon'} Unit` : 'New Enemy';
        const id = slug(name, units);
        const u: Partial<UnitStats> = { ...structuredClone(DEFAULT_UNIT), name, side, faction, building: trainingBuildings()[0] ?? 'barracks', art: undefined };
        if (side === 'enemy') { u.cost = {}; u.supply = 0; }
        delete u.art;
        commit({ ...units, [id]: u });
        setSel(id);
    };
    const u = units[sel];

    return (
        <div className="dev-body">
            <div className="dev-list panel">
                {[...PLAYER_FACTIONS.map(f => ({ key: f.id, title: `${f.name} roster`, side: 'player' as const, faction: f.id })),
                    { key: 'enemy', title: 'Enemy roster (Axiom)', side: 'enemy' as const, faction: 'paragon' }].map(g => (
                    <div key={g.key}>
                        <div className="h3">{g.title}</div>
                        {ids.filter(id => g.side === 'enemy' ? units[id].side === 'enemy'
                            : (units[id].side ?? 'player') === 'player' && (units[id].faction ?? 'paragon') === g.faction).map(id => (
                            <div key={id} className={`dev-item ${id === sel ? 'active' : ''}`} onClick={() => setSel(id)}>
                                {units[id].portrait ? <img src={units[id].portrait} alt="" /> : <FrameThumb sprite={units[id].sprite} size={32} />}
                                <span>{units[id].name ?? id}</span>
                            </div>
                        ))}
                        <button className="btn wide" onClick={() => add(g.side, g.faction)}>+ Add {g.side === 'enemy' ? 'enemy unit' : `${g.title.split(' ')[0]} unit`}</button>
                    </div>
                ))}
            </div>
            {u ? <UnitEditor key={sel} id={sel} units={units} commit={commit} setSel={setSel} openCutter={() => setCutting(true)} />
                : <div className="dev-main panel muted">Add a unit to get started.</div>}
            {cutting && u && (
                <SpriteCutter title={unitStats(sel).name} sprite={u.sprite} onClose={() => setCutting(false)}
                    onDone={sp => { commit({ ...units, [sel]: { ...u, sprite: sp } }, true); setCutting(false); }} />
            )}
        </div>
    );
}

function UnitEditor({ id, units, commit, setSel, openCutter }: {
    id: string; units: RawUnits; commit: (n: RawUnits, spriteChanged?: boolean) => void; setSel: (id: string) => void; openCutter: () => void;
}) {
    const u = units[id];
    const full = unitStats(id); // with defaults filled in
    const [busy, setBusy] = useState('');
    const [anim, setAnim] = useState<AnimName>('idle');
    const set = (patch: Partial<UnitStats>, spriteChanged = false) => commit({ ...units, [id]: { ...u, ...patch } }, spriteChanged);
    const isPlayer = full.side === 'player';

    const remove = () => {
        const used = baseTemplates().filter(b => b.squads.some(q => q.kind === id)).length;
        if (!confirm(`Delete ${full.name}?${used ? `\nIt is used in ${used} hand-made base(s); those squads will be removed.` : ''}`)) return;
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
        const nid = slug(full.name + ' copy', units);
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
    const portraitFromSprite = async () => {
        const sp = full.sprite; if (!sp) return;
        const r = sp.frames[sp.anims.idle?.frames?.[0] ?? 0]; if (!r) return;
        const img = await loadImage(sp.image);
        const c = document.createElement('canvas'); c.width = c.height = 128;
        drawFrame(c.getContext('2d')!, img, r, 128);
        const blob = await new Promise<Blob | null>(res => c.toBlob(res, 'image/png'));
        if (!blob) return;
        setBusy('Saving…');
        try { set({ portrait: await uploadImage(blob, `units/${id}-portrait.png`) }); } catch (e) { alert(String(e)); }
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
                        {PLAYER_FACTIONS.map(f => <option key={f.id} value={f.id}>{f.name} (recruitable)</option>)}
                        <option value="enemy">Enemy / Axiom (defends bases)</option>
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
                        {EDITABLE_STATS.map(k => (
                            <Num key={k} label={STAT_LABEL[k]} value={full[k]} step={k === 'fireRate' || k === 'moveSpeed' || k === 'range' ? 0.1 : 1}
                                onChange={v => set({ [k]: v })} />
                        ))}
                    </div>
                    <div className="h3">Effect of lost health</div>
                    <div className="tiny muted">0 = not affected · 1 = drops in step with health.</div>
                    <div className="dev-grid">
                        {SCALING_STATS.map(k => {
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
                        <div className="h3">Recruiting</div>
                        <div className="dev-grid">
                            {RES_KEYS.map(r => (
                                <Num key={r} label={`Cost: ${RES_INFO[r].name}`} value={full.cost[r] ?? 0}
                                    onChange={v => { const cost = { ...full.cost, [r]: v }; if (!v) delete cost[r]; set({ cost }); }} />
                            ))}
                            <Num label="Supply used" value={full.supply} onChange={v => set({ supply: v })} />
                            <label className="dev-field"><span>Trained at</span>
                                <select value={full.building} onChange={e => set({ building: e.target.value })}>
                                    {trainingBuildings().map(k => <option key={k} value={k}>{BUILDINGS[k].name}</option>)}
                                    {!BUILDINGS[full.building]?.trains && <option value={full.building}>{full.building} (can't train)</option>}
                                </select></label>
                            <Num label="Building level needed" value={full.reqLevel} min={1} onChange={v => set({ reqLevel: v })} />
                        </div>
                    </> : <>
                        <div className="h3">Enemy</div>
                        <div className="dev-grid">
                            <Num label="Appears from camp level" value={full.campLevel} min={1} hint="Random bases only. Hand-made bases use whatever you place."
                                onChange={v => set({ campLevel: v })} />
                        </div>
                    </>}
                </div>

                <div>
                    <div className="h3">Portrait</div>
                    <div className="dev-row">
                        {full.portrait ? <img className="dev-portrait" src={full.portrait} alt="" /> : <div className="dev-portrait empty">none</div>}
                        <div className="dev-stack">
                            <button className="btn" onClick={uploadPortrait}>Upload picture…</button>
                            <button className="btn" disabled={!full.sprite?.frames?.length} onClick={portraitFromSprite}>Use first idle frame</button>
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
                        Player units should face up the screen; enemy units face down. Transparent PNGs work best.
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
    for (const [y0, y1] of bands(rowHas)) {
        const colHas = Array.from({ length: W }, (_, x) => { for (let y = y0; y <= y1; y++) if (solid(x, y)) return true; return false; });
        const cols = bands(colHas);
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

function SpriteCutter({ title, sprite, onDone, onClose, animNames = ANIM_NAMES, building = false }: {
    title: string; sprite?: SpriteSheet; onDone: (s: SpriteSheet) => void; onClose: () => void; animNames?: readonly AnimName[]; building?: boolean;
}) {
    const [sp, setSp] = useState<SpriteSheet>(() => structuredClone(sprite ?? { image: '', frames: [], anims: {} }));
    const img = useImage(sp.image);
    const [mode, setMode] = useState<'grid' | 'manual'>(sp.grid ? 'grid' : sp.frames.length ? 'manual' : 'grid');
    const [zoom, setZoom] = useState(1);
    const [sel, setSel] = useState(-1);
    const [picking, setPicking] = useState<AnimName | null>(null);
    const [anim, setAnim] = useState<AnimName>('idle');
    const [drawing, setDrawing] = useState<Rect | null>(null);
    const [note, setNote] = useState('');
    const canvas = useRef<HTMLCanvasElement>(null);
    const grid = sp.grid ?? DEFAULT_GRID;

    // first open: fit the sheet on screen and guess the frames
    useEffect(() => {
        if (!img) return;
        setZoom(Math.max(0.25, Math.min(3, 760 / img.naturalWidth, 560 / img.naturalHeight)));
        if (!sp.frames.length && building) { setMode('manual'); setNote('Using the whole picture. Only cut frames if the building is animated.'); return; }
        if (!sp.frames.length) {
            const found = detectFrames(img);
            if (found.length > 1) { setSp(s => ({ ...s, frames: found, grid: undefined })); setMode('manual'); setNote(`Found ${found.length} frames automatically. Check them, then set up the animations.`); }
            else { setSp(s => ({ ...s, grid: DEFAULT_GRID, frames: gridFrames(img, DEFAULT_GRID) })); setMode('grid'); }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [img]);

    const setGrid = (patch: Partial<typeof DEFAULT_GRID>) => {
        if (!img) return;
        const g = { ...grid, ...patch };
        setSp(s => ({ ...s, grid: g, frames: gridFrames(img, g) }));
    };
    const setAnimDef = (a: AnimName, patch: Partial<{ frames: number[]; frameRate: number; loop: boolean }>) => setSp(s => {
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
            anims[a as AnimName] = { ...def, frames: def.frames.filter(f => f !== i).map(f => (f > i ? f - 1 : f)) };
        }
        return { ...s, grid: undefined, frames: s.frames.filter((_, k) => k !== i), anims };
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
        setSp(s => ({ ...s, frames: found, grid: undefined }));
        setMode('manual'); setSel(-1);
        setNote(`Found ${found.length} frames. Animations still point at frame numbers, so check them.`);
    };

    return (
        <div className="modal-back cutter-back">
            <div className="cutter panel" onClick={e => e.stopPropagation()}>
                <div className="army-head">
                    <div className="h2" style={{ margin: 0 }}>Sprite sheet: {title}</div>
                    <div className="army-actions">
                        <button className="btn" onClick={onClose}>Cancel</button>
                        {building && sp.frames.length > 0 && <button className="btn" onClick={() => setSp(s => ({ ...s, frames: [], anims: {}, grid: undefined }))}>Use whole picture</button>}
                        <button className="btn primary" disabled={!sp.frames.length && !building} onClick={() => onDone(sp)}>Done</button>
                    </div>
                </div>
                <div className="cutter-body">
                    <div className="cutter-left">
                        <div className="dev-row">
                            <div className="tabs">
                                <button className={`tab ${mode === 'grid' ? 'active' : ''}`} onClick={() => { setMode('grid'); setGrid({}); }}>Grid</button>
                                <button className={`tab ${mode === 'manual' ? 'active' : ''}`} onClick={() => setMode('manual')}>Manual</button>
                            </div>
                            <button className="btn" onClick={autodetect} title="Find each drawing by the transparent space around it">Auto-detect</button>
                            <span className="grow" />
                            <button className="btn" onClick={() => setZoom(z => Math.max(0.1, z / 1.25))}>−</button>
                            <span className="tiny">{Math.round(zoom * 100)}%</span>
                            <button className="btn" onClick={() => setZoom(z => Math.min(8, z * 1.25))}>+</button>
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
                                <button className="btn ghost" onClick={() => { if (confirm('Remove all frames?')) setSp(s => ({ ...s, frames: [], anims: {}, grid: undefined })); }}>Clear all</button>
                            </div>
                        )}
                        {note && <div className="tiny warn-note">{note}</div>}
                        <div className="cutter-canvas">
                            {img ? <canvas ref={canvas} onMouseDown={down} onMouseMove={move} onMouseUp={up} onMouseLeave={up}
                                style={{ cursor: picking ? 'copy' : mode === 'manual' ? 'crosshair' : 'pointer' }} />
                                : <div className="muted pad">Loading image…</div>}
                        </div>
                        <div className="tiny muted">{img ? `${img.naturalWidth}×${img.naturalHeight}px` : ''} · {sp.frames.length} frames</div>
                    </div>

                    <div className="cutter-right">
                        <div className="h3">Animations</div>
                        <div className="tiny muted" style={{ marginBottom: 6 }}>
                            Type frame numbers (e.g. <code>0-4</code> or <code>5, 6, 9</code>) or press <b>Pick</b> and click frames on the sheet in order.
                        </div>
                        {animNames.map(a => {
                            const def = sp.anims[a];
                            return (
                                <div key={a} className={`anim-row ${anim === a ? 'active' : ''}`} onClick={() => setAnim(a)}>
                                    <div className="anim-title"><b>{a}</b> <span className="tiny muted">{ANIM_HELP[a]}</span></div>
                                    <div className="dev-row">
                                        <input className="grow" placeholder="frames, e.g. 0-4" defaultValue={framesText(def?.frames ?? [])}
                                            key={framesText(def?.frames ?? [])}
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
                        })}
                        <div className="h3">Preview: {anim}</div>
                        {sp.anims[anim]?.frames?.length || sp.anims.idle?.frames?.length
                            ? <AnimPreview sprite={sp} anim={anim} size={170} />
                            : building && !sp.frames.length ? <img className="anim-preview" src={sp.image} alt="" style={{ width: 170, height: 170, objectFit: 'contain' }} />
                            : <div className="tiny muted">Give this animation some frames to see it play.</div>}
                        <label className="dev-field">
                            <span>Size {building ? 'on the base' : 'in battle'} <b>{(sp.scale ?? 1).toFixed(2)}×</b></span>
                            <input type="range" min={0.4} max={2.5} step={0.05} value={sp.scale ?? 1} onChange={e => setSp(s => ({ ...s, scale: Number(e.target.value) }))} />
                        </label>
                        {building && <label className="dev-field">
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

    const levels = Array.from({ length: Math.min(def.maxLevel, 12) }, (_, i) => i + 1);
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
                        <Num label="Max level" value={def.maxLevel} min={1} onChange={v => set({ maxLevel: Math.max(1, v) })} />
                    </div>
                    {!def.core && <label className="check"><input type="checkbox" checked={def.hubCap} onChange={e => set({ hubCap: e.target.checked })} />
                        {' '}Can't be more than 2 levels above the Construction Hub</label>}
                    <div className="cost-table tiny">
                        {levels.map(l => (
                            <div key={l}><b>Lv {l}</b> {RES_KEYS.filter(r => buildingCost(id, l)[r]).map(r => (
                                <span key={r} style={{ color: RES_INFO[r].color }}> {buildingCost(id, l)[r]}</span>))}</div>
                        ))}
                    </div>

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
                    <div className="dev-grid">
                        <Num label="Health (level 1)" value={def.health} onChange={v => set({ health: v })} />
                        <Num label="× per level (production, storage, health)" value={def.levelBoost} step={0.05} onChange={v => set({ levelBoost: v })} />
                    </div>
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
type Tool = { t: 'building'; kind: CampBuildingKind } | { t: 'field'; kind: FieldType } | { t: 'unit'; kind: string } | { t: 'erase' };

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
    const enemies = Object.keys(rawUnits()).filter(id => unitStats(id).side === 'enemy');
    const base = list.find(b => b.id === sel);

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

    const paint = (col: number, row: number, erase = false) => {
        if (!base) return;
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
                            <div className="h3">Other</div>
                            {toolBtn({ t: 'erase' }, 'Eraser', <span>✕</span>)}
                            <div className="tiny muted" style={{ marginTop: 8 }}>
                                Click a square to place. Right-click erases. Buildings and fields go in the base (top); defenders go on the battlefield (bottom).
                            </div>
                        </div>
                        <div className="base-grid" onContextMenu={e => e.preventDefault()}>
                            {Array.from({ length: TOTAL_ROWS }, (_, row) => (
                                <div key={row} className={`base-grid-row ${row === BASE_ROWS ? 'divider' : ''} ${row < BASE_ROWS ? 'in-base' : row === TOTAL_ROWS - 1 ? 'entry' : 'in-field'}`}>
                                    {Array.from({ length: FIELD_W }, (_, col) => {
                                        const b = base.buildings.find(o => o.col === col && o.row === row);
                                        const f = base.fields.find(o => o.col === col && o.row === row);
                                        const q = base.squads.find(o => o.col === col && o.row === row);
                                        return (
                                            <div key={col} className="cell" title={row === TOTAL_ROWS - 1 ? 'Your troops enter here' : `${col},${row}`}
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
                            <div>{base.squads.length} defender squads</div>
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
