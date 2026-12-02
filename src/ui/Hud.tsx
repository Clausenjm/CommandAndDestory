import { useStore } from './useStore';
import { DragGhost, setDropHandler, startDrag, useDrag } from './drag';
import {
    ATTACK_RANGE, BUILDINGS, BuildingKind, CAMP_BUILDINGS, CP_MAX, CampBuildingKind, Cost, FACTIONS,
    RES_INFO, Res, attackCost, buildingCost, campName,
} from '../game/data';
import { FIELD_W, HQ_KIND, WAVES, WAVE_DELAY, campLootLeft, generateCamp, laneStart, maxLaneStart, tileIndex } from '../game/battle';
import { DEF_ROWS, DEF_SLOTS, OBJECTIVES, SLOTS, SquadPlace, artSetOf, capFor, economy, fmt, maxLevelFor, squadLevel, squadStats, store } from '../game/store';
import { LEVEL_STATS, UnitId, armyUnits, defenceGridUnits, isDefence, unitStats, unitStatsAt, unitUpgradeCost } from '../game/units';
import { DevPage } from './Dev';
import { buildOrder, buildingArt, buildingStats } from '../game/buildings';

const RES_KEYS: Res[] = ['verdite', 'azurite', 'power', 'credits'];

function Gem({ r }: { r: Res }) {
    const icon = RES_INFO[r].icon;
    if (icon) return <img className="gem-img" src={icon} alt={RES_INFO[r].name} title={RES_INFO[r].name} draggable={false} />;
    return <span className={`gem gem-${r}`} style={{ background: RES_INFO[r].color, color: RES_INFO[r].color }} title={RES_INFO[r].name} />;
}

function CostView({ cost, check = true }: { cost: Cost; check?: boolean }) {
    const s = store.state!;
    return (
        <span className="cost">
            {(Object.keys(cost) as Res[]).filter(k => cost[k]).map(k => (
                <span key={k} className={check && s.res[k] < (cost[k] ?? 0) ? 'short' : ''}>
                    <Gem r={k} />{fmt(cost[k]!)}
                </span>
            ))}
        </span>
    );
}

export function Hud() {
    const st = useStore();
    const { view, armyOpen, defenceOpen, devOpen } = st.ui;
    const page = armyOpen || defenceOpen; // a full page is open over the map
    return (
        <div className="hud">
            {(view === 'base' || view === 'world') && <TopBar />}
            {view === 'base' && !page && <BuildBar />}
            {(view === 'base' || view === 'world') && !page && <SidePanel />}
            {view === 'base' && !page && <Tooltip />}
            {view === 'world' && !page && <WorldHint />}
            {armyOpen && (view === 'base' || view === 'world') && <ArmyScreen />}
            {defenceOpen && !armyOpen && (view === 'base' || view === 'world') && <DefenceScreen />}
            {view === 'prep' && <PrepOverlay />}
            {view === 'battle' && <BattleOverlay />}
            {devOpen && <DevPage />}
            <Toasts />
            <DragGhost />
        </div>
    );
}

function TopBar() {
    const s = store.state!;
    const e = economy(s);
    const f = FACTIONS[s.faction];
    return (
        <div className="topbar panel">
            <div className="commander" style={{ color: f.color }}>
                <div className="cmd-name">{s.name}</div>
                <div className="cmd-sub">{f.name} · Base Lv {e.baseLevel.toFixed(1)}</div>
            </div>
            <div className="res-row">
                {RES_KEYS.map(k => {
                    const cap = capFor(e, k);
                    const full = s.res[k] >= cap;
                    return (
                        <div key={k} className={`res ${full ? 'full' : ''}`} title={`${RES_INFO[k].name}${full ? ' – storage full!' : ''}`}>
                            <Gem r={k} />
                            <span className="res-val">{fmt(s.res[k])}</span>
                            {cap !== Infinity && <span className="res-cap">/ {fmt(cap)}</span>}
                            <span className="res-rate">+{fmt(e.rates[k] * 60)}/m</span>
                        </div>
                    );
                })}
                <div className="res" title="Command Points – spent to launch attacks, regenerate over time">
                    <span className="cp-icon">⚑</span>
                    <span className="res-val">{Math.floor(s.cp)}</span>
                    <span className="res-cap">/ {CP_MAX}</span>
                </div>
            </div>
            <div className="view-tabs">
                <button className={`btn ${store.ui.view === 'base' && !store.ui.armyOpen && !store.ui.defenceOpen ? 'active' : ''}`}
                    onClick={() => store.setUi({ view: 'base', selectedCamp: null, armyOpen: false, defenceOpen: false })}>Base</button>
                <button className={`btn ${store.ui.defenceOpen ? 'active' : ''}`} title="Place defence units and defence buildings in front of your base"
                    onClick={() => store.setUi({ defenceOpen: !store.ui.defenceOpen, armyOpen: false, buildKind: null })}>Defence</button>
                <button className={`btn ${store.ui.armyOpen ? 'active' : ''}`}
                    onClick={() => store.setUi({ armyOpen: !store.ui.armyOpen, defenceOpen: false, buildKind: null })}>Army</button>
                <button className={`btn ${store.ui.view === 'world' && !store.ui.armyOpen && !store.ui.defenceOpen ? 'active' : ''}`}
                    onClick={() => store.setUi({ view: 'world', buildKind: null, selected: null, armyOpen: false, defenceOpen: false })}>World</button>
                <button className={`btn dev-btn ${store.ui.devOpen ? 'active' : ''}`} title="Dev tools: add and edit units, sprites and enemy bases"
                    onClick={() => store.setUi({ devOpen: !store.ui.devOpen })}>Dev</button>
                <button className="btn ghost" title="Delete save and start over"
                    onClick={() => { if (confirm('Abandon this base and start a new game?')) store.reset(); }}>⟲</button>
            </div>
        </div>
    );
}

