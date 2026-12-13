/**
 * 界面层（DOM）
 *
 * 顶栏、建造栏、横幅、提示、弹层（开始 / 选卡 / 暂停 / 结算 / 档案图鉴）全部用 DOM 绘制：
 * - 不使用浏览器原生对话框（提示、确认、输入、暂停、结算都用自绘弹层）
 * - 不使用 innerHTML，文本一律走 textContent
 * - 事件一律用 addEventListener 绑定
 * - 同一时刻只显示一个主弹层
 */

import {
    AURA_TOWER_CONFIG, BUILDING_CONFIG, auraCostInState, buildingCostInState, researchCost, shieldCost, upgradeCost,
} from '../../assets/scripts/config/building-config';
import { CARD_CONFIG, NEUTRAL_CARDS } from '../../assets/scripts/config/card-config';
import { FACTION_CONFIG, FACTION_IDS } from '../../assets/scripts/config/faction-config';
import { GAME_CONFIG } from '../../assets/scripts/config/game-config';
import { UNIT_CONFIG, UNIT_TYPES } from '../../assets/scripts/config/unit-config';
import { loadBestResult } from '../../assets/scripts/core/save-system';
import { cardUnlockRequirement, isCardUnlocked, type PlayerProfile } from '../../assets/scripts/core/unlock-system';
import type {
    BuildingItemId, CardConfig, CardRarity, Difficulty, FactionId, GameState, UnitType,
} from '../../assets/scripts/core/types';
import { ART, ART_DIR } from './assets';
import { formatTime, TEXT, WORK_NAME } from './text';
import { TECH_TIPS, UNIT_TIPS, tipFor } from './unit-tips';

/** 界面回调：由控制器实现 */
export interface UIHandlers {
    /** 任意按钮被点击（播放点击音） */
    click(): void;
    start(faction: FactionId, difficulty: Difficulty): void;
    openProfile(): void;
    closeProfile(): void;
    build(itemId: BuildingItemId): void;
    research(): void;
    shield(): void;
    upgrade(buildingId: string): void;
    pickCard(cardId: string): void;
    togglePause(): void;
    toggleMute(): void;
    resume(): void;
    restart(): void;
    home(): void;
    again(): void;
    closeInfo(): void;
}

/** 底部建造栏的页签 */
export type BuildPage = 'factory' | 'tech';

/** 实体信息条的内容 */
export interface InfoModel {
    title: string;
    stats: string;
    /** 一句话说明（兵种克制、科技效果），没有则不显示 */
    tip?: string;
    /** 己方兵工厂才有：升级按钮 */
    upgrade?: { buildingId: string; text: string; enabled: boolean };
}

/** 结算面板的内容 */
export interface EndModel {
    won: boolean;
    stars: number;
    kills: number;
    gold: number;
    duration: number;
    wave: number;
    /** 双方水晶同时归零时的判定说明，普通击破不显示 */
    reason?: string;
}

type SlotDef =
    | { kind: 'build'; itemId: BuildingItemId }
    | { kind: 'research' }
    | { kind: 'shield' };

interface SlotView {
    def: SlotDef;
    root: HTMLButtonElement;
    name: HTMLElement;
    sub: HTMLElement;
    price: HTMLElement;
}

const FACTORY_IDS: BuildingItemId[] = ['tank', 'ranged', 'aoe', 'rush', 'siege'];
const TECH_SLOTS: SlotDef[] = [{ kind: 'build', itemId: 'academy' }, { kind: 'build', itemId: 'aura' }, { kind: 'research' }, { kind: 'shield' }];
const DIFFICULTY_ORDER: Difficulty[] = ['easy', 'normal', 'hard'];
const PAGE_SIZE = 8;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
}

function picture(path: string, cls?: string): HTMLImageElement {
    const node = el('img', cls);
    node.src = ART_DIR + path;
    node.alt = '';
    node.draggable = false;
    return node;
}

export class UI {
    private root: HTMLElement;
    private handlers: UIHandlers;
    private loading: HTMLElement;
    private textCache = new Map<HTMLElement, string>();

    // 顶栏
    private top!: HTMLElement;
    private goldText!: HTMLElement;
    private popText!: HTMLElement;
    private killText!: HTMLElement;
    private waveText!: HTMLElement;
    private timeText!: HTMLElement;
    private redBar!: HTMLElement;
    private redText!: HTMLElement;
    private blueBar!: HTMLElement;
    private blueText!: HTMLElement;
    private muteBtn!: HTMLButtonElement;

