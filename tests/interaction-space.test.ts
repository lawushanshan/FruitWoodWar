/**
 * 互动空间专版（interaction-space/）的合规与结构测试
 *
 * 覆盖三类容易被平台拒审或上线后才发现的问题：
 * - 文案：面向用户的文字不能出现"游戏"二字、不能夹英文缩写
 * - 资源：代码清单里的每个文件都必须真实存在，图标必须是 300×300
 * - 产物：打包目录根目录有 index.html、没有系统隐藏文件、不超过 8 MB
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILDING_CONFIG } from '../assets/scripts/config/building-config';
import { CARD_CONFIG, NEUTRAL_CARDS } from '../assets/scripts/config/card-config';
import { FACTION_CONFIG } from '../assets/scripts/config/faction-config';
import { UNIT_CONFIG } from '../assets/scripts/config/unit-config';
import { GameEngine } from '../assets/scripts/core/game-engine';
import { SeededRandomSource } from '../assets/scripts/core/random';
import { MUSIC_FILES, SOUND_FILES, allArtPaths } from '../interaction-space/src/assets';
import { WORK_NAME } from '../interaction-space/src/text';

const ROOT = path.resolve(__dirname, '..');
const PKG = path.join(ROOT, 'interaction-space');
const SRC = path.join(PKG, 'src');

/**
 * 扫描 TypeScript 源码，返回所有字符串字面量的内容（注释已剔除）。
 * 模板字符串里的 ${表达式} 会被去掉，只留纯文本部分。
 */
function stringLiterals(source: string): string[] {
    const out: string[] = [];
    let i = 0;
    const push = (raw: string): void => {
        out.push(raw.replace(/\$\{[^}]*\}/g, ''));
    };
    while (i < source.length) {
        const ch = source[i];
        const next = source[i + 1];
        if (ch === '/' && next === '/') {
            while (i < source.length && source[i] !== '\n') i++;
        } else if (ch === '/' && next === '*') {
            i += 2;
            while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
            i += 2;
        } else if (ch === "'" || ch === '"') {
            const quote = ch;
            i++;
            let text = '';
            while (i < source.length && source[i] !== quote) {
                if (source[i] === '\\') i++;
                text += source[i];
                i++;
            }
            i++;
            push(text);
        } else if (ch === '`') {
            i++;
            let text = '';
            while (i < source.length && source[i] !== '`') {
                if (source[i] === '\\') i++;
                text += source[i];
                i++;
            }
            i++;
            push(text);
        } else {
            i++;
        }
    }
    return out;
}

function readStrings(file: string): string[] {
    return stringLiterals(readFileSync(file, 'utf8'));
}

function listFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...listFiles(full));
        else out.push(full);
    }
    return out;
}

const HAS_CHINESE = /[\u4e00-\u9fff]/;
const HAS_LATIN = /[A-Za-z]/;

