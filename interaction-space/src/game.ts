/**
 * 对局控制器：把规则核心、战场渲染、界面和音频接在一起
 *
 * 规则全部由 GameEngine 执行，这里只做：
 * - 固定步长推进（1/30 秒），渲染按屏幕刷新率
 * - 输入（点选建筑 → 点格子放置、点实体查看信息、键盘快捷键）
 * - 阶段切换（选卡暂停、结算）、存档与解锁登记、新手引导
 */

import { BUILDING_CONFIG } from '../../assets/scripts/config/building-config';
import { CARD_CONFIG, NEUTRAL_CARDS } from '../../assets/scripts/config/card-config';
import { FACTION_CONFIG, FACTION_IDS } from '../../assets/scripts/config/faction-config';
import { GAME_CONFIG } from '../../assets/scripts/config/game-config';
import { UNIT_CONFIG } from '../../assets/scripts/config/unit-config';
import { GameEngine } from '../../assets/scripts/core/game-engine';
import { MathRandomSource } from '../../assets/scripts/core/random';
import { saveFromState } from '../../assets/scripts/core/save-system';
import { quoteBuild } from '../../assets/scripts/core/systems/building-system';
import {
    cardUnlockRequirement, loadProfile, recordCardUse, recordMatchEnd, saveProfile, unlockedCardIds,
    type PlayerProfile,
} from '../../assets/scripts/core/unlock-system';
import { cellIsFree, placementCells, snapBuildCell } from '../../assets/scripts/input/build-placement';
import type { BuildingItemId, Difficulty, FactionId, GameState, Position } from '../../assets/scripts/core/types';
import { AudioManager, type Assets } from './assets';
import { Stage, type Selected } from './stage';
import { TEXT } from './text';
import { UI, type InfoModel } from './ui';
import { TECH_TIPS, UNIT_TIPS, tipFor } from './unit-tips';

/** 逻辑步长：规则按固定 1/30 秒推进，保证不同帧率下结果一致 */
const LOGIC_DT = 1 / 30;
/** 单帧最多补几步（卡顿后不追帧过多） */
const MAX_STEPS = 12;
/** 选卡倒计时（秒）：超时自动选第一张，避免卡在选卡界面 */
const CARD_TIMEOUT = 15;
/** 新手引导最长显示时间（秒） */
const TUTORIAL_TIMEOUT = 60;
/** 决战时刻提前多少秒预警 */
const SUDDEN_WARN_AHEAD = 15;

/**
 * 自检构建标记：只有用 `node interaction-space/tools/build.mjs --selftest` 打包时才为 true。
 * 自检构建会自动造一座工厂、触发一次选卡、强制结束对局，用来快速走一遍界面流程。
 */
declare const __SELFTEST__: boolean;

const UI_KEY = 'fww_ui';
const MUTE_KEY = 'fww_muted';
const TUTORIAL_KEY = 'fww_tutorial_done';
const FACTORY_ORDER: BuildingItemId[] = ['tank', 'ranged', 'aoe', 'rush', 'siege'];

/** 读写本地存储（容器里可能不可用，统一兜底） */
function readStore(key: string): string {
    try {
        return localStorage.getItem(key) ?? '';
    } catch {
        return '';
    }
}

function writeStore(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        // 无本地存储时静默降级
    }
}

export class Game {
    private canvas: HTMLCanvasElement;
    private engine = new GameEngine(new MathRandomSource());
    private profile: PlayerProfile = loadProfile();
    private stage: Stage;
    private ui: UI;
    private audio = new AudioManager();

    private last = 0;
    private acc = 0;
    private paused = false;
    /** 是否处于一局对战中（返回主页后为 false，后台不再推进规则） */
    private inMatch = false;
    /** 开局次数：战斗背景音乐两首轮换用 */
    private battleRound = 0;

    private placing: BuildingItemId | null = null;
    private hover: Position | null = null;
    private affordable = true;
    private selected: Selected | null = null;