    // 底部建造栏
    private bottom!: HTMLElement;
    private tabFactory!: HTMLButtonElement;
    private tabTech!: HTMLButtonElement;
    private slotBox!: HTMLElement;
    private slots: SlotView[] = [];
    private page: BuildPage = 'factory';

    // 浮层
    private banner!: HTMLElement;
    private toastBox!: HTMLElement;
    private hintBox!: HTMLElement;
    private guideBox!: HTMLElement;
    private infoBox!: HTMLElement;
    private infoTitle!: HTMLElement;
    private infoStats!: HTMLElement;
    private infoTip!: HTMLElement;
    private infoUpgrade!: HTMLButtonElement;
    private infoUpgradeId = '';

    // 弹层
    private screens: HTMLElement[] = [];
    private startScreen!: HTMLElement;
    private startCard!: HTMLElement;
    private cardScreen!: HTMLElement;
    private cardBox!: HTMLElement;
    private countdownText!: HTMLElement;
    private endScreen!: HTMLElement;
    private endCard!: HTMLElement;
    private pauseScreen!: HTMLElement;
    private profileScreen!: HTMLElement;
    private profileCard!: HTMLElement;
    private detailScreen!: HTMLElement;
    private detailCard!: HTMLElement;

    private faction: FactionId = 'fruit';
    private difficulty: Difficulty = 'normal';
    private bannerTimer = 0;
    private toastTimer = 0;

    constructor(root: HTMLElement, handlers: UIHandlers) {
        this.root = root;
        this.handlers = handlers;
        const existing = root.querySelector<HTMLElement>('#loading');
        if (existing) {
            this.loading = existing;
        } else {
            this.loading = el('div', 'loading', TEXT.loading);
            root.appendChild(this.loading);
        }
        this.buildHud();
        this.buildScreens();
    }

    // ==================== 小工具 ====================

    private setText(node: HTMLElement, text: string): void {
        if (this.textCache.get(node) === text) return;
        this.textCache.set(node, text);
        node.textContent = text;
    }

    private button(cls: string, text: string, onClick: () => void): HTMLButtonElement {
        const node = el('button', cls, text);
        node.type = 'button';
        node.addEventListener('click', () => {
            this.handlers.click();
            onClick();
        });
        return node;
    }

    private makeScreen(): { screen: HTMLElement; card: HTMLElement } {
        const screen = el('div', 'screen');
        const card = el('div', 'card');
        screen.appendChild(card);
        this.root.appendChild(screen);
        this.screens.push(screen);
        return { screen, card };
    }

    /** 切换主弹层：同一时刻只激活一个 */
    private showScreen(target: HTMLElement | null): void {
        for (const screen of this.screens) screen.classList.toggle('active', screen === target);
    }

    // ==================== 顶栏与建造栏 ====================

