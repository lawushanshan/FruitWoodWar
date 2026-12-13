/**
 * 战场渲染（Canvas 2D）
 *
 * 只负责把规则核心的状态画出来，不修改任何对局数据：
 * - 背景、河、道路、建造区、放置网格
 * - 水晶、防御塔、建筑、单位（含血条、状态标记、出手与受击动画）
 * - 弹道、命中、范围冲击、死亡弹飞、伤害与金币跳字
 *
 * 坐标系：世界坐标原点在画面中心，x 向右、y 向上，单位是像素（1280×720 的设计尺寸）。
 * 屏幕坐标 = 原点 + 世界坐标 × 缩放（y 轴取反）。
 */

import { AURA_TOWER_CONFIG } from '../../assets/scripts/config/building-config';
import { BUILD_GRID } from '../../assets/scripts/config/build-grid';
import { MAP_LAYOUT } from '../../assets/scripts/config/map-layout';
import { cellIsFree, placementCells } from '../../assets/scripts/input/build-placement';
import type {
    BuildingItemId, FxEvent, GameState, Position, Side, UnitType,
} from '../../assets/scripts/core/types';
import { ART, type Assets } from './assets';
import type { SoundName } from './assets';

/** 界面设计尺寸：界面按 960×540 布局，1 界面单位 = 窗口短边等比缩放后的 1 像素 */
export const DESIGN_W = 960;
export const DESIGN_H = 540;
/** 世界设计尺寸 */
const WORLD_W = 1280;
const WORLD_H = 720;

const FONT = '-apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

/** 各兵种立绘显示尺寸（世界像素） */
const UNIT_SIZE: Record<UnitType, number> = { tank: 36, ranged: 30, aoe: 32, rush: 30, siege: 38 };
/** 精英单位（卡牌召唤）体型放大 */
const LEVEL_SCALE: Record<number, number> = { 1: 1, 2: 1.12, 3: 1.25 };

const SIDE_RING: Record<Side, string> = { red: 'rgba(255, 96, 88, 0.6)', blue: 'rgba(88, 148, 255, 0.6)' };
const SIDE_SOLID: Record<Side, string> = { red: '#ff6a5e', blue: '#5a94ff' };

/** 特效数量上限：超过就丢弃新特效，保证低端机帧率 */
const MAX_PARTICLES = 160;
const MAX_TIMERS = 128;

/** 选中的实体 */
export type Selected =
    | { kind: 'unit'; id: string }
    | { kind: 'building'; id: string }
    | { kind: 'tower'; id: string }
    | { kind: 'crystal'; id: string };

/** 每帧渲染需要的外部状态 */
export interface StageView {
    state: Readonly<GameState>;
    placing: BuildingItemId | null;
    /** 鼠标/手指悬停的格点 */
    hover: Position | null;
    selected: Selected | null;
    /** 放置模式下当前建筑是否买得起 */
    affordable: boolean;
}

interface UnitFx {
    x: number;
    y: number;
    spawn: number;
    walk: number;
    lunge: number;
    lungeDx: number;
    lungeDy: number;
    flash: number;
    prevCd: number;
    prevHp: number;
    side: Side;
    type: UnitType;
    level: number;
}

interface StructureFx {
    spawn: number;
    prevHp: number;
}

interface Projectile {
    sx: number; sy: number; tx: number; ty: number;
    t: number; dur: number; arc: number; img: string; size: number; spin: number;
}

interface Particle {
    img: string; x: number; y: number; vx: number; vy: number; g: number;
    size: number; grow: number; rot: number; vrot: number; t: number; dur: number; alpha: number;
}

interface Ring { x: number; y: number; radius: number; color: string; t: number; dur: number }

interface FloatText { text: string; x: number; y: number; color: string; size: number; t: number; dur: number }

interface DeathAnim { img: string; x: number; y: number; flip: boolean; t: number; dur: number; vx: number }

interface Timer { t: number; run: () => void }

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutBack(p: number): number {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
}

export class Stage {
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private assets: Assets;

    /** 世界 → 画布像素的缩放（已乘设备像素比） */
    private k = 1;
    /** 世界原点在画布上的位置（画布像素） */
    private ox = 0;
    private oy = 0;
    /** 画布像素尺寸 */
    private pw = 0;
    private ph = 0;

    private unitFx = new Map<string, UnitFx>();
    private structureFx = new Map<string, StructureFx>();
    /** 上一帧存在的建筑与塔（用于判断被拆） */
    private lastStructures: Array<{ id: string; x: number; y: number }> = [];
    /** 上一帧的水晶血量（用于合并受击伤害） */
    private crystalHp: Record<Side, number> = { red: -1, blue: -1 };

    private projectiles: Projectile[] = [];
    private particles: Particle[] = [];
    private rings: Ring[] = [];
    private texts: FloatText[] = [];
    private deaths: DeathAnim[] = [];
    private timers: Timer[] = [];

    private crystalDamage: Record<Side, number> = { red: 0, blue: 0 };
    private crystalFlush = 0;
    private crystalFlashCd = 0;

