/**
 * 入口：加载资源 → 启动对局控制器；任何异常都显示中文兜底界面，不出现白屏
 */

import { Assets } from './assets';
import { Game } from './game';
import { TEXT } from './text';

function showFatal(text: string): void {
    const box = document.getElementById('loading');
    if (!box) return;
    box.classList.remove('hidden');
    box.classList.add('err');
    box.textContent = text;
}

async function start(): Promise<void> {
    const canvas = document.getElementById('battle');
    const uiRoot = document.getElementById('ui');
    if (!(canvas instanceof HTMLCanvasElement) || !uiRoot) {
        showFatal(TEXT.crashed);
        return;
    }
    const assets = new Assets();
    await assets.loadImages();
    const game = new Game(canvas, uiRoot, assets);
    game.boot();
}

function run(): void {
    window.addEventListener('error', () => showFatal(TEXT.crashed));
    start().catch(() => showFatal(TEXT.loadFailed));
}

if (document.readyState === 'complete') {
    run();
} else {
    window.addEventListener('load', run);
}
