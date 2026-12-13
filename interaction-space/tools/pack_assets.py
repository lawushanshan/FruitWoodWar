# -*- coding: utf-8 -*-
"""
互动空间专版资源打包脚本

把 Cocos 工程的美术和音频压缩后放进 interaction-space/assets/，不改动原工程资源。

用法（在仓库根目录执行）：
    python3 interaction-space/tools/pack_assets.py

做的事情：
  - 卡牌立绘：裁掉四周透明边，转 256 色 PNG（卡通画风肉眼几乎无差别，体积降到约 1/5）
  - 单位 / 建筑 / 特效 / 图标：转 256 色 PNG；界面图标缩到 64 像素
  - 面板底板和按钮：保持原图，仅做 PNG 无损优化（渐变多，量化会出色带）
  - 地图底图：JPEG 质量 82
  - 音频：用系统自带 afconvert 转 AAC（m4a），背景音乐 96k、音效 64k
  - 补一个"击败"音效（原工程只有代码合成，没有音频文件）
  - 生成 300×300 作品图标

注意：WebP 体积更小，但官方兼容基线是 iOS 13.4，而 WebP 要 iOS 14 才有，所以这里不用 WebP。
"""

import os
import shutil
import subprocess
import sys
import tempfile
import wave
from math import exp, pi, sin

from PIL import Image, ImageDraw, ImageFont

# 仓库根目录 = 本脚本上两级
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SRC_ART = os.path.join(ROOT, 'assets', 'resources', 'art')
SRC_AUDIO = os.path.join(ROOT, 'assets', 'resources', 'audio')
OUT = os.path.join(ROOT, 'interaction-space', 'assets')
OUT_ART = os.path.join(OUT, 'art')
OUT_AUDIO = os.path.join(OUT, 'audio')

# 作品名称（与 index.html 的 <title>、主界面标题、发布名称保持一致）
WORK_NAME = '果林大战'


def ensure_dir(path):
    os.makedirs(path, exist_ok=True)


def quantize(im, colors=256):
    """转成 256 色（保留透明通道），不做抖动，避免噪点。"""
    return im.quantize(colors=colors, method=Image.FASTOCTREE, dither=Image.Dither.NONE)


def save_png(im, path, quantized):
    ensure_dir(os.path.dirname(path))
    out = quantize(im) if quantized else im
    out.save(path, 'PNG', optimize=True)


def pack_cards():
    src = os.path.join(SRC_ART, 'cards')
    for name in sorted(os.listdir(src)):
        if not name.endswith('.png'):
            continue
        im = Image.open(os.path.join(src, name)).convert('RGBA')
        # 立绘四周留有大片透明，裁到内容边界，界面里再等比摆放
        bbox = im.split()[-1].getbbox()
        if bbox:
            im = im.crop(bbox)
        save_png(im, os.path.join(OUT_ART, 'cards', name), True)


def pack_sprites(folder, out_folder):
    """单位 / 建筑 / 特效：整目录转 256 色 PNG，保留子目录结构。"""
    src_root = os.path.join(SRC_ART, folder)
    for dirpath, _, files in os.walk(src_root):
        rel = os.path.relpath(dirpath, src_root)
        for name in sorted(files):
            if not name.endswith('.png'):
                continue
            im = Image.open(os.path.join(dirpath, name)).convert('RGBA')
            target = os.path.join(OUT_ART, out_folder, rel, name) if rel != '.' else os.path.join(OUT_ART, out_folder, name)
            save_png(im, target, True)


def pack_ui():
    src = os.path.join(SRC_ART, 'ui')
    for name in sorted(os.listdir(src)):
        if not name.endswith('.png'):
            continue
        # 候选图不进入产物
        if '__cand' in name:
            continue
        im = Image.open(os.path.join(src, name)).convert('RGBA')
        if name.startswith('ico_'):
            # 图标实际显示不超过 32 像素（高分屏 64），缩到 64 足够
            if im.width > 64:
                im = im.resize((64, 64), Image.LANCZOS)
            save_png(im, os.path.join(OUT_ART, 'ui', name), True)
        else:
            # 面板底板和按钮保持原图
            save_png(im, os.path.join(OUT_ART, 'ui', name), False)


