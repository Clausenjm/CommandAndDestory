import { GameObjects, Scene } from 'phaser';
import { CAMP_BUILDINGS, FACTIONS, RES_INFO } from '../data';
import {
    BASE_ROWS, BattleResult, CampLayout, DEPLOY_Y, FIELD_W, STRIDE, TOTAL_ROWS, generateCamp,
} from '../battle';
import { store } from '../store';
import { DirAnimator, DirName, SpriteLayer, UnitId, dirsWith, layerArtKey, pickDir, turnFrameIndex, unitStats } from '../units';
import { drawCampBuilding, drawCrystals, drawSoldier } from '../draw';
import { BASE_BG, artFor, fitSprite, frameShift, makeSprite, playAnim } from '../sprites';

/** Height of the React panel at the bottom (formation grid in prep, controls in battle). */
const PREP_PANEL = 250;
const TOP_BAR = 64;
/** Where each soldier stands inside its squad, in tiles. */
const SOLDIER_OFFSETS = [[0, -0.2], [-0.25, -0.02], [0.25, -0.02], [-0.13, 0.2], [0.13, 0.2], [0, 0.04], [-0.32, 0.22], [0.32, 0.22]];

interface LayerView { spr: GameObjects.Sprite; def: SpriteLayer; angle: number; dirs?: DirAnimator; aimDirs: DirName[] } // angle: turn from facing forward (radians)
interface SquadView {
    ent: number; // entity index (battle) or -1 (prep)
    kind: UnitId;
    side: 'att' | 'def';
    soldiers: { spr: GameObjects.Sprite | null; layers: LayerView[]; dead: number }[]; // dead = seconds since death (0 = alive)
    aimEnt: number; // entity it last shot at
    aimT: number; // battle time of that shot
    fireDirs: DirName[]; // body has shoot-by-direction animations for these
}
const SOLDIER_SIZE = 0.55; // of a tile
const AIM_HOLD = 1.5; // seconds a turret keeps pointing at its last target

export class BattleScene extends Scene {
    private back!: GameObjects.Graphics; // backdrop + area tints
    private g!: GameObjects.Graphics; // fallback shapes
    private top!: GameObjects.Graphics; // hp bars, shots, explosions
    private bgs: GameObjects.Image[] = [];
    private statics: GameObjects.GameObject[] = []; // field sprites, labels
    private buildingSprites: (GameObjects.Sprite | null)[] = [];
    private squads: SquadView[] = [];
    private key = '';
    private layout: CampLayout | null = null;
    private ts = 48;
    private ox = 0;
    private time0 = 0;
    private lastFrame = -1;
    private booms: { x: number; y: number; t: number; big: boolean }[] = [];
    private dragging = false;
    private t = 0;

    constructor() { super('Battle'); }