    private buildHud(): void {
        // ---- 顶栏 ----
        const top = el('div', 'top');
        const left = el('div', 'top-group');
        const stat = (icon: string, title: string): HTMLElement => {
            const box = el('div', 'stat');
            box.title = title;
            box.appendChild(picture(icon));
            const text = el('span', undefined, '0');
            box.appendChild(text);
            left.appendChild(box);
            return text;
        };
        this.goldText = stat(ART.ui.coin, TEXT.hud.gold);
        this.popText = stat(ART.ui.pop, TEXT.hud.pop);
        this.killText = stat(ART.ui.kill, TEXT.hud.kills);
        top.appendChild(left);

        const center = el('div', 'wave');
        this.waveText = el('span', undefined, TEXT.hud.wave(0));
        this.timeText = el('small', undefined, '0:00');
        center.appendChild(this.waveText);
        center.appendChild(this.timeText);
        top.appendChild(center);

        const right = el('div', 'top-group');
        const crystal = (side: 'red' | 'blue', label: string): { bar: HTMLElement; text: HTMLElement } => {
            const box = el('div', 'crystal');
            box.title = label;
            box.appendChild(picture(side === 'red' ? ART.ui.hpRed : ART.ui.hpBlue));
            const barBox = el('div', 'bar ' + side);
            const fill = el('i');
            barBox.appendChild(fill);
            box.appendChild(barBox);
            const text = el('span', undefined, '0');
            box.appendChild(text);
            right.appendChild(box);
            return { bar: fill, text };
        };
        const red = crystal('red', TEXT.hud.me);
        this.redBar = red.bar;
        this.redText = red.text;
        const blue = crystal('blue', TEXT.hud.enemy);
        this.blueBar = blue.bar;
        this.blueText = blue.text;

        this.muteBtn = this.button('icon-btn', '音', () => this.handlers.toggleMute());
        this.muteBtn.title = TEXT.hud.soundOn;
        right.appendChild(this.muteBtn);
        const pauseBtn = this.button('icon-btn', '暂停', () => this.handlers.togglePause());
        pauseBtn.style.width = '5.6rem';
        pauseBtn.style.fontSize = '1.6rem';
        right.appendChild(pauseBtn);
        top.appendChild(right);
        this.top = top;
        this.root.appendChild(top);

        // ---- 横幅 / 提示 / 引导 / 信息条 ----
        this.banner = el('div', 'banner');
        this.toastBox = el('div', 'toast');
        this.hintBox = el('div', 'hint hidden');
        this.guideBox = el('div', 'guide hidden');
        this.infoBox = el('div', 'info hidden');
        this.infoTitle = el('div', 'iname');
        this.infoStats = el('div', 'istat');
        this.infoTip = el('div', 'itip hidden');
        this.infoUpgrade = this.button('btn', '', () => this.handlers.upgrade(this.infoUpgradeId));
        const infoText = el('div');
        infoText.appendChild(this.infoTitle);
        infoText.appendChild(this.infoStats);
        infoText.appendChild(this.infoTip);
        this.infoBox.appendChild(infoText);
        this.infoBox.appendChild(this.infoUpgrade);
        const infoClose = this.button('btn ghost', TEXT.upgrade.close, () => this.handlers.closeInfo());
        this.infoBox.appendChild(infoClose);
        this.root.appendChild(this.banner);
        this.root.appendChild(this.toastBox);
        this.root.appendChild(this.hintBox);
        this.root.appendChild(this.guideBox);
        this.root.appendChild(this.infoBox);

        // ---- 底部建造栏 ----
        const bottom = el('div', 'bottom');
        const tabs = el('div', 'tabs');
        this.tabFactory = this.button('tab on', TEXT.hud.tabFactory, () => this.setPage('factory'));
        this.tabTech = this.button('tab', TEXT.hud.tabTech, () => this.setPage('tech'));
        tabs.appendChild(this.tabFactory);
        tabs.appendChild(this.tabTech);
        bottom.appendChild(tabs);
        this.slotBox = el('div', 'slots');
        bottom.appendChild(this.slotBox);
        this.bottom = bottom;
        this.root.appendChild(bottom);
        this.setPage('factory');
        this.setBattleVisible(false);
    }

    private makeSlot(def: SlotDef): SlotView {
        const root = el('button', 'slot');
        root.type = 'button';
        // 按钮说明（电脑端悬停可见；手机端看信息条与图鉴）
        root.title = def.kind === 'build'
            ? tipFor(def.itemId)
            : def.kind === 'research' ? TECH_TIPS.research : TECH_TIPS.shield;
        const icon = def.kind === 'build'
            ? ART.ui.build(def.itemId)
            : def.kind === 'research' ? ART.ui.research : ART.ui.hpBlue;
        root.appendChild(picture(icon));
        const text = el('div');
        const name = el('div', 'name');
        const sub = el('div', 'sub');
        text.appendChild(name);
        text.appendChild(sub);
        root.appendChild(text);
        const price = el('div', 'price');
        root.appendChild(price);
        root.addEventListener('click', () => {
            this.handlers.click();
            if (def.kind === 'build') this.handlers.build(def.itemId);
            else if (def.kind === 'research') this.handlers.research();
            else this.handlers.shield();
        });
        return { def, root, name, sub, price };
    }

    /** 切换建造栏页签 */
    setPage(page: BuildPage): void {
        this.page = page;
        this.tabFactory.classList.toggle('on', page === 'factory');
        this.tabTech.classList.toggle('on', page === 'tech');
        this.slotBox.replaceChildren();
        this.slots = [];
        const defs: SlotDef[] = page === 'factory'
            ? FACTORY_IDS.map(itemId => ({ kind: 'build' as const, itemId }))
            : TECH_SLOTS;
        for (const def of defs) {
            const view = this.makeSlot(def);
            this.slots.push(view);
            this.slotBox.appendChild(view.root);
        }
    }

    getPage(): BuildPage {
        return this.page;
    }

