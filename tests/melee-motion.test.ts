import { describe, expect, it } from 'vitest';
import { meleePose, meleeReach, MELEE_DURATION } from '../assets/scripts/presentation/melee-motion';

describe('近战表现姿态', () => {
    it('动作起止恢复原位原比例，超时仍保持结束姿态', () => {
        expect(meleePose(0)).toEqual({ strike: 0, scaleX: 1, scaleY: 1, tilt: 0 });
        expect(meleePose(1)).toEqual(meleePose(0));
        expect(meleePose(5)).toEqual(meleePose(0));
    });
    it('出手很快、峰值有停留，回弹逐渐收敛', () => {
        expect(meleePose(0.1).strike).toBeGreaterThan(0.7);
        expect(meleePose(0.2).strike).toBe(1);
        expect(meleePose(0.38).strike).toBe(1);
        expect(meleePose(0.8).strike).toBeLessThan(meleePose(0.5).strike);
        for (let p = 0; p <= 1; p += 0.01) {
            expect(meleePose(p).scaleY).toBeGreaterThanOrEqual(0.88);
            expect(meleePose(p).scaleX).toBeLessThanOrEqual(1.16);
        }
    });
    it('贴身与水晶边缘限制前探，首撞强于普通攻击', () => {
        expect(meleeReach('charge', 50)).toBeGreaterThan(meleeReach('tank', 50));
        expect(meleeReach('tank', 10)).toBeCloseTo(3.8);
        expect(meleeReach('charge', 0)).toBe(0);
        expect(Math.max(...Object.values(MELEE_DURATION))).toBeLessThanOrEqual(0.3);
    });
});