    /** 本帧需要播放的音效（由控制器取走） */
    private cues: SoundName[] = [];

    /** 预渲染的静态背景（地图 + 河流 + 道路 + 建造区底色），尺寸变化时重建 */
    private bg: HTMLCanvasElement | null = null;
    /** 精简特效模式：设备帧率过低时减少粒子与跳字，保证战斗流畅 */
    private lowFx = false;
    /** 普通伤害跳字的节流计时（秒） */
    private textCd = 0;

    constructor(canvas: HTMLCanvasElement, assets: Assets) {
        this.canvas = canvas;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('画布不可用');
        this.ctx = ctx;
        this.assets = assets;
        this.resize();
    }

    // ==================== 尺寸与坐标 ====================

    /** 按窗口尺寸重设画布分辨率；返回界面缩放（1 界面单位对应多少 CSS 像素） */
    resize(): number {
        const w = Math.max(1, this.canvas.clientWidth);
        const h = Math.max(1, this.canvas.clientHeight);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.pw = Math.round(w * dpr);
        this.ph = Math.round(h * dpr);
        if (this.canvas.width !== this.pw) this.canvas.width = this.pw;
        if (this.canvas.height !== this.ph) this.canvas.height = this.ph;
        const unit = Math.min(w / DESIGN_W, h / DESIGN_H);
        this.k = unit * (DESIGN_W / WORLD_W) * dpr;
        this.ox = this.pw / 2;
        this.oy = this.ph / 2;
        this.buildBackground();
        return unit;
    }

    /** 预渲染静态背景：宽屏手机上每帧重画 3 张全尺寸大图太费，缓存后每帧只需一次贴图 */
    private buildBackground(): void {
        if (this.pw <= 0 || this.ph <= 0) {
            this.bg = null;
            return;
        }
        const off = document.createElement('canvas');
        off.width = this.pw;
        off.height = this.ph;
        const ctx = off.getContext('2d');
        if (!ctx) {
            this.bg = null;
            return;
        }
        const main = this.ctx;
        this.ctx = ctx;
        this.drawBackground();
        this.drawTerrain();
        this.ctx = main;
        this.bg = off;
    }

    /** 设备帧率过低时切换精简特效：粒子减量、跳字停用，战斗优先流畅 */
    setLowFx(low: boolean): void {
        if (this.lowFx === low) return;
        this.lowFx = low;
        if (low && this.particles.length > 60) this.particles.length = 60;
    }

    private sx(x: number): number {
        return this.ox + x * this.k;
    }

    private sy(y: number): number {
        return this.oy - y * this.k;
    }

    /** 屏幕坐标（相对画布左上角的 CSS 像素）→ 世界坐标 */
    toWorld(px: number, py: number): Position {
        const dpr = this.pw / Math.max(1, this.canvas.clientWidth);
        return { x: (px * dpr - this.ox) / this.k, y: (this.oy - py * dpr) / this.k };
    }

    /** 画布上的世界矩形 */
    private rect(x: number, y: number, w: number, h: number, color: string): void {
        this.ctx.fillStyle = color;
        this.ctx.fillRect(this.sx(x - w / 2), this.sy(y + h / 2), w * this.k, h * this.k);
    }

    private circle(x: number, y: number, r: number, color: string): void {
        this.ctx.fillStyle = color;
        this.ctx.beginPath();
        this.ctx.arc(this.sx(x), this.sy(y), r * this.k, 0, Math.PI * 2);
        this.ctx.fill();
    }

    private ellipse(x: number, y: number, rx: number, ry: number, color: string, stroke = false): void {
        this.ctx.beginPath();
        this.ctx.ellipse(this.sx(x), this.sy(y), rx * this.k, ry * this.k, 0, 0, Math.PI * 2);
        if (stroke) {
            this.ctx.strokeStyle = color;
            this.ctx.stroke();
        } else {
            this.ctx.fillStyle = color;
            this.ctx.fill();
        }
    }

    /** 画一张立绘；资源缺失时返回 false，由调用方画色块兜底 */
    private sprite(path: string, x: number, y: number, size: number, flip = false, alpha = 1): boolean {
        const img = this.assets.get(path);
        if (!img) return false;
        const ctx = this.ctx;
        const s = size * this.k;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(this.sx(x), this.sy(y));
        if (flip) ctx.scale(-1, 1);
        ctx.drawImage(img, -s / 2, -s / 2, s, s);
        ctx.restore();
        return true;
    }