def pack_map():
    im = Image.open(os.path.join(SRC_ART, 'map', 'map_bg.jpg')).convert('RGB')
    ensure_dir(os.path.join(OUT_ART, 'map'))
    im.save(os.path.join(OUT_ART, 'map', 'map_bg.jpg'), 'JPEG', quality=82, optimize=True)


def convert_audio(src_path, out_path, bitrate):
    ensure_dir(os.path.dirname(out_path))
    subprocess.run(
        ['afconvert', '-f', 'm4af', '-d', 'aac', '-b', str(bitrate), src_path, out_path],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def synth_kill_wav(path):
    """合成一个短促的"叮"声作为击败音效（两段上行音，带衰减）。"""
    rate = 44100
    notes = [(880.0, 0.07), (1318.5, 0.11)]
    frames = bytearray()
    for freq, dur in notes:
        count = int(rate * dur)
        for i in range(count):
            t = i / rate
            env = exp(-t * 22.0)
            value = sin(2 * pi * freq * t) * env * 0.5
            frames += int(value * 32767).to_bytes(2, 'little', signed=True)
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(bytes(frames))


def pack_audio():
    # 背景音乐四首：主页、战斗两首轮换、决战时刻（96k 立体声）
    music_dir = os.path.join(SRC_AUDIO, 'music')
    for src_name, out_name in (
        ('battle_loop.wav', 'battle_a.m4a'),
        ('battle_b.wav', 'battle_b.m4a'),
        ('home_loop.wav', 'home.m4a'),
        ('sudden_loop.wav', 'sudden.m4a'),
    ):
        src = os.path.join(music_dir, src_name)
        if not os.path.exists(src):
            sys.exit('缺少背景音乐源文件：%s（先在仓库根目录运行 python3 tools/generate_audio_pack.py）' % src)
        convert_audio(src, os.path.join(OUT_AUDIO, out_name), 96000)
    sfx_dir = os.path.join(SRC_AUDIO, 'sfx')
    for name in sorted(os.listdir(sfx_dir)):
        if not name.endswith('.wav'):
            continue
        convert_audio(os.path.join(sfx_dir, name), os.path.join(OUT_AUDIO, name[:-4] + '.m4a'), 64000)
    with tempfile.TemporaryDirectory() as tmp:
        wav = os.path.join(tmp, 'kill.wav')
        synth_kill_wav(wav)
        convert_audio(wav, os.path.join(OUT_AUDIO, 'kill.m4a'), 64000)


def load_font(size):
    """优先用系统苹方字体，找不到就退回默认字体（图标文字可能显示成方块，需要人工检查）。"""
    for path in ('/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Medium.ttc'):
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def build_icon():
    """300×300 作品图标：纯色底 + 水果大本营立绘 + 作品名。"""
    size = 300
    icon = Image.new('RGB', (size, size), (24, 58, 44))
    draw = ImageDraw.Draw(icon)
    # 底部一条浅色带，和战场草地呼应
    draw.rectangle([0, 214, size, size], fill=(38, 84, 58))
    hq = Image.open(os.path.join(SRC_ART, 'units', 'hq_fruit.png')).convert('RGBA')
    hq = hq.resize((176, 176), Image.LANCZOS)
    icon.paste(hq, ((size - 176) // 2, 18), hq)
    font = load_font(44)
    box = draw.textbbox((0, 0), WORK_NAME, font=font)
    draw.text(((size - (box[2] - box[0])) // 2 - box[0], 228), WORK_NAME, font=font, fill=(255, 244, 214))
    ensure_dir(OUT)
    icon.save(os.path.join(OUT, 'icon.png'), 'PNG', optimize=True)


def report():
    total = 0
    for dirpath, _, files in os.walk(OUT):
        for name in files:
            total += os.path.getsize(os.path.join(dirpath, name))
    print('产物目录：%s' % OUT)
    print('合计体积：%.2f MB（上限 8 MB）' % (total / 1048576))


def main():
    if not os.path.isdir(SRC_ART):
        sys.exit('找不到美术目录：%s' % SRC_ART)
    # 先清空旧产物，避免残留文件混进包里
    for folder in (OUT_ART, OUT_AUDIO):
        if os.path.isdir(folder):
            shutil.rmtree(folder)
    pack_cards()
    pack_sprites('units', 'units')
    pack_sprites('buildings', 'buildings')
    pack_sprites('fx', 'fx')
    pack_ui()
    pack_map()
    pack_audio()
    build_icon()
    report()


if __name__ == '__main__':
    main()