    create() {
        this.back = this.add.graphics().setDepth(-3);
        this.g = this.add.graphics().setDepth(1);
        this.top = this.add.graphics().setDepth(50);
        this.key = '';
        this.input.on('wheel', (_p: unknown, _o: unknown, _dx: number, dy: number) => this.scrollBy(dy * 0.8));
        this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
            if (!p.isDown) return;
            this.dragging = true;
            this.scrollBy(-(p.y - p.prevPosition.y));
        });
        this.input.on('pointerup', () => { this.dragging = false; });
        this.scale.on('resize', this.onResize, this);
        this.events.once('shutdown', () => {
            this.clear();
            this.scale.off('resize', this.onResize, this);
        });
    }

    private onResize() { this.key = ''; }

    private scrollBy(dy: number) {
        if (store.ui.battleFollow && store.ui.view === 'battle') store.setUi({ battleFollow: false });
        this.setScroll(this.cameras.main.scrollY + dy);
    }
    private bottomPad() { return store.ui.view === 'prep' ? PREP_PANEL : 20; }
    private setScroll(y: number) {
        const H = this.scale.height;
        const min = -TOP_BAR - 30;
        const max = TOTAL_ROWS * this.ts + 30 - (H - this.bottomPad());
        this.cameras.main.scrollY = Math.max(min, Math.min(Math.max(min, max), y));
    }

    private clear() {
        this.statics.forEach(o => o.destroy());
        this.statics = [];
        this.bgs.forEach(b => b.destroy());
        this.bgs = [];
        this.buildingSprites.forEach(s => s?.destroy());
        this.buildingSprites = [];
        this.squads.forEach(q => q.soldiers.forEach(s => { s.spr?.destroy(); s.layers.forEach(l => l.spr.destroy()); }));
        this.squads = [];
        this.booms = [];
    }

    /** Rebuild everything for the current camp / battle (and on resize). */
    private build() {
        this.clear();
        const ui = store.ui;
        const b = ui.battle;
        const camp = store.state!.camps.find(c => c.id === ui.prepCamp);
        this.layout = b ? b.layout : camp ? generateCamp(camp) : null;
        const layout = this.layout;
        if (!layout) return;
        const W = this.scale.width, H = this.scale.height;
        // big enough to read; the field scrolls too, about 7 rows fit on screen
        this.ts = Math.max(32, Math.floor(Math.min((W - 80) / FIELD_W, (H - TOP_BAR - this.bottomPad() - 20) / 7)));
        const ts = this.ts;
        this.ox = Math.floor((W - ts * FIELD_W) / 2);
        const { ox } = this;
        const fw = ts * FIELD_W;
        const accent = FACTIONS[store.state!.faction];

        // ground: their base and the battlefield each get the terrain picture
        const back = this.back;
        back.clear();
        back.fillStyle(0x0b0d10, 1); back.fillRect(-W, -H, W * 3, TOTAL_ROWS * ts + H * 3);
        const areas: [number, number, number][] = [[0, BASE_ROWS, 0xffffff], [BASE_ROWS, TOTAL_ROWS, 0xd8c8b8]];
        for (const [r0, r1, tint] of areas) {
            const y0 = r0 * ts, h = (r1 - r0) * ts;
            if (this.textures.exists(BASE_BG)) {
                const img = this.add.image(ox + fw / 2, y0 + h / 2, BASE_BG).setDepth(-2).setTint(tint);
                img.setDisplaySize(fw + ts * 0.6, h + ts * 0.3);
                this.bgs.push(img);
            } else {
                back.fillStyle(r0 === 0 ? 0x4a3a2c : 0x3a3a30, 1); back.fillRect(ox, y0, fw, h);
            }
        }
        // the edge between their base and the battlefield, and where your waves come in
        const edge = this.add.graphics().setDepth(-1);
        edge.fillStyle(0x000000, 0.55); edge.fillRect(ox - ts * 0.3, BASE_ROWS * ts - 5, fw + ts * 0.6, 10);
        edge.lineStyle(2, 0xa24bff, 0.8); edge.lineBetween(ox - ts * 0.3, BASE_ROWS * ts, ox + fw + ts * 0.3, BASE_ROWS * ts);
        edge.fillStyle(accent.hex, 0.14); edge.fillRect(ox, (TOTAL_ROWS - 1) * ts, fw, ts);
        this.statics.push(edge);

        const label = (text: string, y: number, color: string) => {
            const t = this.add.text(ox + fw / 2, y, text, {
                fontFamily: 'Segoe UI, Arial', fontSize: '13px', color, backgroundColor: '#000000b0', padding: { x: 8, y: 3 },
            }).setOrigin(0.5, 0.5).setDepth(40);
            this.statics.push(t);
        };
        if (ui.view === 'prep') label('▲ Axiom base: scroll up to see it', BASE_ROWS * ts - 16, '#d9b8ff');
        if (ui.view === 'prep') label('Wave 1 enters here ▼', (TOTAL_ROWS - 1.15) * ts, accent.color);

        // crystal fields and buildings
        for (const f of layout.fields) {
            const x = ox + (f.col + 0.5) * ts, y = (f.row + 0.5) * ts;
            const spr = makeSprite(this, `field-${f.type}`, x, y, ts);
            if (spr) { spr.setDepth(0); this.statics.push(spr); }
            else drawCrystals(back, x, y, ts, RES_INFO[f.type].hex, f.col * 31 + f.row * 7);
        }
        this.buildingSprites = layout.buildings.map(bd => {
            const x = ox + (bd.col + 0.5) * ts, y = (bd.row + 0.5) * ts;
            const spr = makeSprite(this, CAMP_BUILDINGS[bd.kind].art, x, y, ts);
            if (spr) spr.setPosition(x, y + (spr.getData('offsetY') as number)).setDepth(2 + y / 10000);
            return spr;
        });

        // squads
        if (b) b.entities.forEach((e, i) => { if (e.type === 'squad') this.squads.push(this.makeSquad(i, e.kind as UnitId, e.side, e.squadSize, e.hp / e.maxHp)); });
        else layout.squads.forEach(sq => this.squads.push(this.makeSquad(-1, sq.kind, 'def', unitStats(sq.kind).squadSize, sq.hp)));
        this.time0 = 0;
        this.lastFrame = -1;
        // start on the battlefield with a strip of their base showing
        this.setScroll(TOTAL_ROWS * ts);  // start at the bottom: your entry line and the defenders ahead
    }

    private makeSquad(ent: number, kind: UnitId, side: 'att' | 'def', size: number, hpFrac = 1): SquadView {
        const u = unitStats(kind);
        const n = Math.min(size, SOLDIER_OFFSETS.length);
        const startAlive = Math.ceil(hpFrac * n - 1e-6); // soldiers lost in an earlier attack are already gone
        const soldiers = Array.from({ length: n }, (_, i) => {
            const spr = artFor(u.art) ? makeSprite(this, u.art, 0, 0, this.ts * SOLDIER_SIZE) : null;
            const layers: LayerView[] = [];
            (u.layers ?? []).forEach((def, k) => {
                const l = makeSprite(this, layerArtKey(kind, k), 0, 0, this.ts * SOLDIER_SIZE);
                if (!l) return;
                l.setOrigin(def.pivot[0], def.pivot[1]);
                if (def.aim === 'frames' || def.aim === 'directions') l.anims.stop();
                layers.push({ spr: l, def, angle: 0, dirs: def.aim === 'directions' ? new DirAnimator(def.sheet) : undefined, aimDirs: dirsWith(def.sheet, 'aim') });
            });
            if (i >= startAlive) { spr?.setVisible(false); layers.forEach(l => l.spr.setVisible(false)); }
            return { spr, layers, dead: i >= startAlive ? 99 : 0 };
        });
        return { ent, kind, side, soldiers, aimEnt: -1, aimT: -99, fireDirs: dirsWith(u.sprite, 'fire') };
    }

    update(_t: number, delta: number) {
        const ui = store.ui;
        if (!store.state) return;
        const key = ui.battle ? `b${ui.battle.campId}-${store.state.stats.battles}` : `p${ui.prepCamp}-${store.state.stats.battles}`;
        if (key !== this.key) { this.key = key; this.build(); }
        if (!this.layout) return;
        const dt = delta / 1000;
        this.t += dt;
        this.g.clear();
        this.top.clear();
        if (ui.battle) this.drawBattle(ui.battle, dt);
        else this.drawPrep(dt);
    }

    private px(x: number) { return this.ox + x * this.ts; }
    private py(y: number) { return y * this.ts; }

    /** Place a squad's soldiers around (x,y) and pick their animation. */
    private drawSquad(q: SquadView, x: number, y: number, alive: number, state: 'idle' | 'move' | 'attack', dt: number, target: { x: number; y: number } | null = null) {
        const ts = this.ts;
        const up = q.side === 'att';
        q.soldiers.forEach((s, i) => {
            const [dx, dy] = SOLDIER_OFFSETS[i];
            const sx = x + dx * ts * (up ? 1 : -1), sy = y + dy * ts * (up ? 1 : -1);
            if (i >= alive) {
                if (s.dead === 0) {
                    s.dead = 0.001;
                    const bodyDies = !!s.spr && playAnim(s.spr, 'death', true);
                    if (s.spr && !bodyDies) s.spr.setVisible(false);
                    // parts play their own death, stay on the wreck, or vanish with the body
                    for (const l of s.layers) if (!playAnim(l.spr, 'death', true) && !bodyDies) l.spr.setVisible(false);
                }
                s.dead += dt;
                const fade = Math.max(0, 1 - Math.max(0, s.dead - 3) / 2);
                if (s.spr) s.spr.setDepth(3).setAlpha(fade);
                s.layers.forEach((l, k) => l.spr.setDepth(3 + (l.def.above ? 1 : -1) * (k + 1) * 1e-5).setAlpha(fade));
                return;
            }
            if (s.spr) {
                fitSprite(s.spr, ts * SOLDIER_SIZE);
                s.spr.setVisible(true).setAlpha(1).setPosition(sx, sy + (s.spr.getData('offsetY') as number)).setDepth(5 + sy / 10000);
            }
            // squads fire in turns so not every soldier flashes at once
            const fires = state === 'attack' && (i + Math.floor(this.t * 4)) % 3 === 0;
            this.placeLayers(s, sx, sy, up, target, dt, fires);
            let anim = '';
            if (s.spr) {
                const cur = s.spr.anims.currentAnim?.key ?? '';
                const busy = s.spr.anims.isPlaying && (cur.endsWith(':attack') || cur.includes(':fire:'));
                if (!busy) {
                    // shoot-by-direction frames if the body has them, else the plain attack
                    const heading = target ? Math.atan2(target.x - sx, -(target.y - sy)) : (up ? 0 : Math.PI);
                    const d = fires && q.fireDirs.length ? pickDir(heading, q.fireDirs, up ? 'up' : 'down') : null;
                    if (d && playAnim(s.spr, `fire:${d}`, true)) anim = 'attack';
                    else if (fires && playAnim(s.spr, 'attack', true)) anim = 'attack';
                    else if (state === 'move' && playAnim(s.spr, 'move')) anim = 'move';
                    else { playAnim(s.spr, 'idle'); anim = 'idle'; }
                }
            } else anim = fires ? 'attack' : state;
            if (s.spr) { const [fx, fy] = frameShift(s.spr); s.spr.x += fx; s.spr.y += fy; } // lined-up frames
            for (const l of s.layers) {
                if (l.def.aim === 'frames' || l.def.aim === 'directions' || !anim) continue;
                const lbusy = l.spr.anims.isPlaying && l.spr.anims.currentAnim?.key.endsWith(':attack');
                if (anim === 'attack' && playAnim(l.spr, 'attack', true)) continue;
                if (lbusy) continue;
                if (!(anim === 'move' && playAnim(l.spr, 'move'))) playAnim(l.spr, 'idle');
            }
            if (!s.spr) {
                const color = q.side === 'att' ? FACTIONS[store.state!.faction].hex : 0xa24bff;
                drawSoldier(this.g, sx, sy, ts * 0.55, color, up);
            }
        });
    }

    /** Put a soldier's extra parts (turrets etc.) on it and turn them toward the target. */
    private placeLayers(s: SquadView['soldiers'][number], sx: number, sy: number, up: boolean, target: { x: number; y: number } | null, dt: number, fires = false) {
        if (!s.layers.length) return;
        const forward = up ? 0 : Math.PI; // heading the unit faces, clockwise from screen-up
        const bodyDepth = 5 + sy / 10000;
        const by = sy + (s.spr ? (s.spr.getData('offsetY') as number) : 0);
        s.layers.forEach((l, k) => {
            const def = l.def;
            // pixel scale of the body art, so the parts line up with it
            const fw = l.spr.frame.realWidth || l.spr.width, fh = l.spr.frame.realHeight || l.spr.height;
            const px = s.spr ? s.spr.scaleX : (this.ts * SOLDIER_SIZE) / Math.max(fw, fh);
            l.spr.setScale(px * (def.scale || 1));
            l.spr.setVisible(true).setAlpha(1).setPosition(sx + def.x * px, by + def.y * px)
                .setDepth(bodyDepth + (def.above ? 1 : -1) * (k + 1) * 1e-5);
            if (def.aim === 'none') return;
            if (def.aim === 'directions' && l.dirs) {
                const heading = target ? Math.atan2(target.x - l.spr.x, -(target.y - l.spr.y)) : forward;
                const want = target ? pickDir(heading, l.aimDirs, up ? 'up' : 'down') : null;
                const f = l.dirs.update(dt * Math.max(1, store.ui.battleSpeed), want, fires);
                const name = artFor(l.spr.getData('art') as string)?.frameNames?.[f];
                if (name && l.spr.frame.name !== name) l.spr.setFrame(name);
                return;
            }
            let want = 0;
            if (target) {
                const heading = Math.atan2(target.x - l.spr.x, -(target.y - l.spr.y));
                want = Math.atan2(Math.sin(heading - forward), Math.cos(heading - forward));
            }
            const step = ((def.turnSpeed || 240) * Math.PI / 180) * dt * Math.max(1, store.ui.battleSpeed);
            const diff = Math.atan2(Math.sin(want - l.angle), Math.cos(want - l.angle));
            l.angle += Math.max(-step, Math.min(step, diff));
            if (def.aim === 'rotate') l.spr.setRotation(l.angle);
            else {
                const dirs = artFor(l.spr.getData('art') as string)?.directions;
                if (dirs?.length) {
                    const f = dirs[turnFrameIndex(def, dirs.length, forward + l.angle)];
                    if (l.spr.frame.name !== String(f)) l.spr.setFrame(f);
                }
            }
        });
        for (const l of s.layers) { const [fx, fy] = frameShift(l.spr); l.spr.x += fx; l.spr.y += fy; } // lined-up frames
    }

    private bars(x: number, y: number, hpFrac: number, ammoFrac: number | null) {
        const t = this.top, w = this.ts * 0.7;
        t.fillStyle(0x000000, 0.7); t.fillRect(x - w / 2, y, w, ammoFrac === null ? 4 : 7);
        t.fillStyle(hpFrac > 0.5 ? 0x5ee06a : hpFrac > 0.25 ? 0xffd84a : 0xff5050, 1);
        t.fillRect(x - w / 2, y, w * hpFrac, 4);
        if (ammoFrac !== null) { t.fillStyle(0xffc23b, 0.9); t.fillRect(x - w / 2, y + 5, w * Math.max(0, ammoFrac), 2); }
    }

    private drawPrep(dt: number) {
        const layout = this.layout!;
        // lane lines: squads fight in their own column and the ones beside it
        this.g.lineStyle(1, 0xffffff, 0.12);
        for (let c = 1; c < FIELD_W; c++) this.g.lineBetween(this.px(c), this.py(BASE_ROWS), this.px(c), this.py(TOTAL_ROWS));
        // damage left from earlier attacks
        layout.buildings.forEach(bd => {
            if (bd.hp < bd.health) this.bars(this.px(bd.col + 0.5), this.py(bd.row + 0.5) - this.ts * 0.55, bd.hp / bd.health, null);
        });
        layout.squads.forEach((sq, k) => {
            const q = this.squads[k];
            if (!q) return;
            const x = this.px(sq.col + 0.5), y = this.py(sq.row + 0.5);
            this.drawSquad(q, x, y, Math.ceil(sq.hp * q.soldiers.length - 1e-6), 'idle', dt);
            if (sq.hp < 1) this.bars(x, y - this.ts * 0.5, sq.hp, null);
        });
        // wave 1 entry markers
        const s = store.state!;
        const accent = FACTIONS[s.faction].hex;
        for (let col = 0; col < FIELD_W; col++) {
            if (!s.formation[col]) continue;
            const x = this.px(col + 0.5), y = this.py(DEPLOY_Y);
            this.g.fillStyle(accent, 0.25); this.g.fillCircle(x, y, this.ts * 0.38);
            this.g.lineStyle(2, accent, 0.9); this.g.strokeCircle(x, y, this.ts * 0.38);
        }
    }

    private drawBattle(b: BattleResult, dt: number) {
        const ui = store.ui;
        const last = b.frames.length - 1;
        if (ui.battleSkip) this.time0 = last * b.dt;
        else this.time0 += dt * ui.battleSpeed;
        const time = this.time0;
        const fi = Math.min(last, Math.floor(time / b.dt));
        const frame = b.frames[fi];
        const prev = b.frames[Math.max(0, fi - 1)];
        const P = (i: number, k: number) => frame.pos[i * STRIDE + k];

        // buildings destroyed since the last drawn frame explode
        if (fi > this.lastFrame && this.lastFrame >= 0) {
            const was = b.frames[this.lastFrame];
            b.entities.forEach((e, i) => {
                if (e.type === 'building' && was.pos[i * STRIDE + 2] > 0 && P(i, 2) <= 0) this.booms.push({ x: P(i, 0), y: P(i, 1), t: 0, big: true });
            });
        }
        this.lastFrame = fi;

        b.entities.forEach((e, i) => {
            if (e.type !== 'building') return;
            const hp = P(i, 2), x = this.px(e.x), y = this.py(e.y);
            const spr = this.buildingSprites[i];
            if (spr) spr.setTint(hp <= 0 ? 0x333333 : 0xffffff).setAlpha(hp <= 0 ? 0.45 : 1);
            else drawCampBuilding(this.g, x, y, this.ts, e.kind === 'command');
            if (hp > 0 && hp < e.maxHp) this.bars(x, y - this.ts * 0.55, hp / e.maxHp, null);
        });

        const shooting = new Set(frame.shots.map(s => s.from));
        // what each squad last shot at, so turrets can point at it
        const byEnt = new Map(this.squads.map(q => [q.ent, q]));
        for (let k = Math.max(0, fi - 3); k <= fi; k++) {
            for (const sh of b.frames[k].shots) { const q = byEnt.get(sh.from); if (q) { q.aimEnt = sh.to; q.aimT = k * b.dt; } }
        }
        let frontY = Infinity;
        for (const q of this.squads) {
            const i = q.ent, e = b.entities[i];
            if (time < e.deployAt) { q.soldiers.forEach(s => { s.spr?.setVisible(false); s.layers.forEach(l => l.spr.setVisible(false)); }); continue; }
            const x = this.px(P(i, 0)), y = this.py(P(i, 1)), hp = P(i, 2);
            const moving = Math.abs(P(i, 0) - prev.pos[i * STRIDE]) + Math.abs(P(i, 1) - prev.pos[i * STRIDE + 1]) > 0.001;
            const alive = hp <= 0 ? 0 : Math.ceil((hp / e.maxHp) * q.soldiers.length - 1e-6);
            let target: { x: number; y: number } | null = null;
            if (q.aimEnt >= 0 && time - q.aimT < AIM_HOLD && P(q.aimEnt, 2) > 0) target = { x: this.px(P(q.aimEnt, 0)), y: this.py(P(q.aimEnt, 1)) };
            this.drawSquad(q, x, y, alive, shooting.has(i) ? 'attack' : moving ? 'move' : 'idle', dt, target);
            if (hp > 0) {
                this.bars(x, y - this.ts * 0.5, hp / e.maxHp, P(i, 3) / e.maxAmmo);
                if (P(i, 3) <= 0) { // out of ammo marker
                    this.top.fillStyle(0x000000, 0.8); this.top.fillRoundedRect(x - 16, y - this.ts * 0.5 - 15, 32, 11, 3);
                    this.top.lineStyle(1, 0xffc23b, 1); this.top.strokeRect(x - 10, y - this.ts * 0.5 - 12, 20, 5);
                }
                if (q.side === 'att') frontY = Math.min(frontY, y);
            }
        }

        // tracers from the last few frames
        for (let k = Math.max(0, fi - 2); k <= fi; k++) {
            const fp = b.frames[k].pos;
            for (const sh of b.frames[k].shots) {
                const a = b.entities[sh.from];
                const jit = (((sh.from * 13 + k * 7) % 5) - 2) * this.ts * 0.08;
                const x0 = this.px(fp[sh.from * STRIDE]) + jit, y0 = this.py(fp[sh.from * STRIDE + 1]);
                const x1 = this.px(fp[sh.to * STRIDE]) - jit, y1 = this.py(fp[sh.to * STRIDE + 1]);
                const fade = 1 - (fi - k) * 0.35;
                this.top.lineStyle(2, a.side === 'att' ? 0xfff2a0 : 0xc77dff, fade);
                this.top.lineBetween(x0, y0, x1, y1);
                this.top.fillStyle(0xffffff, 0.8 * fade); this.top.fillCircle(x1, y1, 2.5);
            }
        }
        this.booms = this.booms.filter(bm => (bm.t += dt * Math.max(1, ui.battleSpeed)) < 0.8);
        for (const bm of this.booms) {
            const k = bm.t / 0.8, s = bm.big ? 0.9 : 0.5;
            this.top.fillStyle(0xffa040, 1 - k); this.top.fillCircle(this.px(bm.x), this.py(bm.y), this.ts * s * (0.3 + k * 0.6));
            this.top.fillStyle(0xffffff, (1 - k) * 0.7); this.top.fillCircle(this.px(bm.x), this.py(bm.y), this.ts * s * 0.2 * (1 - k));
        }

        // camera follows the front line unless the player scrolled
        if (ui.battleFollow && !this.dragging && frontY < Infinity) {
            const cam = this.cameras.main;
            const want = frontY - (this.scale.height - this.bottomPad()) * 0.55;
            this.setScroll(cam.scrollY + (want - cam.scrollY) * Math.min(1, dt * 2));
        }

        if (fi >= last && !ui.battleDone) store.setUi({ battleDone: true });
    }
}