    /** 对局界面（顶栏、建造栏）是否显示 */
    setBattleVisible(visible: boolean): void {
        this.top.classList.toggle('hidden', !visible);
        this.bottom.classList.toggle('hidden', !visible);
        if (!visible) {
            this.hint(null);
            this.guide(null);
            this.info(null);
            this.banner.classList.remove('show');
        }
    }

    /** 每帧刷新顶栏与建造栏 */
    refreshHud(state: Readonly<GameState>, placing: BuildingItemId | null, muted: boolean): void {
        const side = state.playerSide;
        this.setText(this.goldText, String(Math.floor(state.gold[side])));
        const pop = state.units.filter(u => u.side === side).length;
        this.setText(this.popText, `${pop}/${GAME_CONFIG.unitCap}`);
        this.setText(this.killText, String(state.stats.kills[side]));
        this.setText(this.waveText, state.wave > 0 ? TEXT.hud.wave(state.wave) : TEXT.hud.preparing);
        this.setText(this.timeText, formatTime(state.time));
        const mine = state.crystals.find(c => c.side === side);
        const theirs = state.crystals.find(c => c.side !== side);
        if (mine) {
            this.redBar.style.width = `${Math.max(0, Math.min(100, (mine.hp / mine.maxHp) * 100))}%`;
            this.setText(this.redText, String(Math.max(0, Math.ceil(mine.hp))));
        }
        if (theirs) {
            this.blueBar.style.width = `${Math.max(0, Math.min(100, (theirs.hp / theirs.maxHp) * 100))}%`;
            this.setText(this.blueText, String(Math.max(0, Math.ceil(theirs.hp))));
        }
        this.setText(this.muteBtn, muted ? '静' : '音');
        this.muteBtn.classList.toggle('off', muted);
        this.muteBtn.title = muted ? TEXT.hud.soundOff : TEXT.hud.soundOn;

        for (const slot of this.slots) {
            this.refreshSlot(slot, state, placing);
        }
    }

    private refreshSlot(slot: SlotView, state: Readonly<GameState>, placing: BuildingItemId | null): void {
        const side = state.playerSide;
        const gold = state.gold[side];
        let name = '';
        let sub = '';
        let price = '';
        let locked = false;
        let poor = false;
        if (slot.def.kind === 'build') {
            const id = slot.def.itemId;
            const conf = BUILDING_CONFIG[id];
            name = conf.name;
            if (conf.kind === 'academy') {
                const level = state.academyLevel[side];
                locked = level >= 2;
                price = locked ? TEXT.upgrade.max : String(level === 0 ? GAME_CONFIG.academyLv1Cost : GAME_CONFIG.academyLv2Cost);
                sub = TEXT.build.academySub(level);
            } else if (conf.kind === 'aura') {
                const owned = state.towers.filter(t => t.side === side && t.kind === 'aura').length;
                locked = owned >= GAME_CONFIG.auraTowerLimit;
                price = String(auraCostInState(state, side));
                sub = TEXT.build.auraSub(owned, GAME_CONFIG.auraTowerLimit);
            } else {
                price = String(buildingCostInState(state, side, id));
            }
            poor = !locked && gold < Number(price);
            slot.root.classList.toggle('on', placing === id);
        } else if (slot.def.kind === 'research') {
            name = TEXT.build.research;
            const layers = state.researchLayers[side];
            const cost = researchCost(layers);
            price = String(cost);
            locked = state.academyLevel[side] < 2;
            sub = locked ? TEXT.upgrade.needAcademy : TEXT.build.researchSub(layers);
            poor = !locked && gold < cost;
        } else {
            name = TEXT.build.shield;
            const cost = shieldCost(state.shieldLayers[side]);
            price = String(cost);
            const crystal = state.crystals.find(c => c.side === side);
            locked = !!crystal && crystal.shieldDur > 0;
            sub = locked ? TEXT.info.shield : TEXT.build.shieldSub(GAME_CONFIG.shieldDuration);
            poor = !locked && gold < cost;
        }
        this.setText(slot.name, name);
        this.setText(slot.sub, sub);
        this.setText(slot.price, price);
        slot.root.classList.toggle('locked', locked);
        slot.root.classList.toggle('poor', poor);
    }

    // ==================== 横幅 / 提示 / 引导 / 信息条 ====================

    /** 顶部横幅（波次、决战时刻、债券到期） */
    showBanner(text: string, warn = false, ms = 2200): void {
        this.setText(this.banner, text);
        this.banner.classList.toggle('warn', warn);
        this.banner.classList.add('show');
        window.clearTimeout(this.bannerTimer);
        this.bannerTimer = window.setTimeout(() => this.banner.classList.remove('show'), ms);
    }

