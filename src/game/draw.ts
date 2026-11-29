// Procedural vector art shared by the scenes (no external sprite assets needed).
import { GameObjects } from 'phaser';
import { BUILDINGS, BuildingKind } from './data';
import { rng } from './battle';

type G = GameObjects.Graphics;

export function drawCrystals(g: G, cx: number, cy: number, size: number, color: number, seed: number) {
    const r = rng(seed);
    g.fillStyle(color, 0.16);
    g.fillCircle(cx, cy, size * 0.48);
    const n = 6;
    for (let i = 0; i < n; i++) {
        const px = cx + (r() - 0.5) * size * 0.65;
        const py = cy + (r() - 0.5) * size * 0.6;
        const h = size * (0.18 + r() * 0.18);
        const w = h * 0.38;
        g.fillStyle(color, 0.95);
        g.fillTriangle(px - w, py, px + w, py, px, py - h);
        g.fillStyle(0xffffff, 0.35);
        g.fillTriangle(px - w * 0.2, py, px + w * 0.5, py, px, py - h * 0.9);
        g.fillStyle(color, 0.6);
        g.fillTriangle(px - w, py, px + w, py, px, py + h * 0.3);
    }
}

/** Building art inside a tile at (x,y) top-left with tile size s. */
export function drawBuilding(g: G, kind: BuildingKind, x: number, y: number, s: number, accent: number) {
    const cx = x + s / 2, cy = y + s / 2;
    const col = BUILDINGS[kind]?.colorHex ?? 0x8fa3b8;
    const pad = s * 0.1;
    // footing
    g.fillStyle(0x000000, 0.35);
    g.fillRoundedRect(x + pad + 3, y + pad + 4, s - pad * 2, s - pad * 2, s * 0.12);
    g.fillStyle(0x2a3038, 1);
    g.fillRoundedRect(x + pad, y + pad, s - pad * 2, s - pad * 2, s * 0.12);
    g.lineStyle(2, accent, 0.9);
    g.strokeRoundedRect(x + pad, y + pad, s - pad * 2, s - pad * 2, s * 0.12);

    switch (kind) {
        case 'hub': {
            const pts = [];
            for (let i = 0; i < 8; i++) {
                const a = (Math.PI / 4) * i + Math.PI / 8;
                pts.push({ x: cx + Math.cos(a) * s * 0.34, y: cy + Math.sin(a) * s * 0.34 });
            }
            g.fillStyle(col, 1); g.fillPoints(pts as unknown as Phaser.Math.Vector2[], true);
            g.fillStyle(accent, 1); g.fillCircle(cx, cy, s * 0.16);
            g.fillStyle(0xffffff, 0.5); g.fillCircle(cx - s * 0.05, cy - s * 0.05, s * 0.05);
            break;
        }
        case 'extractor': {
            g.fillStyle(col, 1);
            g.fillRect(cx - s * 0.22, cy - s * 0.05, s * 0.44, s * 0.22);
            g.fillTriangle(cx - s * 0.12, cy - s * 0.05, cx + s * 0.12, cy - s * 0.05, cx, cy - s * 0.3);
            g.fillStyle(0x222222, 1);
            g.fillCircle(cx - s * 0.13, cy + s * 0.2, s * 0.06);
            g.fillCircle(cx + s * 0.13, cy + s * 0.2, s * 0.06);
            g.fillStyle(accent, 1); g.fillRect(cx - s * 0.22, cy + s * 0.02, s * 0.44, s * 0.04);
            break;
        }
        case 'generator': {
            g.fillStyle(0x555b63, 1); g.fillCircle(cx, cy, s * 0.27);
            g.fillStyle(col, 1); g.fillCircle(cx, cy, s * 0.2);
            g.fillStyle(0x2a3038, 1);
            g.fillTriangle(cx + s * 0.03, cy - s * 0.16, cx - s * 0.09, cy + s * 0.02, cx + s * 0.01, cy + s * 0.02);
            g.fillTriangle(cx - s * 0.03, cy + s * 0.16, cx + s * 0.09, cy - s * 0.02, cx - s * 0.01, cy - s * 0.02);
            break;
        }
        case 'refinery': {
            g.fillStyle(col, 1);
            g.fillRoundedRect(cx - s * 0.28, cy - s * 0.2, s * 0.22, s * 0.42, s * 0.06);
            g.fillRoundedRect(cx + s * 0.04, cy - s * 0.26, s * 0.22, s * 0.48, s * 0.06);
            g.fillStyle(accent, 1); g.fillRect(cx - s * 0.06, cy - s * 0.02, s * 0.1, s * 0.06);
            g.fillStyle(0xffd84a, 1); g.fillCircle(cx + s * 0.15, cy - s * 0.15, s * 0.04);
            break;
        }
        case 'vault': {
            const pts = [];
            for (let i = 0; i < 6; i++) {
                const a = (Math.PI / 3) * i;
                pts.push({ x: cx + Math.cos(a) * s * 0.28, y: cy + Math.sin(a) * s * 0.28 });
            }
            g.fillStyle(col, 1); g.fillPoints(pts as unknown as Phaser.Math.Vector2[], true);
            g.fillStyle(0x5ee06a, 1); g.fillTriangle(cx - s * 0.1, cy + s * 0.08, cx - s * 0.02, cy + s * 0.08, cx - s * 0.06, cy - s * 0.1);
            g.fillStyle(0x5fa8ff, 1); g.fillTriangle(cx + s * 0.02, cy + s * 0.08, cx + s * 0.1, cy + s * 0.08, cx + s * 0.06, cy - s * 0.1);
            break;
        }
        case 'battery': {
            for (let i = 0; i < 3; i++) {
                g.fillStyle(col, 1);
                g.fillRoundedRect(cx - s * 0.27 + i * s * 0.19, cy - s * 0.22, s * 0.15, s * 0.44, s * 0.03);
                g.fillStyle(0x2a3038, 1);
                g.fillRect(cx - s * 0.24 + i * s * 0.19, cy - s * 0.26, s * 0.09, s * 0.05);
            }
            break;
        }
        case 'barracks': {
            g.fillStyle(col, 1); g.fillRect(cx - s * 0.3, cy - s * 0.18, s * 0.6, s * 0.36);
            g.fillStyle(0x2a3038, 1);
            for (let i = 0; i < 3; i++) g.fillRect(cx - s * 0.24 + i * s * 0.18, cy - s * 0.12, s * 0.1, s * 0.08);
            g.fillStyle(accent, 1); g.fillRect(cx - s * 0.06, cy + s * 0.04, s * 0.12, s * 0.14);
            break;
        }
        case 'vehiclebay': {
            g.fillStyle(col, 1); g.fillRect(cx - s * 0.32, cy - s * 0.2, s * 0.64, s * 0.4);
            g.fillStyle(0x1a1e24, 1); g.fillRect(cx - s * 0.2, cy - s * 0.04, s * 0.4, s * 0.24);
            g.lineStyle(2, accent, 1);
            for (let i = 0; i < 3; i++) g.lineBetween(cx - s * 0.2, cy + i * s * 0.07, cx + s * 0.2, cy + i * s * 0.07);
            break;
        }
    }
}

/** Fallback soldier when a unit has no sprite art: a dot with a rifle pointing toward `facingUp`. */
export function drawSoldier(g: G, x: number, y: number, s: number, color: number, facingUp: boolean) {
    const d = facingUp ? -1 : 1;
    g.fillStyle(0x000000, 0.35); g.fillEllipse(x, y + s * 0.12, s * 0.34, s * 0.12);
    g.fillStyle(color, 1); g.fillCircle(x, y, s * 0.13);
    g.fillStyle(0x111111, 1); g.fillRect(x + s * 0.04, y + d * s * 0.02, s * 0.035, d * s * 0.2);
}

/** Fallback camp building when there is no sprite art. */
export function drawCampBuilding(g: G, x: number, y: number, s: number, big: boolean) {
    const k = big ? 0.44 : 0.36;
    g.fillStyle(0x000000, 0.4); g.fillRoundedRect(x - s * k + 3, y - s * k + 4, s * k * 2, s * k * 2, s * 0.08);
    g.fillStyle(0x2c2433, 1); g.fillRoundedRect(x - s * k, y - s * k, s * k * 2, s * k * 2, s * 0.08);
    g.fillStyle(0xa24bff, 1); g.fillCircle(x, y, s * (big ? 0.18 : 0.1));
}