    // 上一帧快照（用于差异检测）
    private prevWave = 0;
    private prevGold = 0;
    private prevKills = 0;
    private suddenWarned = false;
    private suddenStarted = false;
    private debtCount = 0;
    private debtWarned = false;

    private cardShown = false;
    private cardLeft = CARD_TIMEOUT;
    private endShown = false;
    private matchRecorded = false;

    private tutorialStep = -1;
    private tutorialLeft = 0;

    // 自检流程（仅自检构建启用）
    private selfTestStage = -1;
    private selfTestClock = 0;

    constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement, assets: Assets) {
        this.canvas = canvas;
        this.stage = new Stage(canvas, assets);
        this.ui = new UI(uiRoot, {
            click: () => {
                this.audio.play('click');
                // 第一次任意点击后才有播放权限，趁机把主页音乐放起来
                this.ensureHomeMusic();
            },
            start: (faction, difficulty) => this.startMatch(faction, difficulty),
            openProfile: () => this.ui.showProfile(this.profile),
            closeProfile: () => this.backFromProfile(),
            build: itemId => this.onBuild(itemId),
            research: () => this.onResearch(),
            shield: () => this.onShield(),
            upgrade: buildingId => this.onUpgrade(buildingId),
            pickCard: cardId => this.pickCard(cardId),
            togglePause: () => this.togglePause(),
            toggleMute: () => this.toggleMute(),
            resume: () => this.togglePause(),
            restart: () => this.startMatch(this.ui.getSelection().faction, this.ui.getSelection().difficulty),
            home: () => this.goHome(),
            again: () => this.startMatch(this.ui.getSelection().faction, this.ui.getSelection().difficulty),
            closeInfo: () => { this.selected = null; },
        });
        this.audio.load();
        this.audio.setMuted(readStore(MUTE_KEY) === '1');
        this.restoreSettings();
        this.bindInput();
        this.onResize();
        // 部分容器旋转屏幕后不派发 window resize，补听方向变化与可视视口变化，保证界面缩放不错位
        window.addEventListener('orientationchange', () => this.onResize());
        window.visualViewport?.addEventListener('resize', () => this.onResize());
    }

    /** 资源就绪后调用：进入开始界面并启动主循环 */
    boot(): void {
        this.ui.setLoading(null);
        this.ui.showStart();
        requestAnimationFrame(this.frame);
    }

    // ==================== 设置与存档 ====================

    private restoreSettings(): void {
        try {
            const raw = readStore(UI_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw) as { faction?: string; difficulty?: string };
            const faction = FACTION_IDS.find(id => id === parsed.faction);
            const difficulty: Difficulty | undefined = parsed.difficulty === 'easy' || parsed.difficulty === 'hard' ? parsed.difficulty : 'normal';
            this.ui.setSelection(faction ?? 'fruit', difficulty ?? 'normal');
        } catch {
            // 存档损坏时用默认值
        }
    }

    private saveSettings(faction: FactionId, difficulty: Difficulty): void {
        writeStore(UI_KEY, JSON.stringify({ faction, difficulty }));
    }

    private toggleMute(): void {
        const muted = !this.audio.isMuted();
        this.audio.setMuted(muted);
        writeStore(MUTE_KEY, muted ? '1' : '0');
    }

    // ==================== 主循环 ====================

    /** 帧率滑动平均值（用于自动降级特效） */
    private fpsAvg = 60;
    /** 是否已进入精简特效模式 */
    private lowFxOn = false;
    /** 帧率评估倒计时（秒）：每秒评估一次，避免频繁切换 */
    private fpsCheckCd = 0;

    /** 监测帧率：持续低于 40 帧时切换精简特效，恢复到 52 帧以上再退出（滞回防抖） */
    private watchPerformance(dt: number): void {
        if (dt <= 0) return;
        this.fpsAvg += (1 / dt - this.fpsAvg) * 0.08;
        this.fpsCheckCd -= dt;
        if (this.fpsCheckCd > 0) return;
        this.fpsCheckCd = 1;
        const low = this.lowFxOn ? this.fpsAvg < 52 : this.fpsAvg < 40;
        if (low !== this.lowFxOn) {
            this.lowFxOn = low;
            this.stage.setLowFx(low);
        }
    }

    private frame = (ts: number): void => {
        const now = ts / 1000;
        let dt = this.last === 0 ? 0 : now - this.last;
        this.last = now;
        if (dt > 0.25) dt = 0.25;
        this.watchPerformance(dt);
        this.tick(dt);
        requestAnimationFrame(this.frame);
    };

    private tick(dt: number): void {
        const s = this.engine.state;
        if (this.inMatch && s.phase === 'playing' && !this.paused) {
            this.acc += dt;
            let steps = 0;
            while (this.acc >= LOGIC_DT && steps < MAX_STEPS) {
                this.engine.step(LOGIC_DT);
                this.acc -= LOGIC_DT;
                steps++;
            }
            if (steps === MAX_STEPS) this.acc = 0;
            this.stage.consumeFx(this.engine.drainFx());
            this.afterStep(s);
        }

        this.stage.sync(s, this.paused || !this.inMatch ? 0 : dt);
        for (const cue of this.stage.takeCues()) this.audio.play(cue);

        if (this.inMatch) {
            this.handlePhase(s, dt);
            this.updateTutorial(s, dt);
        }
        if (__SELFTEST__) this.runSelfTest(dt);
        if (this.placing) this.affordable = quoteBuild(s, s.playerSide, this.placing).ok;
        this.ui.refreshHud(s, this.placing, this.audio.isMuted());
        this.refreshInfo(s);
        this.stage.render({
            state: s,
            placing: this.placing,
            hover: this.hover,
            selected: this.selected,
            affordable: this.affordable,
        });
    }

    /** 规则推进后的差异检测：波次横幅、金币跳字、击败音效、决战时刻、债券到期 */
    private afterStep(s: Readonly<GameState>): void {
        const side = s.playerSide;

        if (s.wave > this.prevWave) {
            this.prevWave = s.wave;
            this.ui.showBanner(TEXT.banner.wave(s.wave), false, 1600);
        }

        const gold = s.gold[side];
        const diff = Math.floor(gold) - Math.floor(this.prevGold);
        if (diff > 0) {
            this.stage.floatText('+' + diff, -500, 300, '#ffd666', 14, 0.9);
            this.audio.play('coin');
        } else if (diff < 0) {
            this.stage.floatText(diff + '金', -500, 300, '#ff8f80', 13, 0.8);
        }
        this.prevGold = gold;

        const kills = s.stats.kills[side];
        if (kills > this.prevKills) {
            this.prevKills = kills;
            this.audio.play('kill');
        }

        if (!this.suddenWarned && s.time >= GAME_CONFIG.suddenDeathTime - SUDDEN_WARN_AHEAD) {
            this.suddenWarned = true;
            this.ui.showBanner(TEXT.banner.suddenSoon, true, 2600);
        }
        if (!this.suddenStarted && s.time >= GAME_CONFIG.suddenDeathTime) {
            this.suddenStarted = true;
            this.ui.showBanner(TEXT.banner.sudden, true, 3200);
            this.audio.play('sudden');
            // 决战时刻换成更紧张的曲子
            this.audio.startMusic('sudden');
        }

        const debts = s.tempBuffs.filter(b => b.type === 'debt');
        if (debts.length > 0 && !this.debtWarned && debts.some(b => b.dur <= 10)) {
            this.debtWarned = true;
            this.ui.showBanner(TEXT.banner.debtSoon, true, 2600);
        }
        if (this.debtCount > 0 && debts.length === 0) {
            this.debtWarned = false;
            this.ui.showBanner(TEXT.banner.debtDone, false, 2200);
        }
        this.debtCount = debts.length;
    }

    /** 阶段切换：选卡暂停 → 弹出卡牌；结束 → 结算 */
    private handlePhase(s: Readonly<GameState>, dt: number): void {
        if (s.phase === 'card-pause') {
            if (!this.cardShown && s.cards.offers.length > 0) {
                this.cardShown = true;
                this.cardLeft = CARD_TIMEOUT;
                this.cancelPlacement();
                this.selected = null;
                this.ui.showCards(s.cards.offers);
            }
            if (this.cardShown) {
                this.cardLeft -= dt;
                this.ui.updateCardCountdown(this.cardLeft);
                if (this.cardLeft <= 0) this.pickCard(s.cards.offers[0].id);
            }
        } else {
            this.cardShown = false;
        }
        if (s.phase === 'ended' && !this.endShown) this.finishMatch(s);
    }

    // ==================== 对局流程 ====================

    private startMatch(faction: FactionId, difficulty: Difficulty): void {
        this.engine.reset({ playerFaction: faction, difficulty, cardUnlocks: unlockedCardIds(this.profile) });
        const s = this.engine.state;
        this.inMatch = true;
        this.stage.reset();
        this.paused = false;
        this.placing = null;
        this.hover = null;
        this.selected = null;
        this.acc = 0;
        this.prevWave = s.wave;
        this.prevGold = s.gold[s.playerSide];
        this.prevKills = s.stats.kills[s.playerSide];
        this.suddenWarned = false;
        this.suddenStarted = false;
        this.debtCount = 0;
        this.debtWarned = false;
        this.cardShown = false;
        this.endShown = false;
        this.matchRecorded = false;
        this.ui.setSelection(faction, difficulty);
        this.saveSettings(faction, difficulty);
        this.ui.hideScreens();
        this.ui.setPage('factory');
        this.ui.setBattleVisible(true);
        // 战斗音乐两首轮换，避免长时间单曲听腻
        this.battleRound++;
        this.audio.startMusic(this.battleRound % 2 === 1 ? 'battleA' : 'battleB');
        this.startTutorial();
        this.selfTestStage = __SELFTEST__ ? 0 : -1;
        this.selfTestClock = 0;
    }

    /** 自检流程：2 秒自动造厂 → 10 秒触发选卡 → 16 秒强制获胜（仅自检构建） */
    private runSelfTest(dt: number): void {
        if (this.selfTestStage < 0) return;
        this.selfTestClock += dt;
        const s = this.engine.state;
        if (this.selfTestStage === 0 && this.selfTestClock > 2) {
            this.selfTestStage = 1;
            const cell = placementCells(s.playerSide).find(item => cellIsFree(s, item));
            if (cell) this.engine.execute({ type: 'build', itemId: 'tank', position: cell });
        } else if (this.selfTestStage === 1 && this.selfTestClock > 10) {
            this.selfTestStage = 2;
            this.engine.debugTriggerCardChoice();
        } else if (this.selfTestStage === 2 && this.selfTestClock > 16 && s.phase === 'playing') {
            this.selfTestStage = 3;
            this.engine.debugForceEnd(s.playerSide);
        }
    }

    private goHome(): void {
        const { faction, difficulty } = this.ui.getSelection();
        // 回到主页就结束这一局：换成空的初始状态，后台不再推进规则
        this.inMatch = false;
        this.paused = false;
        this.placing = null;
        this.selected = null;
        this.engine.reset({ playerFaction: faction, difficulty });
        this.stage.reset();
        this.ui.setBattleVisible(false);
        this.ui.showStart();
        this.ensureHomeMusic();
    }

    /** 确保主页音乐在响（没有播放权限时会静默失败，等下一次点击再试） */
    private ensureHomeMusic(): void {
        if (!this.audio.musicPlaying()) this.audio.startMusic('home');
    }

    private backFromProfile(): void {
        const s = this.engine.state;
        if (s.phase === 'ended') this.ui.showEnd(this.endModel(s));
        else this.ui.showStart();
    }

    private endModel(s: Readonly<GameState>) {
        const result = s.stats.result;
        // 双方水晶同时归零时，把判定依据讲清楚
        const reason = result?.reason === 'both-zero'
            ? result.tieBreak === 'kills' ? TEXT.end.tieKills
                : result.tieBreak === 'gold' ? TEXT.end.tieGold
                    : TEXT.end.tiePlayer
            : undefined;
        return {
            won: !!result && result.winner === s.playerSide,
            stars: result?.stars ?? 1,
            kills: s.stats.kills[s.playerSide],
            gold: result?.playerGold ?? 0,
            duration: result?.duration ?? s.time,
            wave: s.wave,
            reason,
        };
    }

    private finishMatch(s: Readonly<GameState>): void {
        this.endShown = true;
        const result = s.stats.result;
        if (!result) return;
        const won = result.winner === s.playerSide;
        this.cancelPlacement();
        this.selected = null;
        this.audio.stopMusic();
        this.audio.play(won ? 'victory' : 'defeat');

        const isNewBest = saveFromState(result, s.stats.kills, s.factions[s.playerSide], s.difficulty);
        if (!this.matchRecorded) {
            this.matchRecorded = true;
            const unlocks = recordMatchEnd(this.profile, won);
            saveProfile(this.profile);
            for (const id of unlocks) {
                this.ui.toast(TEXT.end.unlock(this.cardName(id), cardUnlockRequirement(id) ?? 0), 4200);
            }
        }
        this.ui.showEnd(this.endModel(s));
        if (isNewBest) this.ui.toast(TEXT.end.newBest, 3200);
    }

    /** 卡牌 id → 卡牌名（解锁提示用） */
    private cardName(cardId: string): string {
        for (const faction of FACTION_IDS) {
            const found = CARD_CONFIG[faction].find(c => c.id === cardId);
            if (found) return found.name;
        }
        return NEUTRAL_CARDS.find(c => c.id === cardId)?.name ?? '';
    }

    private pickCard(cardId: string): void {
        const result = this.engine.execute({ type: 'choose-card', cardId });
        if (!result.ok) return;
        recordCardUse(this.profile, cardId);
        saveProfile(this.profile);
        this.cardShown = false;
        this.ui.hideScreens();
        this.audio.play('card');
    }

    private togglePause(): void {
        if (!this.inMatch || this.engine.state.phase !== 'playing') return;
        this.paused = !this.paused;
        if (this.paused) this.ui.showPause();
        else this.ui.hideScreens();
    }

    // ==================== 建造与科技 ====================

    private canAct(): boolean {
        return this.inMatch && this.engine.state.phase === 'playing' && !this.paused;
    }

    private cancelPlacement(): void {
        this.placing = null;
        this.hover = null;
        this.ui.hint(null);
    }

    private onBuild(itemId: BuildingItemId): void {
        if (!this.canAct()) return;
        const s = this.engine.state;
        const quote = quoteBuild(s, s.playerSide, itemId);
        if (quote.ok === false) {
            this.ui.toast(quote.message);
            return;
        }
        if (this.placing === itemId) {
            this.cancelPlacement();
            this.ui.toast(TEXT.build.cancel, 1200);
            return;
        }
        this.selected = null;
        this.placing = itemId;
        this.ui.hint(TEXT.build.hint(BUILDING_CONFIG[itemId].name));
        if (itemId === 'academy' || itemId === 'aura') this.ui.setPage('tech');
        else this.ui.setPage('factory');
    }

    private onResearch(): void {
        if (!this.canAct()) return;
        const result = this.engine.execute({ type: 'research' });
        this.ui.toast(result.message ?? '');
        if (result.ok) this.audio.play('upgrade');
    }

    private onShield(): void {
        if (!this.canAct()) return;
        const result = this.engine.execute({ type: 'shield' });
        this.ui.toast(result.message ?? '');
        if (result.ok) this.audio.play('upgrade');
    }

    private onUpgrade(buildingId: string): void {
        if (!this.canAct()) return;
        const result = this.engine.execute({ type: 'upgrade', buildingId });
        this.ui.toast(result.message ?? '');
        if (result.ok) this.audio.play('upgrade');
    }

    /** 点击战场：放置建筑或选中实体 */
    private onTap(point: Position): void {
        if (!this.canAct()) return;
        const s = this.engine.state;
        if (this.placing) {
            const cell = snapBuildCell(s.playerSide, point);
            if (!cell) {
                this.ui.toast(TEXT.build.outside, 1500);
                return;
            }
            if (!cellIsFree(s, cell)) {
                this.ui.toast(TEXT.build.occupied, 1500);
                return;
            }
            const result = this.engine.execute({ type: 'build', itemId: this.placing, position: cell });
            this.ui.toast(result.message ?? '', 1800);
            if (result.ok) {
                this.audio.play('build');
                this.cancelPlacement();
            }
            return;
        }
        this.selected = this.stage.hitTest(s, point);
    }

    /** 实体信息条 */
    private refreshInfo(s: Readonly<GameState>): void {
        const sel = this.selected;
        if (!sel) {
            this.ui.info(null);
            return;
        }
        let model: InfoModel | null = null;
        if (sel.kind === 'unit') {
            const u = s.units.find(item => item.id === sel.id);
            if (u) {
                const conf = UNIT_CONFIG[u.type];
                const tip = UNIT_TIPS[u.type];
                const elite = u.statLevel ?? u.level;
                model = {
                    title: TEXT.info.elite(elite) + conf.name,
                    stats: `${TEXT.info.hp} ${Math.max(0, Math.ceil(u.hp))}/${u.maxHp} · ${TEXT.info.atk} ${Math.round(u.atk)} · ${TEXT.info.range} ${u.range}`,
                    tip: `${tip.strong}；${tip.weak}`,
                };
            }
        } else if (sel.kind === 'building') {
            const b = s.buildings.find(item => item.id === sel.id);
            if (b) {
                const academy = b.kind === 'academy';
                const conf = academy ? BUILDING_CONFIG.academy : BUILDING_CONFIG[b.unitType ?? 'tank'];
                model = {
                    title: academy ? conf.name : `${conf.name} · ${TEXT.upgrade.level(b.level)}`,
                    stats: `${TEXT.info.hp} ${Math.max(0, Math.ceil(b.hp))}/${b.maxHp}`
                        + (b.disabledUntil !== undefined && b.disabledUntil > s.time ? ` · ${TEXT.info.closed}` : ''),
                    tip: academy ? TECH_TIPS.academy : tipFor(b.unitType ?? 'tank'),
                };
                if (b.side === s.playerSide && !academy) {
                    const up = this.ui.upgradeText(b.level, s.academyLevel[b.side], s.gold[b.side]);
                    model.upgrade = { buildingId: b.id, text: up.text, enabled: up.enabled && this.canAct() };
                }
            }
        } else if (sel.kind === 'tower') {
            const t = s.towers.find(item => item.id === sel.id);
            if (t) {
                model = {
                    title: t.kind === 'aura' ? TEXT.info.auraTower : TEXT.info.baseTower,
                    stats: `${TEXT.info.hp} ${Math.max(0, Math.ceil(t.hp))}/${t.maxHp} · ${TEXT.info.atk} ${t.atk} · ${TEXT.info.range} ${t.range}`,
                    tip: t.kind === 'aura' ? TECH_TIPS.aura : undefined,
                };
            }
        } else {
            const c = s.crystals.find(item => item.id === sel.id);
            if (c) {
                model = {
                    title: TEXT.info.crystal,
                    stats: `${TEXT.info.hp} ${Math.max(0, Math.ceil(c.hp))}/${c.maxHp}`
                        + (c.shield > 0 ? ` · ${TEXT.info.shield} ${Math.ceil(c.shield)}` : ''),
                };
            }
        }
        if (!model) this.selected = null;
        this.ui.info(model);
    }

    // ==================== 新手引导 ====================

    private startTutorial(): void {
        if (readStore(TUTORIAL_KEY) === '1') {
            this.tutorialStep = -1;
            this.ui.guide(null);
            return;
        }
        this.tutorialStep = 0;
        this.tutorialLeft = TUTORIAL_TIMEOUT;
    }

    private updateTutorial(s: Readonly<GameState>, dt: number): void {
        if (this.tutorialStep < 0) return;
        this.tutorialLeft -= dt;
        if (this.tutorialLeft <= 0 || s.phase === 'ended') {
            this.tutorialStep = -1;
            this.ui.guide(null);
            return;
        }
        const factories = s.buildings.filter(b => b.side === s.playerSide && b.kind !== 'academy').length;
        if (this.tutorialStep === 0) {
            // 底部建造栏加高后，气泡往上挪一点避免被盖住
            this.ui.guide(TEXT.tutorial.pick, 170, 450, true);
            if (this.placing) this.tutorialStep = 1;
        } else if (this.tutorialStep === 1) {
            this.ui.guide(TEXT.tutorial.place, 232, 112, true);
            if (factories > 0) this.tutorialStep = 2;
        } else {
            // 气泡指向己方第一座兵工厂
            const first = s.buildings.find(b => b.side === s.playerSide && b.kind !== 'academy');
            const gx = first ? Math.min(820, Math.max(140, 480 + first.x * 0.75)) : 255;
            const gy = first ? 270 - (first.y + 46) * 0.75 : 250;
            this.ui.guide(TEXT.tutorial.wait, gx, gy, true);
            if (s.units.some(u => u.side === s.playerSide)) {
                this.tutorialStep = -1;
                this.ui.guide(null);
                this.ui.toast(TEXT.tutorial.done, 2200);
                writeStore(TUTORIAL_KEY, '1');
            }
        }
    }

    // ==================== 输入 ====================

    private bindInput(): void {
        let downX = 0;
        let downY = 0;
        let downId = -1;
        const canvas = this.canvas;
        canvas.addEventListener('pointerdown', event => {
            downX = event.clientX;
            downY = event.clientY;
            downId = event.pointerId;
        });
        canvas.addEventListener('pointermove', event => {
            if (!this.placing) return;
            const rect = canvas.getBoundingClientRect();
            const point = this.stage.toWorld(event.clientX - rect.left, event.clientY - rect.top);
            this.hover = snapBuildCell(this.engine.state.playerSide, point);
        });
        canvas.addEventListener('pointerup', event => {
            // 只把"几乎没移动"的按压当作点击，拖动不算
            if (event.pointerId !== downId) return;
            if (Math.hypot(event.clientX - downX, event.clientY - downY) > 14) return;
            const rect = canvas.getBoundingClientRect();
            this.onTap(this.stage.toWorld(event.clientX - rect.left, event.clientY - rect.top));
        });
        canvas.addEventListener('pointerleave', () => { this.hover = null; });
        canvas.addEventListener('contextmenu', event => event.preventDefault());
        window.addEventListener('keydown', event => this.onKey(event));
        window.addEventListener('resize', () => this.onResize());
        document.addEventListener('visibilitychange', () => {
            // 切到后台时自动暂停
            if (document.hidden && this.inMatch && this.engine.state.phase === 'playing' && !this.paused) this.togglePause();
        });
    }

    private onKey(event: KeyboardEvent): void {
        const key = event.key;
        if (key === 'Escape') {
            if (this.placing) this.cancelPlacement();
            else if (this.selected) this.selected = null;
            else this.togglePause();
            return;
        }
        if (key === ' ' || key === 'Spacebar') {
            event.preventDefault();
            this.togglePause();
            return;
        }
        if (key === 'm' || key === 'M') {
            this.toggleMute();
            return;
        }
        const index = ['1', '2', '3', '4', '5'].indexOf(key);
        if (index >= 0 && this.canAct()) this.onBuild(FACTORY_ORDER[index]);
    }

    private onResize(): void {
        const unit = this.stage.resize();
        // 1rem = 10 个界面单位，界面按 960×540 等比缩放
        document.documentElement.style.fontSize = `${unit * 10}px`;
    }

    /** 当前阵营（测试与调试用） */
    get factionName(): string {
        return FACTION_CONFIG[this.engine.state.factions[this.engine.state.playerSide]].name;
    }
}
