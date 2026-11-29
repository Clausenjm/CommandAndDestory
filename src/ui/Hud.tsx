import { useStore } from './useStore';
import { DragGhost, setDropHandler, startDrag, useDrag } from './drag';
import {
    ATTACK_RANGE, BUILDINGS, BuildingKind, CAMP_BUILDINGS, CP_MAX, CampBuildingKind, Cost, FACTIONS,
    RES_INFO, Res, attackCost, buildingCost, campName,
} from '../game/data';
import { FIELD_W, WAVES, WAVE_DELAY, campLootLeft, generateCamp } from '../game/battle';
import { OBJECTIVES, SLOTS, artSetOf, capFor, economy, fmt, maxLevelFor, store, unitPower } from '../game/store';
import { UnitId, playerUnits, unitStats } from '../game/units';
import { DevPage } from './Dev';
import { buildOrder, buildingArt, levelFactor } from '../game/buildings';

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
    const { view, armyOpen, devOpen } = st.ui;
    return (
        <div className="hud">
            {(view === 'base' || view === 'world') && <TopBar />}
            {view === 'base' && !armyOpen && <BuildBar />}
            {(view === 'base' || view === 'world') && !armyOpen && <SidePanel />}
            {view === 'base' && !armyOpen && <Tooltip />}
            {view === 'world' && !armyOpen && <WorldHint />}
            {armyOpen && (view === 'base' || view === 'world') && <ArmyScreen />}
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
                <button className={`btn ${store.ui.view === 'base' && !store.ui.armyOpen ? 'active' : ''}`}
                    onClick={() => store.setUi({ view: 'base', selectedCamp: null, armyOpen: false })}>Base</button>
                <button className={`btn ${store.ui.armyOpen ? 'active' : ''}`}
                    onClick={() => store.setUi({ armyOpen: !store.ui.armyOpen, buildKind: null })}>Army</button>
                <button className={`btn ${store.ui.view === 'world' && !store.ui.armyOpen ? 'active' : ''}`}
                    onClick={() => store.setUi({ view: 'world', buildKind: null, selected: null, armyOpen: false })}>World</button>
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
                {def.storage?.crystal ? <div>Crystal storage: <b>{fmt(e.capCrystal)}</b> (this: +{fmt(def.storage.crystal * levelFactor(b.kind, b.level))})</div> : null}
                {def.storage?.power ? <div>Power storage: <b>{fmt(e.capPower)}</b> (this: +{fmt(def.storage.power * levelFactor(b.kind, b.level))})</div> : null}
                <div className="muted small">Health {fmt(def.health * levelFactor(b.kind, b.level))} · max level {def.maxLevel}</div>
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

function SquadChip({ slot }: { slot: number }) {
    const q = store.state!.formation[slot]!;
    const u = unitStats(q.kind);
    return (
        <div className="squad" title={`${u.name} · ${Math.round(q.hp * 100)}% health\nDrag (or click, then click a spot) to move · Right-click to dismiss`}
            onPointerDown={e => startDrag(e, DRAG_MOVE + slot, u.name, u.portrait)}
            onContextMenu={e => { e.preventDefault(); if (confirm(`Dismiss this ${u.name}? (no refund)`)) store.dismissSquad(slot); }}>
            {u.portrait ? <img src={u.portrait} alt="" draggable={false} /> : <span className="squad-glyph">✦</span>}
            <span className="squad-count">{u.squadSize}</span>
            <span className="squad-hp"><span style={{ width: `${q.hp * 100}%`, background: q.hp > 0.5 ? '#5ee06a' : q.hp > 0.25 ? '#ffd84a' : '#ff5050' }} /></span>
        </div>
    );
}

setDropHandler((slot, data) => {
    if (data.startsWith(DRAG_RECRUIT)) store.recruit(data.slice(DRAG_RECRUIT.length) as UnitId, slot);
    else if (data.startsWith(DRAG_MOVE)) store.moveSquad(Number(data.slice(DRAG_MOVE.length)), slot);
});

function FormationGrid({ compact = false }: { compact?: boolean }) {
    const s = store.state!;
    const drag = useDrag();
    return (
        <div className={`formation ${compact ? 'compact' : ''} ${drag ? 'dragging' : ''}`}>
            {Array.from({ length: WAVES }, (_, w) => (
                <div key={w} className="wave-row">
                    <div className="wave-label">
                        <b>Wave {w + 1}</b>
                        <span className="tiny muted">{w === 0 ? 'enters first' : `+${w * WAVE_DELAY} s`}</span>
                    </div>
                    {Array.from({ length: FIELD_W }, (_, c) => {
                        const slot = w * FIELD_W + c;
                        return (
                            <div key={c} data-slot={slot} className={`slot ${drag?.over === slot ? 'over' : ''}`}>
                                {s.formation[slot] ? <SquadChip slot={slot} /> : null}
                            </div>
                        );
                    })}
                </div>
            ))}
        </div>
    );
}

function RecruitBar() {
    const s = store.state!;
    const drag = useDrag();
    return (
        <div className="recruit-bar">
            {playerUnits(artSetOf(s)).map(id => {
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
                            HP {Math.round(u.health * unitPower(s, id))} · DMG {Math.round(u.damage * unitPower(s, id))} · Ammo {u.ammo}
                        </div>
                        {locked ? <div className="tiny muted">{why}</div> : <CostView cost={u.cost} />}
                    </div>
                );
            })}
            <div className="recruit-help tiny muted">
                Drag a unit onto an empty spot to recruit it<br />(or click it, then click a spot).<br />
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
            <FormationGrid />
            <RecruitBar />
            <div className="tiny muted">Damaged squads heal over time. Wave 1 enters the battlefield first; each later wave follows {WAVE_DELAY} seconds after the one before.</div>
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
                <li>Set up your waves in the Army screen. Columns are lanes: squads stay in their column all battle and can only shoot into it and the two columns beside it. Axiom defenders hold their ground.</li>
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
    const counts: Partial<Record<CampBuildingKind, number>> = {};
    layout.buildings.forEach(b => (counts[b.kind] = (counts[b.kind] ?? 0) + 1));
    const dist = Math.hypot(camp.x - s.home.x, camp.y - s.home.y);
    const why = store.attackBlockReason(camp.id, false);
    return (
        <div className="pad">
            <div className="h2">{campName(camp.level)} <span className="lvl">Lv {camp.level}</span></div>
            <div className="small muted">Distance {dist.toFixed(1)} (range {ATTACK_RANGE}) · Position {camp.x}:{camp.y}</div>
            <div className="h3">Defenders</div>
            <div className="small">{Object.entries(layout.squads.reduce<Record<string, number>>((m, q) => ((m[q.kind] = (m[q.kind] ?? 0) + 1), m), {}))
                    .map(([k, n]) => <div key={k}>{unitStats(k).name} × {n}</div>)}
                {!layout.squads.length && <div className="muted">None left</div>}
                {layout.squads.length < full.squads.length && <span className="muted"> ({full.squads.length - layout.squads.length} killed)</span>}</div>
            <div className="h3">Buildings {camp.damage && <span className="small muted">({layout.buildings.length} of {full.buildings.length} standing)</span>}</div>
            <div className="small">
                {(Object.keys(counts) as CampBuildingKind[]).map(k => <div key={k}>{CAMP_BUILDINGS[k].name} × {counts[k]}</div>)}
            </div>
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
                <FormationGrid compact />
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