    /** 轻提示 */
    toast(text: string, ms = 2600): void {
        this.setText(this.toastBox, text);
        this.toastBox.classList.add('show');
        window.clearTimeout(this.toastTimer);
        this.toastTimer = window.setTimeout(() => this.toastBox.classList.remove('show'), ms);
    }

    /** 建造栏上方的操作提示 */
    hint(text: string | null): void {
        if (text === null) {
            this.setText(this.hintBox, '');
            this.hintBox.classList.add('hidden');
            return;
        }
        this.setText(this.hintBox, text);
        this.hintBox.classList.remove('hidden');
    }

    /**
     * 新手引导气泡：x、y 是界面设计坐标（960×540），above 表示气泡在目标点上方
     */
    guide(text: string | null, x = 480, y = 440, above = true): void {
        if (text === null) {
            this.guideBox.classList.add('hidden');
            return;
        }
        this.setText(this.guideBox, text);
        this.guideBox.style.left = `${x / 10}rem`;
        this.guideBox.style.top = `${y / 10}rem`;
        this.guideBox.style.transform = above ? 'translate(-50%, -100%)' : 'translate(-50%, 0)';
        this.guideBox.classList.toggle('down', !above);
        this.guideBox.classList.remove('hidden');
    }

    /** 底部实体信息条 */
    info(model: InfoModel | null): void {
        if (!model) {
            this.infoBox.classList.add('hidden');
            this.infoUpgradeId = '';
            return;
        }
        this.setText(this.infoTitle, model.title);
        this.setText(this.infoStats, model.stats);
        // 一句话说明：没有就不占位置
        this.setText(this.infoTip, model.tip ?? '');
        this.infoTip.classList.toggle('hidden', !model.tip);
        if (model.upgrade) {
            this.infoUpgradeId = model.upgrade.buildingId;
            this.setText(this.infoUpgrade, model.upgrade.text);
            this.infoUpgrade.disabled = !model.upgrade.enabled;
            this.infoUpgrade.classList.remove('hidden');
        } else {
            this.infoUpgrade.classList.add('hidden');
        }
        this.infoBox.classList.remove('hidden');
    }

    // ==================== 弹层骨架 ====================

    private buildScreens(): void {
        const start = this.makeScreen();
        this.startScreen = start.screen;
        this.startCard = start.card;

        const cards = this.makeScreen();
        this.cardScreen = cards.screen;
        this.cardBox = cards.card;

        const end = this.makeScreen();
        this.endScreen = end.screen;
        this.endCard = end.card;

        const pause = this.makeScreen();
        this.pauseScreen = pause.screen;
        pause.card.appendChild(el('h2', undefined, TEXT.pause.title));
        const pauseRow = el('div', 'row');
        pauseRow.appendChild(this.button('btn main', TEXT.pause.resume, () => this.handlers.resume()));
        pauseRow.appendChild(this.button('btn', TEXT.pause.restart, () => this.handlers.restart()));
        pauseRow.appendChild(this.button('btn ghost', TEXT.pause.home, () => this.handlers.home()));
        pause.card.appendChild(pauseRow);

        const profile = this.makeScreen();
        this.profileScreen = profile.screen;
        this.profileCard = profile.card;
        this.profileCard.classList.add('profile');

        const detail = this.makeScreen();
        this.detailScreen = detail.screen;
        this.detailCard = detail.card;
    }

    // ==================== 开始界面 ====================

    /** 打开开始界面（每次重新生成，读取最新战绩） */
    showStart(): void {
        const card = this.startCard;
        card.replaceChildren();
        card.appendChild(el('h1', undefined, WORK_NAME));
        card.appendChild(el('p', 'sub', TEXT.start.subtitle));

        const row = el('div', 'factions');
        for (const id of FACTION_IDS) {
            const conf = FACTION_CONFIG[id];
            const item = el('button', 'faction');
            item.type = 'button';
            item.classList.toggle('on', id === this.faction);
            item.appendChild(picture(ART.hq(id)));
            item.appendChild(el('div', 'fname', conf.name));
            item.appendChild(el('div', 'fpass', conf.passive));
            item.addEventListener('click', () => {
                this.handlers.click();
                this.faction = id;
                for (const other of Array.from(row.children)) other.classList.toggle('on', other === item);
                this.refreshBest();
            });
            row.appendChild(item);
        }
        card.appendChild(row);

        const diffBtn = this.button('btn', TEXT.start.difficulty(TEXT.difficulty[this.difficulty]), () => {
            const next = DIFFICULTY_ORDER[(DIFFICULTY_ORDER.indexOf(this.difficulty) + 1) % DIFFICULTY_ORDER.length];
            this.difficulty = next;
            diffBtn.textContent = TEXT.start.difficulty(TEXT.difficulty[next]);
            this.refreshBest();
        });
        card.appendChild(diffBtn);

        const best = el('p', 'best');
        best.id = 'best-line';
        card.appendChild(best);
        this.refreshBest();

        const actions = el('div', 'row');
        actions.appendChild(this.button('btn main', TEXT.start.start, () => this.handlers.start(this.faction, this.difficulty)));
        actions.appendChild(this.button('btn ghost', TEXT.start.profile, () => this.handlers.openProfile()));
        card.appendChild(actions);
        this.showScreen(this.startScreen);
    }