describe('互动空间文案合规', () => {
    it('界面文案文件：字符串不含"游戏"、不含英文字母', () => {
        const literals = readStrings(path.join(SRC, 'text.ts'));
        expect(literals.length).toBeGreaterThan(20);
        for (const text of literals) {
            // 跳过引用路径（只有 import 语句里才有）
            if (text.includes('/')) continue;
            expect(text, `文案出现"游戏"：${text}`).not.toContain('游戏');
            expect(text, `文案出现英文字母：${text}`).not.toMatch(HAS_LATIN);
        }
    });

    it('专版全部源码：字符串不含"游戏"', () => {
        for (const file of listFiles(SRC).filter(name => name.endsWith('.ts'))) {
            for (const text of readStrings(file)) {
                expect(text, `${path.basename(file)} 出现"游戏"：${text}`).not.toContain('游戏');
            }
        }
    });

    it('规则核心与配置：带中文的字符串不夹英文字母', () => {
        const files = [
            path.join(ROOT, 'assets/scripts/core/systems/building-system.ts'),
            path.join(ROOT, 'assets/scripts/config/unit-config.ts'),
            path.join(ROOT, 'assets/scripts/config/building-config.ts'),
            path.join(ROOT, 'assets/scripts/config/faction-config.ts'),
            path.join(ROOT, 'assets/scripts/config/card-config.ts'),
        ];
        for (const file of files) {
            for (const text of readStrings(file)) {
                if (!HAS_CHINESE.test(text)) continue;
                expect(text, `${path.basename(file)} 文案夹英文：${text}`).not.toMatch(HAS_LATIN);
            }
        }
    });

    it('标题三处一致：页面标题、界面文案、开始界面主标题都用同一个作品名', () => {
        const html = readFileSync(path.join(PKG, 'index.html'), 'utf8');
        const title = /<title>([^<]*)<\/title>/.exec(html)?.[1];
        expect(title).toBe(WORK_NAME);
        expect(WORK_NAME).toBe('果林大战');
        const ui = readFileSync(path.join(SRC, 'ui.ts'), 'utf8');
        expect(ui).toContain("el('h1', undefined, WORK_NAME)");
    });

    it('入口页面不引用外部资源', () => {
        const html = readFileSync(path.join(PKG, 'index.html'), 'utf8');
        expect(html).not.toMatch(/https?:\/\//);
        expect(html).toContain('src="./js/app.js"');
    });
});

describe('互动空间资源清单', () => {
    it('代码清单里的每张美术文件都存在', () => {
        const missing = allArtPaths().filter(rel => !existsSync(path.join(PKG, 'assets', 'art', rel)));
        expect(missing).toEqual([]);
    });

    it('每个音效和背景音乐文件都存在', () => {
        const names = [...Object.values(SOUND_FILES), ...Object.values(MUSIC_FILES)];
        const missing = names.filter(name => !existsSync(path.join(PKG, 'assets', 'audio', name)));
        expect(missing).toEqual([]);
    });

    it('作品图标是 300×300 的 PNG', () => {
        const icon = path.join(PKG, 'assets', 'icon.png');
        const bytes = readFileSync(icon);
        expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
        expect(bytes.readUInt32BE(16)).toBe(300);
        expect(bytes.readUInt32BE(20)).toBe(300);
    });
});

describe('互动空间产物结构', () => {
    const dist = path.join(PKG, 'dist');

    it.skipIf(!existsSync(dist))('打包目录：根目录有入口、没有隐藏文件、体积不超 8 MB', () => {
        expect(existsSync(path.join(dist, 'index.html'))).toBe(true);
        const files = listFiles(dist);
        expect(files.some(name => path.basename(name) === '.DS_Store')).toBe(false);
        expect(files.some(name => name.includes('__MACOSX'))).toBe(false);
        const total = files.reduce((sum, file) => sum + statSync(file).size, 0);
        expect(total).toBeLessThan(8 * 1024 * 1024);
    });
});

describe('引擎自检接口', () => {
    it('强制结束：按正常胜负结算，星级与结算数据齐全', () => {
        const engine = new GameEngine(new SeededRandomSource(7));
        engine.reset({ playerFaction: 'fruit', difficulty: 'normal' });
        expect(engine.debugForceEnd('red')).toBe(true);
        const result = engine.state.stats.result;
        expect(engine.state.phase).toBe('ended');
        expect(result?.winner).toBe('red');
        expect(result?.stars).toBe(3);
        expect(engine.debugForceEnd('blue')).toBe(false);
    });

    it('立即触发选卡：进入卡牌暂停并给出三张卡', () => {
        const engine = new GameEngine(new SeededRandomSource(11));
        engine.reset({ playerFaction: 'wood', difficulty: 'normal' });
        expect(engine.debugTriggerCardChoice()).toBe(true);
        expect(engine.state.phase).toBe('card-pause');
        expect(engine.state.cards.offers.length).toBe(3);
    });
});

describe('配置展示名', () => {
    it('兵种、建筑、阵营、卡牌的展示文字不夹英文字母', () => {
        const texts: string[] = [];
        for (const conf of Object.values(UNIT_CONFIG)) texts.push(conf.name);
        for (const conf of Object.values(BUILDING_CONFIG)) texts.push(conf.name);
        for (const conf of Object.values(FACTION_CONFIG)) texts.push(conf.name, conf.passive);
        for (const list of Object.values(CARD_CONFIG)) for (const card of list) texts.push(card.name, card.desc);
        for (const card of NEUTRAL_CARDS) texts.push(card.name, card.desc);
        for (const text of texts) expect(text, `展示文字夹英文：${text}`).not.toMatch(HAS_LATIN);
    });
});
