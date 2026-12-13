// 互动空间专版打包脚本：把 src/ 打成单个脚本，组装 dist/ 并压缩成可上传的 zip
//
// 用法（在仓库根目录执行）：
//   node interaction-space/tools/build.mjs             打包并生成 zip
//   node interaction-space/tools/build.mjs --check     打包后再用官方扫描器检查目录和 zip
//   node interaction-space/tools/build.mjs --selftest  自检构建（自动走一遍对局流程，不打 zip）
//
// 产物：
//   interaction-space/dist/              解压根目录直接有 index.html 的产物目录
//   interaction-space/guolin_battle.zip  可上传的压缩包（正斜杠路径，不含多余目录）
//   interaction-space/dist-selftest/     自检构建的产物目录
//
// 离线包要求：不能出现 fetch / XMLHttpRequest / 远程脚本，所以这里打成经典脚本（IIFE），
// 用 <script defer src> 引入；资源全部走相对路径放在 assets/ 下。

import { build } from 'esbuild';
import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const wantCheck = process.argv.includes('--check');
// 自检构建：自动造厂、触发选卡、强制结束对局，用来快速走一遍界面流程；产物放在 dist-selftest/，不打 zip
const selftest = process.argv.includes('--selftest');
const dist = path.join(root, selftest ? 'dist-selftest' : 'dist');
const zipName = 'guolin_battle.zip';
const zipPath = path.join(root, zipName);

async function walk(dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...(await walk(full)));
        else out.push(full);
    }
    return out;
}

async function dirSize(dir) {
    let total = 0;
    for (const file of await walk(dir)) total += (await stat(file)).size;
    return total;
}

// 1. 打包脚本：目标 es2019，兼容 iOS 13.4 的语法基线；中文不转义，体积更小
await rm(dist, { recursive: true, force: true });
await mkdir(path.join(dist, 'js'), { recursive: true });
await build({
    entryPoints: [path.join(root, 'src', 'main.ts')],
    outfile: path.join(dist, 'js', 'app.js'),
    bundle: true,
    format: 'iife',
    target: ['es2019'],
    minify: true,
    legalComments: 'none',
    charset: 'utf8',
    define: { __SELFTEST__: selftest ? 'true' : 'false' },
    logLevel: 'warning',
});

// 2. 组装产物：入口页面 + 压缩后的资源（图标是发布时单独上传的，不打进包）
await cp(path.join(root, 'index.html'), path.join(dist, 'index.html'));
await cp(path.join(root, 'assets'), path.join(dist, 'assets'), { recursive: true });
await rm(path.join(dist, 'assets', 'icon.png'), { force: true });

// 3. 清掉系统隐藏文件，避免打进包里被扫描器拒收
for (const file of await walk(dist)) {
    if (path.basename(file) === '.DS_Store') await rm(file);
}

// 4. 压缩：在 dist 目录内执行，保证解压根目录直接是 index.html，路径为正斜杠
const distSize = await dirSize(dist);
console.log(`产物目录：${dist}（${(distSize / 1048576).toFixed(2)} MB）`);
if (distSize > 8 * 1024 * 1024) {
    console.error('超过 8 MB 上限，请压缩资源后重试');
    process.exit(1);
}
if (selftest) {
    console.log('自检构建：不生成压缩包');
} else {
    await rm(zipPath, { force: true });
    execFileSync('zip', ['-r', '-X', '-q', zipPath, '.'], { cwd: dist });
    const zipSize = (await stat(zipPath)).size;
    console.log(`压缩包：  ${zipPath}（${(zipSize / 1048576).toFixed(2)} MB）`);
}

// 5. 可选：用抖音互动空间官方扫描器检查目录和 zip
if (wantCheck && !selftest) {
    const base = path.join(process.env.HOME ?? '', '.trae-cn', 'plugins', 'trae-remote-official', 'douyin-interact');
    let validator = null;
    if (existsSync(base)) {
        for (const version of readdirSync(base).sort().reverse()) {
            const candidate = path.join(base, version, 'skills', 'interactive-space', 'scripts', 'h5-validator');
            if (existsSync(candidate)) { validator = candidate; break; }
        }
    }
    if (!validator) {
        console.log('没有找到官方扫描器（抖音互动空间插件未安装），跳过检查');
    } else {
        const args = ['--required', 'index.html', '--max-size', '8388608'];
        execFileSync('node', [validator, ...args, dist], { stdio: 'inherit' });
        execFileSync('node', [validator, ...args, '--output', path.join(root, '.scan-tmp'), zipPath], { stdio: 'inherit' });
        await rm(path.join(root, '.scan-tmp'), { recursive: true, force: true });
    }
}
