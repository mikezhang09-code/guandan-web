#!/usr/bin/env python3
"""重新生成 sfx.js 里的牌声数据 (DATA 那一行)。

来源: Kenney "Casino Audio" (CC0 公有领域, https://kenney.nl/assets/casino-audio),
      真实扑克牌录音 (滑牌 / 拍牌 / 洗牌 / 展牌)。
处理: 去直流 → 高通 150Hz(去桌面低频轰鸣) → 低通 9kHz(去嘶声) → 裁掉开头静音(录音原本有
      最多 0.4 秒空白, 会让出牌声明显慢半拍) → 截掉尾巴并淡出 → 按"有声部分"的 RMS 统一响度
      → 单声道 96kbps MP3 → base64 内联进 sfx.js (这样直接双击打开 html 也能用)。
选材: 底噪较高的几条 (card-shove-*, 底噪约 -39dB, 偏刺耳) 不用。

依赖: Python 3.8+, numpy, ffmpeg 命令行。
用法: python3 tools/gen_sfx.py            # 自动下载素材包
      python3 tools/gen_sfx.py 素材.zip   # 用已下载的 zip
只替换 sfx.js 中以 "  var DATA = " 开头的那一行, 播放逻辑不动。
"""
import base64, io, json, os, re, subprocess, sys, tempfile, urllib.request, wave, zipfile

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'https://opengameart.org/sites/default/files/kenney_casino-audio.zip'
SR = 44100
# 名称: (源文件, 最长毫秒, 目标响度 dBFS RMS, 淡出毫秒[, 低通 Hz, 淡入毫秒])
PLAN = {
    'deal': (['card-slide-1', 'card-slide-2', 'card-slide-3', 'card-slide-5', 'card-slide-6'], 220, -22, 40),
    # 发牌用的柔和版: 只取高频少的几条, 低通到 3kHz、16ms 软起音, 去掉"沙沙"和"啪"的硬感
    'dealSoft': (['card-slide-1', 'card-slide-3', 'card-slide-8'], 220, -27, 70, 3000, 16),
    'play': (['card-place-1', 'card-place-2', 'card-place-3', 'card-place-4'], 260, -18, 40),
    'shuffle': (['card-shuffle'], 1500, -24, 300),
    'fan': (['card-fan-2'], 520, -24, 40),
}


def decode(data):
    with tempfile.NamedTemporaryFile(suffix='.ogg', delete=False) as f:
        f.write(data); src = f.name
    try:
        out = subprocess.run(['ffmpeg', '-v', 'error', '-i', src, '-ac', '1', '-ar', str(SR), '-f', 'wav', '-acodec', 'pcm_s16le', '-'],
                             check=True, capture_output=True).stdout
    finally:
        os.remove(src)
    w = wave.open(io.BytesIO(out))
    return np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float64) / 32768


def biquad(x, kind, f0, q=0.707):
    w = 2 * np.pi * f0 / SR; a = np.sin(w) / (2 * q); c = np.cos(w)
    b = [(1 - c) / 2, 1 - c, (1 - c) / 2] if kind == 'lp' else [(1 + c) / 2, -(1 + c), (1 + c) / 2]
    A = [1 + a, -2 * c, 1 - a]
    b = [v / A[0] for v in b]; A = [v / A[0] for v in A]
    y = np.zeros_like(x); x1 = x2 = y1 = y2 = 0.0
    for i, v in enumerate(x):
        o = b[0] * v + b[1] * x1 + b[2] * x2 - A[1] * y1 - A[2] * y2
        x2, x1, y2, y1 = x1, v, y1, o; y[i] = o
    return y


def process(x, max_ms, target_db, fade_ms, lp=9000, fade_in_ms=1):
    x = x - x.mean(); x = biquad(x, 'hp', 150 if lp >= 9000 else 220); x = biquad(x, 'lp', lp)
    if lp < 9000: x = biquad(x, 'lp', lp * 1.3)
    win = 220; a = np.abs(x); n = len(a) // win; env = a[:n * win].reshape(n, win).max(1); pk = env.max()
    start = max(0, int(np.argmax(env > pk * 0.08)) * win - int(0.003 * SR))
    above = np.where(env > pk * 10 ** (-38 / 20))[0]
    end = min((above[-1] + 1) * win + int(0.02 * SR), start + int(max_ms / 1000 * SR), len(x))
    y = x[start:end].copy()
    fi = max(1, int(fade_in_ms / 1000 * SR)); y[:fi] *= np.sin(np.linspace(0, np.pi / 2, fi)) ** 2
    fo = min(int(fade_ms / 1000 * SR), len(y) // 2); y[-fo:] *= np.linspace(1, 0, fo) ** 2
    act = y[np.abs(y) > np.abs(y).max() * 0.05]
    y *= 10 ** (target_db / 20) / np.sqrt((act ** 2).mean())
    if np.abs(y).max() > 0.89: y *= 0.89 / np.abs(y).max()
    return y


def to_mp3(y):
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(y, -1, 1) * 32767).astype(np.int16).tobytes())
    return subprocess.run(['ffmpeg', '-v', 'error', '-f', 'wav', '-i', '-', '-acodec', 'libmp3lame', '-b:a', '96k', '-ac', '1', '-f', 'mp3', '-'],
                          input=buf.getvalue(), check=True, capture_output=True).stdout


def main():
    raw = open(sys.argv[1], 'rb').read() if len(sys.argv) > 1 else urllib.request.urlopen(URL).read()
    z = zipfile.ZipFile(io.BytesIO(raw))
    data = {}
    for name, spec in PLAN.items():
        files, max_ms, db, fade = spec[:4]; extra = spec[4:]
        data[name] = []
        for f in files:
            y = process(decode(z.read(f'Audio/{f}.ogg')), max_ms, db, fade, *extra)
            mp3 = to_mp3(y)
            data[name].append('data:audio/mpeg;base64,' + base64.b64encode(mp3).decode())
            print(f'{name:8s} <- {f:14s} {len(y) / SR * 1000:5.0f}ms {len(mp3):6d}B')
    path = os.path.join(ROOT, 'sfx.js')
    js = open(path, encoding='utf8').read()
    js, n = re.subn(r'^  var DATA = .*;$', lambda m: '  var DATA = ' + json.dumps(data) + ';', js, count=1, flags=re.M)
    if n != 1: sys.exit('sfx.js 里找不到 "  var DATA = ...;" 这一行')
    open(path, 'w', encoding='utf8').write(js)
    print('已更新 sfx.js')


if __name__ == '__main__':
    main()