    private refreshBest(): void {
        const line = this.startCard.querySelector<HTMLElement>('#best-line');
        if (!line) return;
        const record = loadBestResult(this.faction, this.difficulty);
        line.textContent = record
            ? TEXT.start.best(record.stars, formatTime(record.duration), record.kills)
            : TEXT.start.bestNone;
    }

    getSelection(): { faction: FactionId; difficulty: Difficulty } {
        return { faction: this.faction, difficulty: this.difficulty };
    }

    setSelection(faction: FactionId, difficulty: Difficulty): void {
        this.faction = faction;
        this.difficulty = difficulty;
    }

    hideScreens(): void {
        this.showScreen(null);
    }

    // ==================== 选卡 ====================

    showCards(offers: CardConfig[]): void {
        const card = this.cardBox;
        card.replaceChildren();
        card.appendChild(el('h2', undefined, TEXT.card.title));
        card.appendChild(el('p', 'sub', TEXT.card.sub));
        const row = el('div', 'picks');
        for (const offer of offers) {
            const item = el('button', 'pick');
            item.type = 'button';
            const art = picture(ART.card(this.cardFaction(offer.id), offer.id));
            item.appendChild(art);
            item.appendChild(el('div', 'pname', offer.name));
            item.appendChild(el('div', 'pdesc', offer.desc));
            item.appendChild(el('span', 'ptag ' + offer.rarity, TEXT.card.rarity[offer.rarity]));
            item.addEventListener('click', () => {
                this.handlers.click();
                this.handlers.pickCard(offer.id);
            });
            row.appendChild(item);
        }
        card.appendChild(row);
        this.countdownText = el('div', 'countdown');
        card.appendChild(this.countdownText);
        this.showScreen(this.cardScreen);
    }

    /** 卡牌所属阵营（中立卡返回 null）；按卡牌 id 在配置里查 */
    private cardFaction(cardId: string): FactionId | null {
        for (const faction of FACTION_IDS) {
            if (CARD_CONFIG[faction].some(c => c.id === cardId)) return faction;
        }
        return null;
    }

    updateCardCountdown(seconds: number): void {
        if (!this.countdownText) return;
        const left = Math.max(0, Math.ceil(seconds));
        this.setText(this.countdownText, TEXT.card.countdown(left));
        this.countdownText.classList.toggle('hot', left <= 5);
    }

    // ==================== 暂停与结算 ====================

    showPause(): void {
        this.showScreen(this.pauseScreen);
    }

    showEnd(model: EndModel): void {
        const card = this.endCard;
        card.replaceChildren();
        card.appendChild(el('h2', undefined, model.won ? TEXT.end.win : TEXT.end.lose));
        // 双方水晶同时归零时，告诉玩家是靠什么分出胜负的
        if (model.reason) card.appendChild(el('p', 'end-reason', model.reason));
        const stars = el('div', 'stars');
        for (let i = 1; i <= 3; i++) {
            const star = el('i', i <= model.stars ? 'on' : undefined, '★');
            stars.appendChild(star);
        }
        card.appendChild(stars);
        const grid = el('div', 'result-grid');
        const cell = (label: string, value: string): void => {
            const box = el('div');
            box.appendChild(el('span', undefined, label));
            box.appendChild(el('b', undefined, value));
            grid.appendChild(box);
        };
        cell(TEXT.end.kills, String(model.kills));
        cell(TEXT.end.gold, String(Math.floor(model.gold)));
        cell(TEXT.end.time, formatTime(model.duration));
        cell(TEXT.end.wave, String(model.wave));
        card.appendChild(grid);
        const row = el('div', 'row');
        row.appendChild(this.button('btn main', TEXT.end.again, () => this.handlers.again()));
        row.appendChild(this.button('btn ghost', TEXT.end.home, () => this.handlers.home()));
        row.appendChild(this.button('btn ghost', TEXT.start.profile, () => this.handlers.openProfile()));
        card.appendChild(row);
        this.showScreen(this.endScreen);
    }