function BuildBar() {
    const ui = store.ui;
    const e = economy(store.state!);
    return (
        <div className="buildbar panel">
            <div className="buildbar-head">
                <span>Construct</span>
                <span className="muted">Slots {e.slotsUsed}/{e.slotsMax}</span>
                {ui.buildKind && <span className="hint">Click a highlighted tile to place · Right-click / Esc to cancel</span>}
            </div>
            <div className="build-cards">
                {buildOrder(artSetOf(store.state!)).map(k => {
                    const lock = store.buildLockReason(k);
                    const hardLock = store.requirementMissing(k);
                    return (
                        <button key={k} title={lock ?? BUILDINGS[k].desc}
                            className={`build-card ${ui.buildKind === k ? 'chosen' : ''} ${lock ? 'locked' : ''}`}
                            onClick={() => store.setUi({ buildKind: ui.buildKind === k ? null : k, selected: null })}>
                            <div className="bc-name">{BUILDINGS[k].name}</div>
                            <BuildingIcon kind={k} />
                            {hardLock ? <div className="bc-lock">{hardLock.replace('Requires ', '')}</div> : <CostView cost={buildingCost(k, 1)} />}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

/** Build-bar picture from buildings.json (the faction's own icon, else the default one); else a text glyph. */
const GLYPHS: Record<string, string> = {
    hub: '✪', extractor: '⛏', generator: 'ϟ', refinery: '¢', vault: '⬢', battery: '▮▮', barracks: '⚔', vehiclebay: '⛟',
};
function BuildingIcon({ kind }: { kind: BuildingKind }) {
    const img = buildingArt(kind, artSetOf(store.state!)).icon;
    const c = BUILDINGS[kind]?.color ?? '#8fa3b8';
    if (img) return <img className="bc-icon bc-icon-img" src={img} alt="" draggable={false} />;
    return <div className="bc-icon" style={{ color: c }}>{GLYPHS[kind] ?? '▣'}</div>;
}

function SidePanel() {
    const ui = store.ui;
    const tabs: [typeof ui.panel, string][] = [['info', 'Info'], ['goals', 'Goals']];
    const panel = ui.panel === 'army' ? 'info' : ui.panel;
    return (
        <div className="sidepanel panel">
            <div className="tabs">
                {tabs.map(([k, label]) => (
                    <button key={k} className={`tab ${panel === k ? 'active' : ''}`} onClick={() => store.setUi({ panel: k })}>{label}</button>
                ))}
            </div>
            <div className="panel-body">
                {panel === 'info' && (ui.view === 'world' ? <CampInfo /> : <BuildingInfo />)}
                {panel === 'goals' && <GoalsPanel />}
            </div>
        </div>
    );
}

function BuildingInfo() {
    const s = store.state!;
    const sel = store.ui.selected;
    const b = sel && s.grid[sel.r][sel.c].b;
    if (!sel || !b) {
        return <div className="muted pad">Select a building in your base to see its details, or pick a structure from the Construct bar below.</div>;
    }
    const def = BUILDINGS[b.kind];
    if (!def) return <div className="muted pad">Unknown building “{b.kind}” (deleted in Dev). You can still demolish it.
        <button className="btn danger wide" onClick={() => store.sell(sel.r, sel.c)}>Demolish</button></div>;
    const e = economy(s);
    const te = e.tiles.find(t => t.r === sel.r && t.c === sel.c);
    const why = store.upgradeBlockReason(sel.r, sel.c);
    const max = maxLevelFor(s, b.kind);
    const bs = buildingStats(b.kind, b.level);
    return (
        <div className="pad">
            <div className="h2">{def.name} <span className="lvl">Lv {b.level}</span></div>
            <div className="muted small">{def.desc}</div>
            <div className="stats">
                {te?.res && <div>Produces <Gem r={te.res} /> <b>{fmt(te.rate * 60)}</b> {RES_INFO[te.res].name}/min</div>}
                {te && te.bonusPct > 0 && <div className="good">Adjacency bonus +{te.bonusPct}%</div>}
                {def.core && <>
                    <div>Build slots: <b>{e.slotsUsed}/{e.slotsMax}</b></div>
                    <div>Other buildings can reach level <b>{b.level + 2}</b></div>
                </>}
                {bs.crystal ? <div>Crystal storage: <b>{fmt(e.capCrystal)}</b> (this: +{fmt(bs.crystal)})</div> : null}
                {bs.power ? <div>Power storage: <b>{fmt(e.capPower)}</b> (this: +{fmt(bs.power)})</div> : null}
                <div className="muted small">Health {fmt(bs.health)} · max level {def.maxLevel}</div>
                {(def.supply || def.trains) && <>
                    <div>Army supply: <b>{e.supplyUsed}/{e.supplyMax}</b></div>
                    <button className="btn wide" onClick={() => store.setUi({ armyOpen: true })}>Open Army</button>
                </>}
            </div>
            {b.level < max || !def.core ? (
                <div className="upgrade-box">
                    <div className="small">Upgrade to Lv {b.level + 1}</div>
                    <CostView cost={buildingCost(b.kind, b.level + 1)} />
                    <button className="btn primary wide" disabled={!!why} onClick={() => store.upgrade(sel.r, sel.c)}>
                        {why ?? 'Upgrade'}
                    </button>
                </div>
            ) : <div className="muted">Max level reached.</div>}
            {!def.core && (
                <button className="btn danger wide" onClick={() => { if (confirm(`Demolish ${def.name}? You get 50% of its last upgrade cost back.`)) store.sell(sel.r, sel.c); }}>
                    Demolish
                </button>
            )}
        </div>
    );
}

// ---------------------------------------------------------------- army: formation grid + recruiting
const DRAG_RECRUIT = 'recruit:', DRAG_MOVE = 'move:';
const DRAG_DPLACE = 'dplace:', DRAG_DMOVE = 'dmove:';
/** Defence grid slots use data-slot numbers from here, so they never mix with army slots. */
const DEF_SLOT_BASE = 1000;

function SquadChip({ slot }: { slot: number }) {
    const q = store.state!.formation[slot]!;
    const u = unitStats(q.kind);
    const sel = store.ui.squadSel;
    return (
        <div className={`squad ${sel?.place === 'army' && sel.id === q.id ? 'selected' : ''}`}
            title={`${u.name} · level ${squadLevel(q)} · ${Math.round(q.hp * 100)}% health\nClick to see and upgrade it · Drag to move · Right-click to dismiss`}
            onPointerDown={e => startDrag(e, DRAG_MOVE + slot, u.name, u.portrait, () => selectSquad('army', q.id))}
            onContextMenu={e => { e.preventDefault(); if (confirm(`Dismiss this ${u.name}? (no refund)`)) store.dismissSquad(slot); }}>
            {u.portrait ? <img src={u.portrait} alt="" draggable={false} /> : <span className="squad-glyph">✦</span>}
            <span className="squad-count">{u.squadSize}</span>
            <span className="squad-lvl">{squadLevel(q)}</span>
            <span className="squad-hp"><span style={{ width: `${q.hp * 100}%`, background: q.hp > 0.5 ? '#5ee06a' : q.hp > 0.25 ? '#ffd84a' : '#ff5050' }} /></span>
        </div>
    );
}

setDropHandler((slot, data) => {
    if (slot >= DEF_SLOT_BASE) {
        const d = slot - DEF_SLOT_BASE;
        if (data.startsWith(DRAG_DPLACE)) store.placeDefence(data.slice(DRAG_DPLACE.length) as UnitId, d);
        else if (data.startsWith(DRAG_DMOVE)) store.moveDefence(Number(data.slice(DRAG_DMOVE.length)), d);
        return;
    }
    if (data.startsWith(DRAG_RECRUIT)) store.recruit(data.slice(DRAG_RECRUIT.length) as UnitId, slot);
    else if (data.startsWith(DRAG_MOVE)) store.moveSquad(Number(data.slice(DRAG_MOVE.length)), slot);
});

/** `lanes`: in attack setup, how many columns the target base has (narrow: its middle ones are lanes; wide: you pick 9). */
function FormationGrid({ compact = false, lanes = FIELD_W }: { compact?: boolean; lanes?: number }) {
    const s = store.state!;
    const drag = useDrag();
    const first = laneStart(lanes, store.ui.attackStart);
    const noLane = (c: number) => c + first < 0 || c + first >= lanes;
    return (
        <div className={`formation ${compact ? 'compact' : ''} ${drag ? 'dragging' : ''}`}>
            {lanes < FIELD_W && <div className="tiny warn">This base is only {lanes} columns wide: squads in the dimmed columns stay home.</div>}
            {lanes > FIELD_W && <AttackPosition cols={lanes} />}
            {Array.from({ length: WAVES }, (_, w) => (
                <div key={w} className="wave-row">
                    <div className="wave-label">
                        <b>Wave {w + 1}</b>
                        <span className="tiny muted">{w === 0 ? 'enters first' : `+${w * WAVE_DELAY} s`}</span>
                    </div>
                    {Array.from({ length: FIELD_W }, (_, c) => {
                        const slot = w * FIELD_W + c;
                        return (
                            <div key={c} data-slot={slot} title={noLane(c) ? 'No lane here for this base' : undefined}
                                className={`slot ${drag?.over === slot ? 'over' : ''} ${noLane(c) ? 'no-lane' : ''}`}>
                                {s.formation[slot] ? <SquadChip slot={slot} /> : null}
                            </div>
                        );
                    })}
                </div>
            ))}
        </div>
    );
}

/** Wide bases: pick which 9 of its columns your waves attack down. */
function AttackPosition({ cols }: { cols: number }) {
    const max = maxLaneStart(cols);
    const first = laneStart(cols, store.ui.attackStart);
    const set = (v: number) => store.setUi({ attackStart: Math.max(0, Math.min(max, v)) });
    return (
        <div className="attack-pos">
            <span className="tiny"><b>Wide base ({cols} columns).</b> You attack down columns <b>{first + 1}–{first + FIELD_W}</b>:</span>
            <button className="btn mini" disabled={first <= 0} onClick={() => set(first - 1)}>◀</button>
            <input type="range" min={0} max={max} value={first} onChange={e => set(Number(e.target.value))} />
            <button className="btn mini" disabled={first >= max} onClick={() => set(first + 1)}>▶</button>
            <span className="tiny muted">Shift + scroll or drag the map sideways to look around.</span>
        </div>
    );
}

function selectSquad(place: SquadPlace, id: number) {
    const cur = store.ui.squadSel;
    store.setUi({ squadSel: cur?.place === place && cur.id === id ? null : { place, id } });
}

const STAT_NAME: Record<string, string> = { health: 'HP', damage: 'DMG', range: 'Range', armor: 'Armor', fireRate: 'Rate', ammo: 'Ammo', moveSpeed: 'Speed', sight: 'Sight', shotReveal: 'Shot reveal' };

/** The selected placed squad: its level, stats and an Upgrade button (only this squad gets stronger). */
function SquadPanel({ place }: { place: SquadPlace }) {
    const s = store.state!;
    const sel = store.ui.squadSel;
    const list = place === 'army' ? s.formation : s.defence;
    const slot = sel?.place === place ? list.findIndex(q => q?.id === sel.id) : -1;
    const q = slot >= 0 ? list[slot] : null;
    if (!q) return <div className="squad-panel tiny muted">Click a placed {place === 'army' ? 'squad' : 'piece'} to see its level and upgrade it.
        Each one is upgraded on its own and starts at level 1.</div>;
    const u = unitStats(q.kind);
    const lvl = squadLevel(q);
    const max = lvl >= u.maxLevel;
    const why = store.squadUpgradeBlockReason(place, slot);
    const cost = max ? {} : unitUpgradeCost(q.kind, lvl + 1);
    const missing = max ? [] : store.unitUpgradeMissing(q.kind, lvl + 1);
    const now = squadStats(q), next = max ? now : unitStatsAt(q.kind, lvl + 1);
    const gain = LEVEL_STATS.filter(k => next[k] !== now[k]).map(k => `${STAT_NAME[k]} ${now[k]} → ${next[k]}`).join(', ') || 'no stat changes';
    return (
        <div className="squad-panel" onPointerDown={e => e.stopPropagation()}>
            <div className="squad-panel-head">
                {u.portrait && <img src={u.portrait} alt="" />}
                <b className="small">{u.name}</b>
                <span className="unit-lvl">Lv {lvl}<span className="muted">/{u.maxLevel}</span></span>
                <button className="btn mini ghost x" title="Close" onClick={() => store.setUi({ squadSel: null })}>✕</button>
            </div>
            <div className="tiny">HP {now.health}{now.damage > 0 ? ` · DMG ${now.damage} · Range ${now.range} · Ammo ${now.ammo}` : ''} · {Math.round(q.hp * 100)}% health</div>
            {max ? <div className="tiny good">Max level</div> : <>
                <div className="tiny muted">Level {lvl + 1}: {gain}</div>
                <CostView cost={cost} />
                {missing.map(m => <div key={m.building} className="tiny warn">Needs {BUILDINGS[m.building]?.name ?? m.building} Lv {m.level}</div>)}
                <button className="btn primary" disabled={!!why} title={why ?? ''} onClick={() => store.upgradeSquad(place, slot)}>
                    {why && why !== 'Not enough resources' ? why : `▲ Upgrade to level ${lvl + 1}`}</button>
            </>}
        </div>
    );
}

function RecruitBar() {
    const s = store.state!;
    const drag = useDrag();
    return (
        <div className="recruit-bar">
            {armyUnits(artSetOf(s)).map(id => {
                const u = unitStats(id);
                const why = store.recruitBlockReason(id);
                const locked = !!why && why.startsWith('Requires');
                return (
                    <div key={id} className={`recruit-card ${why ? 'locked' : ''} ${drag?.data === DRAG_RECRUIT + id ? 'picked' : ''}`}
                        title={why ?? `${u.desc}\nDrag onto an empty spot in a wave (or click, then click a spot) to recruit.`}
                        onPointerDown={e => { if (!why) startDrag(e, DRAG_RECRUIT + id, u.name, u.portrait); }}>
                        <div className="rc-name">{u.name}</div>
                        {u.portrait ? <img src={u.portrait} alt="" draggable={false} /> : <div className="squad-glyph">✦</div>}
                        <div className="rc-stats tiny">
                            HP {u.health} · DMG {u.damage} · Range {u.range} · Ammo {u.ammo}
                        </div>
                        {locked ? <div className="tiny muted">{why}</div> : <CostView cost={u.cost} />}
                    </div>
                );
            })}
            <div className="recruit-help tiny muted">
                Drag a unit onto an empty spot to recruit it<br />(or click it, then click a spot).<br />
                New squads start at level 1: click one<br />to upgrade it.<br />
                Drag squads between spots to rearrange.<br />
                Right-click a squad to dismiss it.<br />
                Each column is a lane on the battlefield.
            </div>
        </div>
    );
}

function ArmyScreen() {
    const s = store.state!;
    const e = economy(s);
    const repair = store.repairCost();
    const count = s.formation.filter(Boolean).length;
    return (
        <div className="army-screen panel">
            <div className="army-head">
                <div className="h2" style={{ margin: 0 }}>Army <span className="lvl">Supply {e.supplyUsed}/{e.supplyMax} · {count}/{SLOTS} squads</span></div>
                <div className="army-actions">
                    {repair > 0 && <button className="btn" onClick={() => store.repairAll()}>Repair all (<Gem r="credits" />{fmt(repair)})</button>}
                    <button className="btn" title="Edit units, sprites and bases" onClick={() => store.setUi({ devOpen: true })}>Dev</button>
                    <button className="btn" onClick={() => store.setUi({ armyOpen: false })}>Close</button>
                </div>
            </div>
            {e.supplyMax === 0 && <div className="warn small">Build Barracks to recruit troops.</div>}
            <div className="grid-and-sel">
                <FormationGrid />
                <SquadPanel place="army" />
            </div>
            <RecruitBar />
            <div className="tiny muted">Damaged squads heal over time. Wave 1 enters the battlefield first; each later wave follows {WAVE_DELAY} seconds after the one before.</div>
        </div>
    );
}

// ---------------------------------------------------------------- defence: grid in front of the base
function DefenceChip({ slot }: { slot: number }) {
    const q = store.state!.defence[slot]!;
    const u = unitStats(q.kind);
    const building = isDefence(q.kind);
    const sel = store.ui.squadSel;
    return (
        <div className={`squad ${building ? 'is-building' : ''} ${sel?.place === 'defence' && sel.id === q.id ? 'selected' : ''}`}
            title={`${u.name} · level ${squadLevel(q)} · ${Math.round(q.hp * 100)}% health\nClick to see and upgrade it · Drag to move · Right-click to remove${building ? ' (half the cost back)' : ''}`}
            onPointerDown={e => startDrag(e, DRAG_DMOVE + slot, u.name, u.portrait, () => selectSquad('defence', q.id))}
            onContextMenu={e => { e.preventDefault(); if (confirm(`Remove this ${u.name}?${building ? ' You get half its cost back.' : ' (no refund)'}`)) store.removeDefence(slot); }}>
            {u.portrait ? <img src={u.portrait} alt="" draggable={false} /> : <span className="squad-glyph">{building ? '▣' : '✦'}</span>}
            {!building && <span className="squad-count">{u.squadSize}</span>}
            <span className="squad-lvl">{squadLevel(q)}</span>
            <span className="squad-hp"><span style={{ width: `${q.hp * 100}%`, background: q.hp > 0.5 ? '#5ee06a' : q.hp > 0.25 ? '#ffd84a' : '#ff5050' }} /></span>
        </div>
    );
}

function DefenceScreen() {
    const s = store.state!;
    const drag = useDrag();
    const list = defenceGridUnits(artSetOf(s));
    const buildings = list.filter(isDefence), units = list.filter(id => !isDefence(id));
    const count = s.defence.filter(Boolean).length;
    const card = (id: UnitId) => {
        const u = unitStats(id);
        const why = store.defenceBlockReason(id);
        const locked = !!why && why.startsWith('Requires');
        return (
            <div key={id} className={`recruit-card ${why ? 'locked' : ''} ${drag?.data === DRAG_DPLACE + id ? 'picked' : ''}`}
                title={why ?? `${u.desc}\nDrag onto an empty spot in the defence grid (or click, then click a spot).`}
                onPointerDown={e => { if (!why) startDrag(e, DRAG_DPLACE + id, u.name, u.portrait); }}>
                <div className="rc-name">{u.name}</div>
                {u.portrait ? <img src={u.portrait} alt="" draggable={false} /> : <div className="squad-glyph">{isDefence(id) ? '▣' : '✦'}</div>}
                <div className="rc-stats tiny">HP {u.health}{u.damage > 0 ? ` · DMG ${u.damage} · Range ${u.range}` : ' · blocks'}</div>
                {locked ? <div className="tiny muted">{why}</div> : <CostView cost={u.cost} />}
            </div>
        );
    };
    return (
        <div className="army-screen panel defence-screen">
            <div className="army-head">
                <div className="h2" style={{ margin: 0 }}>Defence <span className="lvl">{count}/{DEF_SLOTS} spots used</span></div>
                <div className="army-actions">
                    <button className="btn" title="Edit units, defence buildings and bases" onClick={() => store.setUi({ devOpen: true })}>Dev</button>
                    <button className="btn" onClick={() => store.setUi({ defenceOpen: false })}>Close</button>
                </div>
            </div>
            <div className="defence-base-strip tiny">▲ Your base</div>
            <div className={`formation ${drag ? 'dragging' : ''}`}>
                {Array.from({ length: DEF_ROWS }, (_, r) => (
                    <div key={r} className="wave-row">
                        <div className="wave-label">
                            <b>Row {r + 1}</b>
                            <span className="tiny muted">{r === 0 ? 'next to your base' : r === DEF_ROWS - 1 ? 'front line' : ''}</span>
                        </div>
                        {Array.from({ length: FIELD_W }, (_, c) => {
                            const slot = r * FIELD_W + c, key = DEF_SLOT_BASE + slot;
                            return (
                                <div key={c} data-slot={key} className={`slot ${drag?.over === key ? 'over' : ''}`}>
                                    {s.defence[slot] ? <DefenceChip slot={slot} /> : null}
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>
            <div className="tiny muted defence-front">▼ Attackers come from here</div>
            <SquadPanel place="defence" />
            <div className="h3">Defence buildings</div>
            <div className="recruit-bar">
                {buildings.map(card)}
                {!buildings.length && <div className="tiny muted">No defence buildings for your faction yet. Add them in Dev → Defences.</div>}
            </div>
            <div className="h3">Defence units</div>
            <div className="recruit-bar">
                {units.map(card)}
                {!units.length && <div className="tiny muted">No units are set to defend yet. In Dev → Units, set a unit's "Placed in" to Defence grid or Both.</div>}
            </div>
            <div className="tiny muted">Defence buildings can only go here, never in your base or your attack waves. Damaged pieces repair over time.</div>
        </div>
    );
}

// ---------------------------------------------------------------- goals / world
function GoalsPanel() {
    const s = store.state!;
    return (
        <div className="pad">
            <div className="h2">Field Orders</div>
            {OBJECTIVES.map((o, i) => {
                const state = i < s.objective ? 'done' : i === s.objective ? 'current' : 'future';
                return (
                    <div key={i} className={`goal ${state}`}>
                        <span className="goal-mark">{state === 'done' ? '✔' : state === 'current' ? '➤' : '•'}</span>
                        <div>
                            <div>{o.text}</div>
                            {state !== 'done' && <div className="tiny muted">Reward: <CostView cost={o.reward} check={false} /></div>}
                        </div>
                    </div>
                );
            })}
            {s.objective >= OBJECTIVES.length && <div className="good">All orders complete. Keep expanding and crush stronger outposts!</div>}
            <div className="h3">Record</div>
            <div className="small">Battles: {s.stats.battles} · Victories: {s.stats.victories}</div>
            <div className="h3">How to play</div>
            <ul className="small muted howto">
                <li>Extractors on <span style={{ color: RES_INFO.verdite.color }}>{RES_INFO.verdite.name}</span> / <span style={{ color: RES_INFO.azurite.color }}>{RES_INFO.azurite.name}</span> fields mine crystals.</li>
                <li>{RES_INFO.verdite.name} builds structures; {RES_INFO.azurite.name} + {RES_INFO.power.name} recruit units.</li>
                <li>Place buildings next to each other for adjacency bonuses.</li>
                <li>Set up your waves in the Army screen. Columns are lanes: squads stay in their column all battle and can shoot as many columns to each side as their range reaches (range 2.5 = 2 columns). Axiom defenders hold their ground.</li>
                <li>Bases keep their damage between attacks. Destroy everything to wipe one out.</li>
                <li>Troops carry limited ammo and fight worse as they take damage.</li>
                <li>Attacks cost Command Points (⚑) which refill over time.</li>
            </ul>
        </div>
    );
}

function CampInfo() {
    const s = store.state!;
    const camp = s.camps.find(c => c.id === store.ui.selectedCamp);
    if (!camp) return <div className="muted pad">Click an Axiom base on the map to scout it. Drag to pan, scroll to zoom.</div>;
    const layout = generateCamp(camp);
    const full = generateCamp({ ...camp, damage: undefined });
    // fog of war: only what you can see (or scouted before) is listed
    const seen = <T extends { col: number; row: number }>(o: T) => !layout.hidden.has(tileIndex(o.col, o.row));
    const hiddenCount = layout.buildings.filter(b => !seen(b)).length + layout.squads.filter(q => !seen(q)).length;
    const counts: Partial<Record<CampBuildingKind, number>> = {};
    layout.buildings.filter(seen).forEach(b => (counts[b.kind] = (counts[b.kind] ?? 0) + 1));
    const dist = Math.hypot(camp.x - s.home.x, camp.y - s.home.y);
    const why = store.attackBlockReason(camp.id, false);
    return (
        <div className="pad">
            <div className="h2">{campName(camp.level)} <span className="lvl">Lv {camp.level}</span></div>
            <div className="small muted">Distance {dist.toFixed(1)} (range {ATTACK_RANGE}) · Position {camp.x}:{camp.y}</div>
            <div className="h3">Defenders</div>
            {layout.cols < FIELD_W && <div className="small">Only <b>{layout.cols}</b> lanes wide</div>}
            {layout.cols > FIELD_W && <div className="small">Wide base: <b>{layout.cols}</b> columns (you choose which {FIELD_W} to attack)</div>}
            <div className="small">{Object.entries(layout.squads.filter(seen).reduce<Record<string, number>>((m, q) => ((m[q.kind] = (m[q.kind] ?? 0) + 1), m), {}))
                    .map(([k, n]) => <div key={k}>{unitStats(k).name} × {n}</div>)}
                {!layout.squads.length && <div className="muted">None left</div>}
                {layout.squads.length < full.squads.length && <span className="muted"> ({full.squads.length - layout.squads.length} killed)</span>}</div>
            <div className="h3">Buildings {camp.damage && <span className="small muted">({layout.buildings.length} of {full.buildings.length} standing)</span>}</div>
            <div className="small">
                {(Object.keys(counts) as CampBuildingKind[]).map(k => <div key={k}>{CAMP_BUILDINGS[k].name} × {counts[k]}</div>)}
            </div>
            {hiddenCount > 0 && <div className="small muted">☁ The battlefield is hidden in fog: {hiddenCount} enemy position{hiddenCount > 1 ? 's' : ''} show as red targets until your troops get close or shoot at them.</div>}
            {full.buildings.some(b => b.kind === HQ_KIND) && <div className="small">Destroy the <b>{CAMP_BUILDINGS[HQ_KIND].name}</b> and the whole base falls.</div>}
            <div className="h3">{camp.damage ? 'Loot left' : 'Full loot'}</div>
            <CostView cost={campLootLeft(layout)} check={false} />
            <div className="tiny muted">You get loot for every building you destroy. The base keeps its losses between
                attacks; destroy every building and defender to wipe it out.</div>
            <div className="upgrade-box">
                <div className="small">Attack cost: ⚑ {attackCost(camp.level)} Command Points</div>
                <button className="btn primary wide" disabled={!!why} onClick={() => store.prepareAttack(camp.id)}>{why ?? 'Plan attack'}</button>
            </div>
        </div>
    );
}

function Tooltip() {
    const ui = store.ui, s = store.state!;
    if (!ui.hover) return null;
    const t = s.grid[ui.hover.r][ui.hover.c];
    let body: React.ReactNode = null;
    if (ui.buildKind) {
        const why = store.buildBlockReason(ui.buildKind, ui.hover.r, ui.hover.c);
        body = <>
            <b>{BUILDINGS[ui.buildKind]?.name}</b>
            <div className={why ? 'bad' : 'good'}>{why ?? 'Click to build'}</div>
        </>;
    } else if (t.b) {
        const te = economy(s).tiles.find(x => x.r === ui.hover!.r && x.c === ui.hover!.c);
        body = <>
            <b>{BUILDINGS[t.b.kind]?.name ?? t.b.kind} · Lv {t.b.level}</b>
            {te?.res && <div><Gem r={te.res} /> {fmt(te.rate * 60)}/min {te.bonusPct > 0 && <span className="good">(+{te.bonusPct}%)</span>}</div>}
            <div className="tiny muted">Upgrade: <CostView cost={buildingCost(t.b.kind, t.b.level + 1)} /></div>
        </>;
    } else if (t.field) {
        body = <><b><Gem r={t.field} /> {RES_INFO[t.field].name} field</b><div className="tiny muted">Build an Extractor here</div></>;
    } else return null;
    return <div className="tooltip" style={{ left: ui.hover.sx + 16, top: ui.hover.sy + 16 }}>{body}</div>;
}

function WorldHint() {
    return <div className="world-hint panel">Drag to pan · Scroll to zoom · Click an Axiom base to scout & attack</div>;
}

// ---------------------------------------------------------------- attack setup + battle
function PrepOverlay() {
    const s = store.state!;
    const camp = s.camps.find(c => c.id === store.ui.prepCamp);
    if (!camp) return null;
    const why = store.attackBlockReason(camp.id);
    const back = () => store.setUi({ view: 'world', prepCamp: null, panel: 'info' });
    return (
        <>
            <div className="prep-top panel">
                <div>
                    <div className="h2" style={{ margin: 0 }}>Attack {campName(camp.level)} <span className="lvl">Lv {camp.level}</span></div>
                    <div className="tiny muted">Scroll or drag the map to see their base · Arrange your waves below</div>
                </div>
                <div className="prep-cp">⚑ {Math.floor(s.cp)} / {CP_MAX} · cost {attackCost(camp.level)}</div>
                <div className="army-actions">
                    <button className="btn" title="Edit units, sprites and bases" onClick={() => store.setUi({ devOpen: true })}>Dev</button>
                    <button className="btn" onClick={back}>Cancel</button>
                    <button className="btn primary" disabled={!!why} title={why ?? ''} onClick={() => store.attack(camp.id)}>{why ? 'Not ready' : 'Start attack'}</button>
                </div>
            </div>
            <div className="prep-bottom panel">
                <div className="grid-and-sel">
                    <FormationGrid compact lanes={generateCamp(camp).cols} />
                    <SquadPanel place="army" />
                </div>
                <RecruitBar />
            </div>
        </>
    );
}

function BattleOverlay() {
    const ui = store.ui;
    const b = ui.battle;
    if (!b) return null;
    const squads = Object.values(b.squadHp);
    const lost = squads.filter(h => h <= 0).length;
    return (
        <>
            <div className="battle-bar panel">
                <div className="h2">Assault on {campName(b.campLevel)} Lv {b.campLevel}</div>
                <div className="battle-controls">
                    {[1, 2, 4].map(sp => (
                        <button key={sp} className={`btn ${ui.battleSpeed === sp ? 'active' : ''}`} onClick={() => store.setUi({ battleSpeed: sp })}>{sp}×</button>
                    ))}
                    <button className={`btn ${ui.battleFollow ? 'active' : ''}`} title="Camera follows your front line"
                        onClick={() => store.setUi({ battleFollow: !ui.battleFollow })}>Follow</button>
                    <button className="btn" onClick={() => store.setUi({ battleSkip: true })}>Skip</button>
                </div>
            </div>
            {ui.battleDone && (
                <div className="modal-back">
                    <div className={`modal panel ${b.victory ? 'win' : 'lose'}`}>
                        <div className="modal-title">{b.victory ? 'BASE DESTROYED' : 'RETREAT'}</div>
                        <div>Base destroyed: <b>{b.destroyedPct}%</b></div>
                        {!b.victory && <div className="small muted">The damage stays. Attack again to finish the job.</div>}
                        <div className="h3">Loot recovered</div>
                        {Object.keys(b.loot).length ? <CostView cost={b.loot} check={false} /> : <div className="muted">Nothing</div>}
                        <div className="small muted" style={{ marginTop: 8 }}>
                            {lost > 0 ? `${lost} of ${squads.length} squad(s) wiped out – they recover over time.` : 'All squads survived.'}
                        </div>
                        <div className="modal-actions">
                            <button className="btn primary" onClick={() => store.setUi({ view: 'world', battle: null, battleDone: false, panel: 'info' })}>Back to World</button>
                            <button className="btn" onClick={() => store.setUi({ view: 'base', battle: null, battleDone: false, armyOpen: true })}>Return to Army</button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}

// ---------------------------------------------------------------- unit stat editor
function Toasts() {
    return (
        <div className="toasts">
            {store.ui.toasts.map(t => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
        </div>
    );
}
