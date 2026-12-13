/**
 * 兵种与科技说明：让玩家在建造和交战时知道每个兵种的特点、克制关系和应对办法
 *
 * 内容与规则核心保持一致（克制倍率、溅射、首击、攻城倍率都来自 config），
 * 数值改动时这里要同步。全部为纯简体中文。
 */

import type { BuildingItemId, UnitType } from '../../assets/scripts/core/types';

/** 一个兵种的说明 */
export interface UnitTip {
    /** 一句话定位 */
    role: string;
    /** 技能 */
    skill: string;
    /** 克制谁 */
    strong: string;
    /** 被谁克 */
    weak: string;
    /** 应对建议 */
    counter: string;
}

export const UNIT_TIPS: Record<UnitType, UnitTip> = {
    tank: {
        role: '血厚的前排近战',
        skill: '没有主动技能，靠高血量顶在最前面',
        strong: '克制冲锋（伤害 ×1.4）',
        weak: '怕远程（被远程克，受伤 ×1.4）',
        counter: '用远程兵慢慢磨；别拿冲锋兵硬撞',
    },
    ranged: {
        role: '射程远的输出',
        skill: '远程攻击（射程 200），隔空点射',
        strong: '克制坦克（伤害 ×1.4）',
        weak: '身板脆，怕冲锋（被冲锋克）',
        counter: '前排放坦克挡住冲锋，再让远程输出',
    },
    aoe: {
        role: '打扎堆敌人的法术兵',
        skill: '溅射：命中后对周围 75 像素内的敌人造成 50% 伤害',
        strong: '克制挤成一团的近战人海',
        weak: '血量最低，怕冲锋（被冲锋克）',
        counter: '用冲锋兵切后排；队伍别挤成一团',
    },
    rush: {
        role: '跑得快的突击兵',
        skill: '首击：第一次攻击伤害约翻倍（动物庄园更高），并震伤周围敌人',
        strong: '克制远程和范围（伤害 ×1.4）',
        weak: '怕坦克（被坦克克）',
        counter: '用坦克堵路，或者先集火掉它',
    },
    siege: {
        role: '拆建筑专用',
        skill: '对建筑、防御塔和水晶伤害 ×15',
        strong: '拆塔、拆水晶最快',
        weak: '打小兵很弱，走得慢',
        counter: '先清掉小兵再处理它；让远程或冲锋优先集火',
    },
};

/** 科技与特殊建筑的说明 */
export const TECH_TIPS: Record<'academy' | 'aura' | 'research' | 'shield', string> = {
    academy: '战争学院：一级解锁兵工厂三级升级；二级全队攻击 +10% 并解锁全军强化。会被敌人拆掉，拆了等级回落',
    aura: '光环塔：周围 400 像素内己方攻速 +15%，多座不叠加。会被敌人拆掉',
    research: '全军强化：每层全队攻击 +8%，价格逐层上涨，需要战争学院二级',
    shield: '水晶护盾：给己方水晶加 800 护盾，持续 15 秒，激活期间不能重复买',
};

/** 建造栏某个按钮对应的说明（工厂看兵种，学院和光环塔看科技说明） */
export function tipFor(itemId: BuildingItemId): string {
    if (itemId === 'academy' || itemId === 'aura') return TECH_TIPS[itemId];
    const tip = UNIT_TIPS[itemId];
    return `${tip.role} · ${tip.strong} · ${tip.weak}`;
}