    // ==================== 档案与图鉴 ====================

    showProfile(profile: PlayerProfile): void {
        this.renderProfile(profile, 'fruit', 0);
        this.showScreen(this.profileScreen);
    }

    private allCards(): Array<{ card: CardConfig; faction: FactionId | null }> {
        const out: Array<{ card: CardConfig; faction: FactionId | null }> = [];
        for (const faction of FACTION_IDS) {
            for (const card of CARD_CONFIG[faction]) out.push({ card, faction });
        }
        for (const card of NEUTRAL_CARDS) out.push({ card, faction: null });
        return out;
    }

    private renderProfile(profile: PlayerProfile, tab: string, page: number): void {
        const card = this.profileCard;
        card.replaceChildren();

        const all = this.allCards();
        const have = all.filter(item => isCardUnlocked(profile, item.card.id)).length;
        const head = el('div', 'head');
        head.appendChild(el('h2', undefined, TEXT.profile.title));
        head.appendChild(el('p', 'sub', TEXT.profile.summary(profile.wins, profile.losses, have, all.length)));
        head.appendChild(this.button('btn ghost', TEXT.profile.close, () => this.handlers.closeProfile()));
        card.appendChild(head);

        const tabs = el('div', 'ptabs');
        const tabDefs: Array<{ key: string; label: string }> = [
            ...FACTION_IDS.map(id => ({ key: id, label: FACTION_CONFIG[id].name })),
            { key: 'neutral', label: TEXT.profile.neutral },
            { key: 'units', label: TEXT.profile.units },
        ];
        for (const def of tabDefs) {
            const tabBtn = this.button('ptab' + (def.key === tab ? ' on' : ''), def.label, () => {
                this.handlers.click();
                this.renderProfile(profile, def.key, 0);
            });
            tabs.appendChild(tabBtn);
        }
        card.appendChild(tabs);

        // 当前页签的内容
        const grid = el('div', 'grid');
        let total = 0;
        if (tab === 'units') {
            const entries: Array<{ faction: FactionId; role: UnitType }> = [];
            for (const faction of FACTION_IDS) {
                for (const role of UNIT_TYPES) entries.push({ faction, role });
            }
            total = entries.length;
            for (const entry of entries.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE)) {
                const conf = UNIT_CONFIG[entry.role];
                const cell = el('button', 'cell');
                cell.type = 'button';
                cell.appendChild(picture(ART.unit(entry.faction, entry.role)));
                cell.appendChild(el('div', 'cname', TEXT.profile.unitTitle(FACTION_CONFIG[entry.faction].name, conf.name)));
                cell.addEventListener('click', () => {
                    this.handlers.click();
                    this.showUnitDetail(entry.faction, entry.role);
                });
                grid.appendChild(cell);
            }
        } else {
            const list = tab === 'neutral' ? NEUTRAL_CARDS : CARD_CONFIG[tab as FactionId];
            total = list.length;
            for (const item of list.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE)) {
                const unlocked = isCardUnlocked(profile, item.id);
                const need = cardUnlockRequirement(item.id);
                const cell = el('button', 'cell' + (unlocked ? '' : ' locked'));
                cell.type = 'button';
                cell.appendChild(picture(ART.card(tab === 'neutral' ? null : tab as FactionId, item.id)));
                cell.appendChild(el('div', 'cname', item.name));
                if (!unlocked && need !== null) {
                    cell.appendChild(el('div', 'lock', '锁'));
                    cell.appendChild(el('div', 'need', TEXT.profile.locked(need)));
                }
                cell.addEventListener('click', () => {
                    this.handlers.click();
                    this.showCardDetail(item, tab === 'neutral' ? null : tab as FactionId, profile);
                });
                grid.appendChild(cell);
            }
        }
        card.appendChild(grid);

        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const pager = el('div', 'pager');
        const prev = this.button('btn ghost', TEXT.profile.prev, () => this.renderProfile(profile, tab, Math.max(0, page - 1)));
        prev.disabled = page <= 0;
        pager.appendChild(prev);
        pager.appendChild(el('span', undefined, TEXT.profile.page(page + 1, pages)));
        const next = this.button('btn ghost', TEXT.profile.next, () => this.renderProfile(profile, tab, Math.min(pages - 1, page + 1)));
        next.disabled = page >= pages - 1;
        pager.appendChild(next);
        card.appendChild(pager);
    }

    private showCardDetail(card: CardConfig, faction: FactionId | null, profile: PlayerProfile): void {
        const box = this.detailCard;
        box.replaceChildren();
        const wrap = el('div', 'detail');
        wrap.appendChild(picture(ART.card(faction, card.id)));
        const text = el('div');
        text.appendChild(el('h2', undefined, card.name));
        text.appendChild(el('span', 'ptag ' + card.rarity, TEXT.card.rarity[card.rarity]));
        text.appendChild(el('p', undefined, card.desc));
        const need = cardUnlockRequirement(card.id);
        if (!isCardUnlocked(profile, card.id) && need !== null) {
            text.appendChild(el('p', 'need', TEXT.profile.locked(need)));
        }
        wrap.appendChild(text);
        box.appendChild(wrap);
        const row = el('div', 'row');
        row.appendChild(this.button('btn', TEXT.profile.back, () => this.showScreen(this.profileScreen)));
        box.appendChild(row);
        this.showScreen(this.detailScreen);
    }

    private showUnitDetail(faction: FactionId, role: UnitType): void {
        const conf = UNIT_CONFIG[role];
        const tip = UNIT_TIPS[role];
        const box = this.detailCard;
        box.replaceChildren();
        const wrap = el('div', 'detail');
        wrap.appendChild(picture(ART.unit(faction, role)));
        const text = el('div');
        text.appendChild(el('h2', undefined, TEXT.profile.unitTitle(FACTION_CONFIG[faction].name, conf.name)));
        text.appendChild(el('p', undefined, `${TEXT.info.hp} ${conf.hp} · ${TEXT.info.atk} ${conf.atk}`));
        text.appendChild(el('p', undefined, `${TEXT.info.range} ${conf.range} · ${TEXT.info.speed} ${conf.speed}`));
        text.appendChild(el('p', undefined, `${TEXT.info.bounty} ${conf.bounty} · ${TEXT.info.perWave} ${conf.unitsPerWave}`));
        // 技能与克制说明：让玩家知道每个兵种怎么用、怎么应对
        text.appendChild(el('p', 'tip-line role', tip.role));
        text.appendChild(el('p', 'tip-line', `技能：${tip.skill}`));
        text.appendChild(el('p', 'tip-line good', tip.strong));
        text.appendChild(el('p', 'tip-line bad', tip.weak));
        text.appendChild(el('p', 'tip-line', `应对：${tip.counter}`));
        wrap.appendChild(text);
        box.appendChild(wrap);
        const row = el('div', 'row');
        row.appendChild(this.button('btn', TEXT.profile.back, () => this.showScreen(this.profileScreen)));
        box.appendChild(row);
        this.showScreen(this.detailScreen);
    }

    // ==================== 加载与错误 ====================

    /** 加载遮罩：传 null 关闭；isError 时显示为错误提示 */
    setLoading(text: string | null, isError = false): void {
        if (text === null) {
            this.loading.classList.add('hidden');
            return;
        }
        this.loading.classList.remove('hidden');
        this.loading.classList.toggle('err', isError);
        this.loading.textContent = text;
    }

    /** 兵工厂升级按钮文案（给信息条用） */
    upgradeText(level: 1 | 2 | 3, academyLevel: number, gold: number): { text: string; enabled: boolean } {
        const cost = upgradeCost(level);
        if (cost === null) return { text: TEXT.upgrade.max, enabled: false };
        if (level === 2 && academyLevel < 1) return { text: TEXT.upgrade.needAcademy, enabled: false };
        if (gold < cost) return { text: TEXT.upgrade.button(cost), enabled: false };
        return { text: TEXT.upgrade.button(cost), enabled: true };
    }

    /** 光环塔信息（给信息条用） */
    auraInfo(): string {
        return `${TEXT.info.auraTower} · ${TEXT.info.atk} ${AURA_TOWER_CONFIG.atk} · ${TEXT.info.range} ${AURA_TOWER_CONFIG.range}`;
    }

    /** 卡牌稀有度文案（给测试核对用） */
    rarityText(rarity: CardRarity): string {
        return TEXT.card.rarity[rarity];
    }
}