    private label(text: string, x: number, y: number, size: number, color: string): void {
        const ctx = this.ctx;
        ctx.font = `600 ${Math.max(8, size * this.k)}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = Math.max(2, size * this.k * 0.22);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.strokeText(text, this.sx(x), this.sy(y));
        ctx.fillStyle = color;
        ctx.fillText(text, this.sx(x), this.sy(y));
    }

    private bar(x: number, y: number, w: number, h: number, ratio: number, shield = 0): void {
        const ctx = this.ctx;
        const px = this.sx(x - w / 2);
        const py = this.sy(y + h / 2);
        const pw = w * this.k;
        const ph = h * this.k;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.fillRect(px - 1, py - 1, pw + 2, ph + 2);
        ctx.fillStyle = ratio > 0.5 ? '#5fd35f' : ratio > 0.25 ? '#f2c14e' : '#ef5a4c';
        ctx.fillRect(px, py, pw * clamp01(ratio), ph);
        if (shield > 0) {
            ctx.fillStyle = 'rgba(170, 225, 255, 0.95)';
            ctx.fillRect(px, py - ph * 0.7, pw * clamp01(shield), ph * 0.7);
        }
    }

    // ==================== 特效 ====================

    /** 延时执行（用于"弹道落地后再炸"这类同步） */
    private schedule(delay: number, run: () => void): void {
        if (this.timers.length >= MAX_TIMERS) return;
        this.timers.push({ t: delay, run });
    }

    private particle(p: Particle): void {
        if (this.particles.length >= MAX_PARTICLES) return;
        this.particles.push(p);
    }

    private ring(x: number, y: number, radius: number, color: string): void {
        this.rings.push({ x, y, radius, color, t: 0, dur: 0.32 });
    }

    /** 跳字：伤害、金币等 */
    floatText(text: string, x: number, y: number, color: string, size = 13, dur = 0.9): void {
        if (this.texts.length > 40) this.texts.shift();
        this.texts.push({ text, x, y, color, size, t: 0, dur });
    }

    private impact(x: number, y: number, side: Side): void {
        this.particle({
            img: ART.fx.star, x, y, vx: 0, vy: 0, g: 0, size: 14, grow: 70, rot: Math.random() * 6.28,
            vrot: 0, t: 0, dur: 0.18, alpha: 0.95,
        });
        // 精简模式只留一个闪光星，混战时每帧绘制量减半以上
        if (this.lowFx) return;
        for (let i = 0; i < 2; i++) {
            const a = Math.random() * 6.28;
            this.particle({
                img: ART.fx.debris, x, y, vx: Math.cos(a) * 70, vy: Math.sin(a) * 70 + 30, g: 260,
                size: 7, grow: 0, rot: a, vrot: 6, t: 0, dur: 0.35, alpha: 0.9,
            });
        }
        this.particle({
            img: ART.fx.glow, x, y, vx: 0, vy: 0, g: 0, size: 12, grow: 90, rot: 0, vrot: 0,
            t: 0, dur: 0.16, alpha: side === 'red' ? 0.5 : 0.5,
        });
    }

    private boom(x: number, y: number, size: number): void {
        this.particle({
            img: ART.fx.boom, x, y, vx: 0, vy: 0, g: 0, size, grow: size * 3, rot: Math.random() * 6.28,
            vrot: 0, t: 0, dur: 0.3, alpha: 0.95,
        });
        this.particle({
            img: ART.fx.smoke, x, y: y - 6, vx: 0, vy: 18, g: 0, size: size * 0.8, grow: size * 1.2,
            rot: Math.random() * 6.28, vrot: 0.6, t: 0, dur: 0.5, alpha: 0.55,
        });
    }

    private debris(x: number, y: number, count: number): void {
        const total = this.lowFx ? Math.ceil(count / 2) : count;
        for (let i = 0; i < total; i++) {
            const a = Math.random() * 6.28;
            const speed = 60 + Math.random() * 90;
            this.particle({
                img: ART.fx.debris, x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed * 0.6 + 90, g: 380,
                size: 8 + Math.random() * 5, grow: 0, rot: a, vrot: 8, t: 0, dur: 0.5, alpha: 1,
            });
        }
    }

    private meleeSlash(sx: number, sy: number, tx: number, ty: number, big: boolean): void {
        const angle = Math.atan2(ty - sy, tx - sx);
        this.particle({
            img: ART.fx.slash, x: tx, y: ty, vx: 0, vy: 0, g: 0, size: big ? 46 : 34, grow: 40,
            rot: -angle, vrot: 0, t: 0, dur: 0.16, alpha: 1,
        });
    }

    // ==================== 事件消费 ====================

    /** 消费规则核心产生的战斗表现事件 */
    consumeFx(events: FxEvent[]): void {
        for (const e of events) {
            if (e.type === 'hit') {
                const sx = e.sx ?? e.x;
                const sy = e.sy ?? e.y;
                switch (e.atkType) {
                    case 'tank':
                    case 'rush': {
                        this.cues.push('hit');
                        const fx = e.uid ? this.unitFx.get(e.uid) : undefined;
                        if (fx) {
                            const dx = e.x - sx;
                            const dy = e.y - sy;
                            const len = Math.hypot(dx, dy) || 1;
                            fx.lunge = e.first ? 0.28 : 0.22;
                            fx.lungeDx = dx / len;
                            fx.lungeDy = dy / len;
                        }
                        this.meleeSlash(sx, sy, e.x, e.y, e.first === true);
                        this.impact(e.x, e.y, e.side);
                        break;
                    }
                    case 'ranged':
                        this.cues.push('attack');
                        this.projectiles.push({ sx, sy, tx: e.x, ty: e.y, t: 0, dur: 0.15, arc: 0, img: ART.fx.arrow, size: 26, spin: 0 });
                        this.schedule(0.15, () => this.impact(e.x, e.y, e.side));
                        break;
                    case 'aoe':
                        this.cues.push('attack');
                        this.projectiles.push({ sx, sy, tx: e.x, ty: e.y, t: 0, dur: 0.26, arc: 26, img: ART.fx.bolt, size: 26, spin: 0 });
                        break;
                    case 'siege':
                        this.cues.push('attack');
                        this.projectiles.push({ sx, sy, tx: e.x, ty: e.y, t: 0, dur: 0.38, arc: 70, img: ART.fx.boulder, size: 34, spin: 7 });
                        this.schedule(0.38, () => {
                            this.ring(e.x, e.y, 60, 'rgba(255, 226, 170, 0.8)');
                            this.boom(e.x, e.y, 34);
                            this.debris(e.x, e.y, 5);
                            this.cues.push('siege');
                        });
                        break;
                    default:
                        this.cues.push('attack');
                        this.impact(e.x, e.y, e.side);
                }
            } else if (e.type === 'aoe') {
                this.schedule(0.26, () => {
                    this.ring(e.x, e.y, e.radius, e.side === 'red' ? 'rgba(255,140,120,0.85)' : 'rgba(120,170,255,0.85)');
                    this.boom(e.x, e.y, e.radius * 0.7);
                    this.cues.push('hit');
                });
            } else if (e.type === 'slam') {
                this.ring(e.x, e.y, e.radius, 'rgba(255, 226, 170, 0.85)');
                this.boom(e.x, e.y, e.radius * 0.7);
                this.debris(e.x, e.y, 4);
                this.cues.push('hit');
            } else if (e.type === 'tower') {
                this.projectiles.push({ sx: e.sx, sy: e.sy, tx: e.x, ty: e.y, t: 0, dur: 0.12, arc: 0, img: ART.fx.bolt, size: 16, spin: 0 });
                this.schedule(0.12, () => this.ring(e.x, e.y, e.radius, 'rgba(255, 255, 255, 0.55)'));
            }
        }
    }

    /** 取走本帧累积的音效提示（同一帧内同名去重：低帧率时一帧会堆几十个事件） */
    takeCues(): SoundName[] {
        if (this.cues.length === 0) return [];
        const out = [...new Set(this.cues)];
        this.cues = [];
        return out;
    }

    /** 新一局开始：清空所有表现状态 */
    reset(): void {
        this.unitFx.clear();
        this.structureFx.clear();
        this.lastStructures = [];
        this.crystalHp = { red: -1, blue: -1 };
        this.projectiles.length = 0;
        this.particles.length = 0;
        this.rings.length = 0;
        this.texts.length = 0;
        this.deaths.length = 0;
        this.timers.length = 0;
        this.crystalDamage.red = 0;
        this.crystalDamage.blue = 0;
        this.crystalFlush = 0;
        this.crystalFlashCd = 0;
        this.cues = [];
        this.textCd = 0;
    }

    // ==================== 状态同步（差异检测） ====================

    /** 每帧调用：根据上一帧快照检测出生、死亡、受击，并推进动画 */
    sync(state: Readonly<GameState>, dt: number): void {
        if (this.textCd > 0) this.textCd -= dt;
        // ---- 单位 ----
        const alive = new Set<string>();
        for (const u of state.units) {
            alive.add(u.id);
            let fx = this.unitFx.get(u.id);
            if (!fx) {
                fx = {
                    x: u.x, y: u.y, spawn: 0, walk: Math.random() * 6.28, lunge: 0, lungeDx: 0, lungeDy: 0,
                    flash: 0, prevCd: u.atkCd, prevHp: u.hp, side: u.side, type: u.type, level: u.level,
                };
                this.unitFx.set(u.id, fx);
            } else {
                // 逻辑位置受分离推挤影响会有小跳变，这里做指数平滑
                const follow = Math.min(1, dt * 16);
                const nx = fx.x + (u.x - fx.x) * follow;
                const ny = fx.y + (u.y - fx.y) * follow;
                fx.walk += Math.hypot(nx - fx.x, ny - fx.y) * 0.16;
                fx.x = nx;
                fx.y = ny;
                if (u.hp < fx.prevHp - 0.01) fx.flash = 0.12;
                if (u.atkCd > fx.prevCd + 0.1 && u.atkCd > 0.15) fx.lunge = Math.max(fx.lunge, 0.18);
                fx.prevCd = u.atkCd;
                fx.prevHp = u.hp;
            }
            if (fx.spawn < 1) fx.spawn = Math.min(1, fx.spawn + dt / 0.2);
            if (fx.lunge > 0) fx.lunge = Math.max(0, fx.lunge - dt);
            if (fx.flash > 0) fx.flash = Math.max(0, fx.flash - dt);
        }
        for (const [id, fx] of this.unitFx) {
            if (alive.has(id)) continue;
            this.unitFx.delete(id);
            this.deaths.push({
                img: ART.unit(state.factions[fx.side], fx.type), x: fx.x, y: fx.y,
                flip: fx.side === 'blue', t: 0, dur: 0.55, vx: (Math.random() - 0.5) * 90,
            });
            this.particle({
                img: ART.fx.star, x: fx.x, y: fx.y, vx: 0, vy: 40, g: 0, size: 12, grow: 50,
                rot: 0, vrot: 4, t: 0, dur: 0.4, alpha: 0.9,
            });
        }

        // ---- 建筑与塔 ----
        const structureIds = new Set<string>();
        const mark = (id: string, x: number, y: number, hp: number): void => {
            structureIds.add(id);
            let fx = this.structureFx.get(id);
            if (!fx) {
                fx = { spawn: 0, prevHp: hp };
                this.structureFx.set(id, fx);
            }
            fx.spawn = Math.min(1, fx.spawn + dt / 0.22);
            if (hp < fx.prevHp - 0.01) {
                const dmg = fx.prevHp - hp;
                // 建筑伤害跳字按时间节流（精简模式下直接停用），混战时不再满屏飘字
                if (dmg > 3 && !this.lowFx && this.textCd <= 0) {
                    this.textCd = 0.09;
                    this.floatText('-' + Math.round(dmg), x, y + 40, '#ffd0c8', 12, 0.8);
                }
            }
            fx.prevHp = hp;
        };
        for (const b of state.buildings) mark(b.id, b.x, b.y, b.hp);
        for (const t of state.towers) mark(t.id, t.x, t.y, t.hp);
        for (const id of Array.from(this.structureFx.keys())) {
            if (!structureIds.has(id)) this.structureFx.delete(id);
        }
        // 被拆掉的建筑：上一帧存在、这一帧消失时在原位播放爆炸
        for (const b of this.lastStructures) {
            if (!structureIds.has(b.id)) {
                this.boom(b.x, b.y, 44);
                this.debris(b.x, b.y, 8);
                this.ring(b.x, b.y, 70, 'rgba(255, 200, 150, 0.85)');
                this.cues.push('siege');
            }
        }
        this.lastStructures = [
            ...state.buildings.map(b => ({ id: b.id, x: b.x, y: b.y })),
            ...state.towers.map(t => ({ id: t.id, x: t.x, y: t.y })),
        ];

        // ---- 水晶受击：合并伤害跳字 + 节流闪光 ----
        this.crystalFlush += dt;
        this.crystalFlashCd -= dt;
        for (const c of state.crystals) {
            const prev = this.crystalHp[c.side];
            if (prev >= 0 && c.hp < prev - 0.01) {
                this.crystalDamage[c.side] += prev - c.hp;
                if (this.crystalFlashCd <= 0) {
                    this.crystalFlashCd = 0.25;
                    this.particle({
                        img: ART.fx.glow, x: c.x, y: c.y, vx: 0, vy: 0, g: 0, size: 50, grow: 160,
                        rot: 0, vrot: 0, t: 0, dur: 0.2, alpha: 0.7,
                    });
                    this.cues.push('crystal');
                }
            }
            this.crystalHp[c.side] = c.hp;
        }
        if (this.crystalFlush >= 0.5) {
            this.crystalFlush = 0;
            for (const c of state.crystals) {
                const acc = this.crystalDamage[c.side];
                if (acc <= 0) continue;
                this.crystalDamage[c.side] = 0;
                this.floatText('-' + Math.round(acc), c.x, c.y + 46, '#ff8f80', 12, 0.9);
            }
        }

        // ---- 延时动作 ----
        if (this.timers.length > 0) {
            const due: Timer[] = [];
            const rest: Timer[] = [];
            for (const timer of this.timers) {
                timer.t -= dt;
                (timer.t <= 0 ? due : rest).push(timer);
            }
            this.timers = rest;
            for (const timer of due) timer.run();
        }

        // ---- 推进特效 ----
        this.projectiles = this.projectiles.filter(p => {
            p.t += dt;
            return p.t < p.dur;
        });
        this.particles = this.particles.filter(p => {
            p.t += dt;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vy -= p.g * dt;
            p.size += p.grow * dt;
            p.rot += p.vrot * dt;
            return p.t < p.dur;
        });
        this.rings = this.rings.filter(r => {
            r.t += dt;
            return r.t < r.dur;
        });
        this.texts = this.texts.filter(t => {
            t.t += dt;
            return t.t < t.dur;
        });
        this.deaths = this.deaths.filter(d => {
            d.t += dt;
            return d.t < d.dur;
        });
    }

    // ==================== 绘制 ====================

    private drawBackground(): void {
        const ctx = this.ctx;
        ctx.fillStyle = '#0d1418';
        ctx.fillRect(0, 0, this.pw, this.ph);
        const img = this.assets.get(ART.map);
        if (!img) {
            this.rect(0, 0, WORLD_W, WORLD_H, '#24402c');
            return;
        }
        // 中间是战场；宽屏或高屏时两侧用镜像贴图补满，画面不拉伸
        const w = WORLD_W * this.k;
        const h = WORLD_H * this.k;
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const left = this.ox - w / 2 + dx * w;
                const top = this.oy - h / 2 + dy * h;
                if (left > this.pw || left + w < 0 || top > this.ph || top + h < 0) continue;
                ctx.save();
                ctx.translate(left + w / 2, top + h / 2);
                ctx.scale(dx < 0 ? -1 : 1, dy < 0 ? -1 : 1);
                ctx.drawImage(img, -w / 2, -h / 2, w, h);
                ctx.restore();
            }
        }
        ctx.drawImage(img, this.ox - w / 2, this.oy - h / 2, w, h);
        // 两侧压暗，把注意力留在战场
        ctx.fillStyle = 'rgba(8, 14, 12, 0.35)';
        if (this.ox - w / 2 > 0) {
            ctx.fillRect(0, 0, this.ox - w / 2, this.ph);
            ctx.fillRect(this.ox + w / 2, 0, this.pw - (this.ox + w / 2), this.ph);
        }
    }

    private drawTerrain(): void {
        // 河（沿纵轴贯穿全场）与河岸
        this.rect(MAP_LAYOUT.riverCenterX, 0, MAP_LAYOUT.riverHalfWidth * 2, MAP_LAYOUT.riverHalfLength * 2, 'rgb(28, 56, 96)');
        for (const bankX of [MAP_LAYOUT.riverHalfWidth, -MAP_LAYOUT.riverHalfWidth]) {
            this.rect(bankX, 0, 4, MAP_LAYOUT.riverHalfLength * 2, 'rgb(70, 96, 120)');
        }
        // 战斗道路（盖在河上形成桥）
        this.rect(0, MAP_LAYOUT.roadCenterY, WORLD_W, MAP_LAYOUT.roadHalfHeight * 2, 'rgb(52, 62, 46)');
        // 双方建造区高亮
        for (const zoneY of [175, -175]) {
            this.rect(-330, zoneY, 500, 180, 'rgba(120, 40, 40, 0.18)');
            this.rect(330, zoneY, 500, 180, 'rgba(40, 70, 140, 0.18)');
        }
    }

    private drawPlacement(view: StageView): void {
        if (!view.placing) return;
        const ctx = this.ctx;
        const size = BUILD_GRID.cellSize - 8;
        for (const cell of placementCells(view.state.playerSide)) {
            const free = cellIsFree(view.state, cell);
            const hovered = view.hover !== null && view.hover.x === cell.x && view.hover.y === cell.y;
            const color = free
                ? (view.affordable ? 'rgba(80, 220, 130, 0.24)' : 'rgba(240, 190, 80, 0.24)')
                : 'rgba(240, 90, 80, 0.22)';
            this.rect(cell.x, cell.y, size, size, color);
            if (hovered) {
                ctx.strokeStyle = free ? '#7dffb0' : '#ff8f80';
                ctx.lineWidth = Math.max(2, 2.5 * this.k);
                ctx.strokeRect(this.sx(cell.x - size / 2), this.sy(cell.y + size / 2), size * this.k, size * this.k);
            }
        }
        if (view.hover) {
            const art = view.placing === 'academy' ? ART.academy
                : view.placing === 'aura' ? ART.aura
                    : ART.factory(view.placing);
            if (!this.sprite(art, view.hover.x, view.hover.y, 50, false, 0.6)) {
                this.circle(view.hover.x, view.hover.y, 22, 'rgba(255, 255, 255, 0.3)');
            }
        }
    }

    private drawSelection(view: StageView): void {
        const sel = view.selected;
        if (!sel) return;
        const s = view.state;
        const ctx = this.ctx;
        let x = 0;
        let y = 0;
        let radius = 26;
        let range = 0;
        let side: Side = 'red';
        if (sel.kind === 'unit') {
            const u = s.units.find(item => item.id === sel.id);
            const fx = this.unitFx.get(sel.id);
            if (!u || !fx) return;
            x = fx.x; y = fx.y; radius = 22; range = u.range; side = u.side;
        } else if (sel.kind === 'building') {
            const b = s.buildings.find(item => item.id === sel.id);
            if (!b) return;
            x = b.x; y = b.y; radius = 30; side = b.side;
        } else if (sel.kind === 'tower') {
            const t = s.towers.find(item => item.id === sel.id);
            if (!t) return;
            x = t.x; y = t.y; radius = 28; range = t.range; side = t.side;
        } else {
            const c = s.crystals.find(item => item.id === sel.id);
            if (!c) return;
            x = c.x; y = c.y; radius = 46; side = c.side;
        }
        ctx.lineWidth = Math.max(1.5, 2 * this.k);
        this.ellipse(x, y, radius, radius, SIDE_SOLID[side], true);
        if (range > 0) {
            ctx.setLineDash([6 * this.k, 5 * this.k]);
            ctx.lineWidth = Math.max(1, 1.4 * this.k);
            this.ellipse(x, y, range, range, 'rgba(255, 255, 255, 0.45)', true);
            ctx.setLineDash([]);
        }
    }

    private drawStructureArt(path: string, x: number, y: number, size: number, scale: number, side: Side): void {
        if (!this.sprite(path, x, y, size * scale, side === 'blue', 1)) {
            this.circle(x, y, (size * scale) / 2.4, side === 'red' ? '#c9544a' : '#4a78c9');
        }
    }

    private drawCrystals(view: StageView): void {
        const s = view.state;
        const sudden = s.time >= 300;
        for (const c of s.crystals) {
            const pulse = 0.5 + 0.5 * Math.sin(s.time * 6);
            if (sudden) this.circle(c.x, c.y, 58 + pulse * 6, `rgba(255, 60, 40, ${0.18 + pulse * 0.14})`);
            if (c.shield > 0) this.circle(c.x, c.y, 52 + pulse * 3, `rgba(110, 190, 255, ${0.22 + pulse * 0.1})`);
            this.drawStructureArt(ART.hq(s.factions[c.side]), c.x, c.y, 80, 1, c.side);
            this.bar(c.x, c.y + 52, 70, 6, c.hp / c.maxHp, c.shield / c.maxHp);
        }
    }

    private drawTowers(view: StageView): void {
        const s = view.state;
        for (const t of s.towers) {
            const fx = this.structureFx.get(t.id);
            const scale = fx ? easeOutBack(fx.spawn) : 1;
            const size = t.kind === 'aura' ? 50 : 44;
            if (t.kind === 'aura') {
                // 光环范围提示（很淡的圆）
                this.ellipse(t.x, t.y, AURA_TOWER_CONFIG.buffRadius, AURA_TOWER_CONFIG.buffRadius, 'rgba(120, 220, 255, 0.05)');
            }
            this.drawStructureArt(t.kind === 'aura' ? ART.aura : ART.tower, t.x, t.y, size, scale, t.side);
            if (t.hp < t.maxHp) this.bar(t.x, t.y + size / 2 + 8, 36, 4, t.hp / t.maxHp);
        }
    }

    private drawBuildings(view: StageView): void {
        const s = view.state;
        for (const b of s.buildings) {
            const fx = this.structureFx.get(b.id);
            const scale = fx ? easeOutBack(fx.spawn) : 1;
            const academy = b.kind === 'academy';
            const art = academy ? ART.academy : b.unitType ? ART.factory(b.unitType) : ART.factory('tank');
            const size = academy ? 54 : 50;
            const closed = b.disabledUntil !== undefined && b.disabledUntil > s.time;
            this.drawStructureArt(art, b.x, b.y, size, scale, b.side);
            if (closed) {
                this.circle(b.x, b.y, 22, 'rgba(0, 0, 0, 0.45)');
                this.label('停业', b.x, b.y, 13, '#ffd666');
            }
            if (b.hp < b.maxHp) this.bar(b.x, b.y + size / 2 + 8, 42, 4, b.hp / b.maxHp);
            if (!academy && b.level > 1) {
                this.label(b.level === 2 ? '★' : '★★', b.x, b.y - size / 2 - 6, 13, '#ffd666');
            }
        }
    }

    private drawUnits(view: StageView): void {
        const s = view.state;
        // 按纵坐标从远到近画，单位之间遮挡自然
        const list = s.units.slice().sort((a, b) => b.y - a.y);
        for (const u of list) {
            const fx = this.unitFx.get(u.id);
            if (!fx) continue;
            const size = UNIT_SIZE[u.type] * (LEVEL_SCALE[u.level] ?? 1);
            const scale = easeOutBack(fx.spawn);
            const lungeP = fx.lunge > 0 ? Math.sin(Math.PI * (1 - fx.lunge / 0.24)) : 0;
            const x = fx.x + fx.lungeDx * lungeP * 12;
            const y = fx.y + fx.lungeDy * lungeP * 12 + Math.sin(fx.walk) * 1.4;
            this.ellipse(fx.x, fx.y - size * 0.42, 15, 5, SIDE_RING[u.side]);
            if (!this.sprite(ART.unit(s.factions[u.side], u.type), x, y, size * scale, u.side === 'blue', 1)) {
                this.circle(x, y, (size * scale) / 2.6, SIDE_SOLID[u.side]);
            }
            if (fx.flash > 0) this.circle(x, y, size * 0.42, 'rgba(255, 255, 255, 0.55)');
            if (u.hp < u.maxHp || u.shield > 0) {
                this.bar(fx.x, fx.y + size / 2 + 6, 24, 3, u.hp / u.maxHp, u.shield / u.maxHp);
            }
            if (u.stunDur > 0) this.label('定', fx.x, fx.y + size / 2 + 16, 11, '#ffe066');
            else if (u.slowDur > 0) this.label('缓', fx.x, fx.y + size / 2 + 16, 11, '#9fd0ff');
            if (u.level > 1) this.label(u.level === 2 ? '★' : '★★', fx.x, fx.y - size / 2 - 6, 10, '#ffd666');
        }
    }

    private drawEffects(): void {
        const ctx = this.ctx;
        // 范围冲击环（贴地椭圆）
        for (const r of this.rings) {
            const p = r.t / r.dur;
            const radius = r.radius * (0.35 + 0.65 * p);
            ctx.globalAlpha = 1 - p;
            ctx.lineWidth = Math.max(1.5, 3 * this.k);
            this.ellipse(r.x, r.y, radius, radius * 0.55, r.color, true);
        }
        ctx.globalAlpha = 1;
        // 弹道
        for (const p of this.projectiles) {
            const t = clamp01(p.t / p.dur);
            const x = p.sx + (p.tx - p.sx) * t;
            const y = p.sy + (p.ty - p.sy) * t;
            const lift = p.arc * 4 * t * (1 - t);
            if (p.arc > 0) this.ellipse(x, y, 8, 3, 'rgba(0, 0, 0, 0.28)');
            const img = this.assets.get(p.img);
            const size = p.size * this.k;
            const angle = Math.atan2(-(p.ty - p.sy), p.tx - p.sx);
            ctx.save();
            ctx.translate(this.sx(x), this.sy(y + lift));
            ctx.rotate(p.spin !== 0 ? p.t * p.spin : angle);
            if (img) ctx.drawImage(img, -size / 2, -size / 2, size, size);
            else {
                ctx.fillStyle = '#ffe9b0';
                ctx.beginPath();
                ctx.arc(0, 0, size / 3, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        }
        // 粒子
        for (const p of this.particles) {
            const img = this.assets.get(p.img);
            if (!img) continue;
            const size = p.size * this.k;
            ctx.save();
            ctx.globalAlpha = clamp01(p.alpha * (1 - p.t / p.dur));
            ctx.translate(this.sx(p.x), this.sy(p.y));
            ctx.rotate(p.rot);
            ctx.drawImage(img, -size / 2, -size / 2, size, size);
            ctx.restore();
        }
        // 死亡弹飞：抛物线 + 旋转 + 淡出
        for (const d of this.deaths) {
            const p = d.t / d.dur;
            const img = this.assets.get(d.img);
            if (!img) continue;
            const x = d.x + d.vx * p;
            const y = d.y + 150 * p - 190 * p * p;
            const size = 30 * this.k * (1 - p * 0.3);
            ctx.save();
            ctx.globalAlpha = 1 - p * p;
            ctx.translate(this.sx(x), this.sy(y));
            ctx.rotate(p * 5 * (d.vx >= 0 ? 1 : -1));
            if (d.flip) ctx.scale(-1, 1);
            ctx.drawImage(img, -size / 2, -size / 2, size, size);
            ctx.restore();
        }
        // 跳字
        for (const t of this.texts) {
            const p = t.t / t.dur;
            const ctx2 = this.ctx;
            ctx2.globalAlpha = p < 0.6 ? 1 : 1 - (p - 0.6) / 0.4;
            this.label(t.text, t.x, t.y + p * 28, t.size, t.color);
            ctx2.globalAlpha = 1;
        }
    }

    /** 画一帧 */
    render(view: StageView): void {
        const ctx = this.ctx;
        ctx.globalAlpha = 1;
        // 静态背景用预渲染缓存：一次贴图替代每帧 3~9 张大图重画
        if (this.bg) ctx.drawImage(this.bg, 0, 0);
        else {
            this.drawBackground();
            this.drawTerrain();
        }
        this.drawPlacement(view);
        this.drawSelection(view);
        this.drawCrystals(view);
        this.drawTowers(view);
        this.drawBuildings(view);
        this.drawUnits(view);
        this.drawEffects();
    }

    // ==================== 点击命中 ====================

    /** 世界坐标点中了哪个实体（按单位 → 建筑 → 塔 → 水晶的顺序） */
    hitTest(state: Readonly<GameState>, point: Position): Selected | null {
        const near = (x: number, y: number, r: number): boolean =>
            Math.abs(point.x - x) <= r && Math.abs(point.y - y) <= r;
        for (const u of state.units) {
            const fx = this.unitFx.get(u.id);
            if (fx && near(fx.x, fx.y, 22)) return { kind: 'unit', id: u.id };
        }
        for (const b of state.buildings) {
            if (near(b.x, b.y, 30)) return { kind: 'building', id: b.id };
        }
        for (const t of state.towers) {
            if (near(t.x, t.y, 28)) return { kind: 'tower', id: t.id };
        }
        for (const c of state.crystals) {
            if (near(c.x, c.y, 46)) return { kind: 'crystal', id: c.id };
        }
        return null;
    }

    /** 取某个单位的渲染位置（表现层用） */
    unitRenderPos(id: string): Position | null {
        const fx = this.unitFx.get(id);
        return fx ? { x: fx.x, y: fx.y } : null;
    }
}
