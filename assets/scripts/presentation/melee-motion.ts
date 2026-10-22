/** 近战姿态只用于 Body，不能写回单位坐标或攻击冷却。 */
export type MeleeStyle = 'tank' | 'rush' | 'charge';
export const MELEE_DURATION: Record<MeleeStyle, number> = { tank: 0.28, rush: 0.22, charge: 0.3 };
const REACH: Record<MeleeStyle, number> = { tank: 12, rush: 14, charge: 18 };

export function meleeReach(style: MeleeStyle, distance: number): number {
    return Math.min(REACH[style], Math.max(0, distance) * 0.38);
}

/** 快出手 → 短暂停留 → 缓回弹；攻击峰值比普通行走更清楚。 */
export function meleePose(progress: number) {
    const p = Math.max(0, Math.min(1, progress));
    let strike: number;
    if (p < 0.2) strike = 1 - (1 - p / 0.2) ** 2;
    else if (p < 0.38) strike = 1;
    else {
        const t = (p - 0.38) / 0.62;
        strike = 1 - t * t * (3 - 2 * t);
    }
    return { strike, scaleX: 1 + strike * 0.16, scaleY: 1 - strike * 0.12, tilt: strike * 9 };
}
