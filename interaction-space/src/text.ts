/**
 * 互动空间专版的全部界面文案
 *
 * 平台过审要求：
 * - 面向用户的文字不能出现"游戏"二字，统一用"挑战""体验""对局"等中性表达
 * - 纯简体中文，不夹英文缩写（生命、等级、范围、像素等都用中文）
 * - 作品名称与页面标题、主界面标题、发布名称三处一致
 */

import type { CardRarity, Difficulty } from '../../assets/scripts/core/types';

export const WORK_NAME = '果林大战';

export const TEXT = {
    loading: '正在准备战场…',
    loadFailed: '资源加载失败，请重新打开再试一次',
    crashed: '出错了，请重新打开再试一次',

    difficulty: {
        easy: '简单',
        normal: '普通',
        hard: '困难',
    } as Record<Difficulty, string>,

    start: {
        subtitle: '选择你的阵营',
        difficulty: (name: string) => `难度：${name}`,
        start: '开始挑战',
        profile: '指挥官档案',
        bestNone: '这个阵营还没有战绩',
        best: (stars: number, time: string, kills: number) => `最佳战绩：${stars} 星 · 用时 ${time} · 击败 ${kills}`,
    },

    hud: {
        gold: '金币',
        preparing: '准备阶段',
        wave: (n: number) => `第 ${n} 波`,
        pop: '人口',
        kills: '击败',
        me: '我方',
        enemy: '敌方',
        tabFactory: '工厂',
        tabTech: '科技',
        soundOn: '声音：开',
        soundOff: '声音：关',
    },

    build: {
        hint: (name: string) => `点绿色格子建造${name}，再点一次按钮取消`,
        occupied: '这里已经有建筑了',
        outside: '请点绿色的格子',
        cancel: '取消建造',
        research: '全军强化',
        researchSub: (layer: number) => `第 ${layer} 层`,
        shield: '水晶护盾',
        shieldSub: (seconds: number) => `持续 ${seconds} 秒`,
        academySub: (level: number) => `当前 ${level} 级`,
        auraSub: (owned: number, limit: number) => `已建 ${owned}/${limit}`,
    },

    upgrade: {
        button: (cost: number) => `升级（${cost} 金）`,
        max: '已满级',
        needAcademy: '需要战争学院一级',
        level: (level: number) => `${level} 级`,
        close: '关闭',
    },

    card: {
        title: '选择一张卡牌',
        sub: '选完后战斗继续',
        countdown: (seconds: number) => `${seconds} 秒后自动选择第一张`,
        rarity: {
            rare: '稀有',
            epic: '史诗',
            legendary: '传说',
        } as Record<CardRarity, string>,
    },

    end: {
        win: '挑战成功',
        lose: '挑战失败',
        kills: '击败',
        gold: '剩余金币',
        time: '用时',
        wave: '波次',
        again: '再来一局',
        home: '返回主页',
        newBest: '新纪录！',
        unlock: (name: string, wins: number) => `解锁新卡：${name}（累计 ${wins} 胜）`,
        // 双方水晶同时归零时的判定说明（展示在结算标题下方）
        tieKills: '双方水晶同时过载：击败数更多的一方获胜',
        tieGold: '双方水晶同时过载，击败数相同：剩余金币更多的一方获胜',
        tiePlayer: '双方水晶同时过载，击败数与金币都相同：判定挑战方获胜',
    },

    pause: {
        title: '已暂停',
        resume: '继续',
        restart: '重新开始',
        home: '返回主页',
    },

    profile: {
        title: '指挥官档案',
        summary: (wins: number, losses: number, have: number, total: number) => `胜 ${wins} · 负 ${losses} · 卡牌 ${have}/${total}`,
        neutral: '中立卡池',
        units: '兵种图鉴',
        locked: (wins: number) => `累计 ${wins} 胜解锁`,
        prev: '上一页',
        next: '下一页',
        page: (cur: number, total: number) => `第 ${cur}/${total} 页`,
        close: '关闭',
        back: '返回',
        unitTitle: (faction: string, unit: string) => `${faction} · ${unit}`,
    },

    banner: {
        wave: (n: number) => `第 ${n} 波`,
        suddenSoon: '决战时刻即将到来',
        sudden: '决战时刻！双方水晶开始过载',
        debtSoon: '战争债券即将到期',
        debtDone: '战争债券已到期结算',
    },

    tutorial: {
        pick: '先点下方的兵工厂',
        place: '再点绿色格子放下兵工厂',
        wait: '兵工厂会自动出兵，等第一波兵出发',
        done: '很好，就是这样',
    },

    info: {
        hp: '生命',
        atk: '攻击',
        range: '射程',
        speed: '速度',
        bounty: '赏金',
        perWave: '每波出兵',
        shield: '护盾',
        closed: '停业中',
        crystal: '大本营水晶',
        baseTower: '基地防御塔',
        auraTower: '光环塔',
        academy: '战争学院',
        factory: (name: string) => `${name}`,
        elite: (level: number) => (level === 2 ? '中级' : level === 3 ? '高级' : ''),
    },
};

/** 把秒数格式化成"分:秒" */
export function formatTime(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
}
