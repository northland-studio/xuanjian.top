#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成方块顶面贴图图集（GIS C 路线：高缩放用贴图，低缩放用平均色）。

输入：
  - 客户端 jar（默认 D:\\我的世界\\.minecraft\\versions\\26.2\\26.2.jar），读 assets/minecraft/textures/block/*.png
  - lib/gis/block-colors.json（服务端调色板的方块名全集）
输出：
  - frontend/public/gis/blocks-atlas.png      图集（16px 单格 + 1px 边缘 padding）
  - lib/gis/block-textures.json               { 方块名: 图集序号 }
  - lib/gis/block-atlas.json                  图集元数据（尺寸/格宽/列数/版本号）

用法：
  python scripts/gis-gen-texture-atlas.py [--jar 路径]
"""

import hashlib
import io
import json
import os
import sys
import zipfile

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_JAR = r'D:\我的世界\.minecraft\versions\26.2\26.2.jar'
BLOCK_COLORS = os.path.join(ROOT, 'lib', 'gis', 'block-colors.json')
OUT_ATLAS = os.path.join(ROOT, 'frontend', 'public', 'gis', 'blocks-atlas.png')
OUT_MAP = os.path.join(ROOT, 'lib', 'gis', 'block-textures.json')
OUT_META = os.path.join(ROOT, 'lib', 'gis', 'block-atlas.json')

TILE = 16
PAD = 1
SLOT = TILE + PAD * 2
COLS = 32

TOP_ALIAS = {
    'grass_block': 'grass_block_top',
    'mycelium': 'mycelium_top',
    'podzol': 'podzol_top',
    'dirt_path': 'dirt_path_top',
    'grass_path': 'dirt_path_top',
    'water': 'water_still',
    'lava': 'lava_still',
    'fire': 'fire_0',
    'soul_fire': 'soul_fire_0',
    'chiseled_bookshelf': 'chiseled_bookshelf_top',
    'decorated_pot': 'decorated_pot_top',
}

VAR_RULES = (
    ('_wall_hanging_sign', ('_planks', '_wool', 's', '')),
    ('_wall_sign', ('_planks', '_wool', 's', '')),
    ('_hanging_sign', ('_planks', '_wool', 's', '')),
    ('_fence_gate', ('_planks', '_wool', 's', '')),
    ('_pressure_plate', ('_planks', '_wool', 's', '')),
    ('_trapdoor', ('_planks', 's', '')),
    ('_candle_cake', ('',)),
    ('_wall_banner', ('_wool', '_banner', 's', '')),
    ('_wall_fan', ('_coral_fan', '')),
    ('_wall_torch', ('torch',)),
    ('_slab', ('_planks', '_wool', 's', '')),
    ('_stairs', ('_planks', '_wool', 's', '')),
    ('_button', ('_planks', '_wool', 's', '')),
    ('_fence', ('_planks', 's', '')),
    ('_door', ('_planks', 's', '')),
    ('_sign', ('_planks', 's', '')),
    ('_carpet', ('_wool', '')),
    ('_bed', ('_wool', '')),
    ('_banner', ('_wool', '')),
    ('_wall', ('s', '')),
)

EXTRA_ALIAS = {
    'oak_wood': 'oak_log', 'birch_wood': 'birch_log', 'spruce_wood': 'spruce_log',
    'jungle_wood': 'jungle_log', 'acacia_wood': 'acacia_log', 'dark_oak_wood': 'dark_oak_log',
    'mangrove_wood': 'mangrove_log', 'cherry_wood': 'cherry_log',
    'stripped_oak_wood': 'stripped_oak_log', 'stripped_birch_wood': 'stripped_birch_log',
    'stripped_spruce_wood': 'stripped_spruce_log', 'stripped_jungle_wood': 'stripped_jungle_log',
    'stripped_acacia_wood': 'stripped_acacia_log', 'stripped_dark_oak_wood': 'stripped_dark_oak_log',
    'stripped_mangrove_wood': 'stripped_mangrove_log', 'stripped_cherry_wood': 'stripped_cherry_log',
    'grass_block_snow': 'snow',
    'barrier': None, 'air': None, 'cave_air': None, 'void_air': None, 'light': None,
    'structure_void': None, 'end_portal': None, 'end_gateway': None,
    'moving_piston': 'piston_inner',
    'beetroots': 'beetroots_stage3', 'wheat': 'wheat_stage7',
    'carrots': 'carrots_stage3', 'potatoes': 'potatoes_stage3',
    'attached_melon_stem': 'melon_stem', 'attached_pumpkin_stem': 'pumpkin_stem',
    'kelp': 'kelp_plant', 'weeping_vines_plant': 'weeping_vines',
    'twisting_vines_plant': 'twisting_vines', 'cocoa': 'cocoa_stage2',
    'sweet_berry_bush': 'sweet_berry_bush_stage3', 'bamboo': 'bamboo_block_top',
    'frosted_ice': 'ice', 'brittle_ice': 'ice', 'chiseled_packed_ice': 'packed_ice',
    'candle_cake': 'cake', 'bubble_column': 'water_still', 'dried_kelp_block': 'dried_kelp_side',
    'campfire': 'campfire_log', 'chest': 'oak_planks', 'ender_chest': 'obsidian',
    'dispenser': 'furnace_top', 'dropper': 'furnace_top',
}

TINT_GRASS = (0x91, 0xBD, 0x59)
TINT_FOLIAGE = (0x79, 0xC0, 0x5A)
TINT_WATER = (0x3F, 0x76, 0xE4)


def load_textures(jar_path):
    out = {}
    with zipfile.ZipFile(jar_path) as z:
        for name in z.namelist():
            if not name.startswith('assets/minecraft/textures/block/') or not name.endswith('.png'):
                continue
            key = name[len('assets/minecraft/textures/block/'):-4]
            try:
                im = Image.open(io.BytesIO(z.read(name)))
                im.load()
            except Exception:
                continue
            im = im.convert('RGBA')
            w, h = im.size
            if h > w and h % w == 0:
                im = im.crop((0, 0, w, w))
            if im.size != (TILE, TILE):
                im = im.resize((TILE, TILE), Image.NEAREST)
            out[key] = im
    return out


def tint(im, rgb):
    px = im.load()
    r, g, b = rgb[:3]
    for y in range(TILE):
        for x in range(TILE):
            pr, pg, pb, pa = px[x, y]
            if pa == 0:
                continue
            px[x, y] = (pr * r // 255, pg * g // 255, pb * b // 255, pa)
    return im


def pick_texture(name, textures):
    if name in EXTRA_ALIAS:
        alias = EXTRA_ALIAS[name]
        if alias is None:
            return None, None
        return (alias, None) if alias in textures else (None, None)

    if name.endswith('candle_cake') and 'cake' in textures:
        return 'cake', None

    tint_rgb = None
    if name in ('grass_block', 'short_grass', 'tall_grass', 'fern', 'large_fern'):
        tint_rgb = TINT_GRASS
    elif name.endswith('_leaves') or name in ('vine', 'mangrove_roots'):
        tint_rgb = TINT_FOLIAGE
    elif name == 'water':
        tint_rgb = TINT_WATER

    cand = TOP_ALIAS.get(name, name)
    if cand in textures:
        return cand, tint_rgb

    for suf, bases in VAR_RULES:
        if name.endswith(suf):
            base = name[: -len(suf)]
            for bs in bases:
                for key in (base + bs, base + bs + '_top', base + '_block'):
                    if key and key in textures:
                        t = TINT_FOLIAGE if key.endswith('_leaves') else None
                        return key, t
            break

    if name + '_top' in textures:
        return name + '_top', tint_rgb
    return None, None


def main():
    jar = DEFAULT_JAR
    if '--jar' in sys.argv:
        jar = sys.argv[sys.argv.index('--jar') + 1]
    if not os.path.exists(jar):
        sys.exit('jar 不存在: %s' % jar)

    textures = load_textures(jar)
    print('jar 内方块贴图: %d' % len(textures))

    colors = json.load(open(BLOCK_COLORS, encoding='utf-8'))
    names = sorted(colors.keys())
    print('调色板方块: %d' % len(names))

    mapping = {}
    entries = []
    missing = []
    for name in names:
        key, tint_rgb = pick_texture(name, textures)
        if not key:
            missing.append(name)
            continue
        im = textures[key].copy()
        if tint_rgb:
            im = tint(im, tint_rgb)
        entries.append(im)
        mapping[name] = len(entries) - 1

    atlas = Image.new('RGBA', (COLS * SLOT, ((len(entries) + COLS - 1) // COLS) * SLOT), (0, 0, 0, 0))
    for idx, im in enumerate(entries):
        cx = (idx % COLS) * SLOT + PAD
        cy = (idx // COLS) * SLOT + PAD
        atlas.paste(im, (cx, cy))
        top = im.crop((0, 0, TILE, 1)).resize((TILE, PAD), Image.NEAREST)
        bottom = im.crop((0, TILE - 1, TILE, TILE)).resize((TILE, PAD), Image.NEAREST)
        atlas.paste(top, (cx, cy - PAD))
        atlas.paste(bottom, (cx, cy + TILE))
        for row in range(TILE):
            left = im.crop((0, row, 1, row + 1)).resize((PAD, 1), Image.NEAREST)
            right = im.crop((TILE - 1, row, TILE, row + 1)).resize((PAD, 1), Image.NEAREST)
            atlas.paste(left, (cx - PAD, cy + row))
            atlas.paste(right, (cx + TILE, cy + row))

    os.makedirs(os.path.dirname(OUT_ATLAS), exist_ok=True)
    atlas.save(OUT_ATLAS, optimize=True)

    version = hashlib.sha1(atlas.tobytes()).hexdigest()[:10]
    meta = {
        'url': '/gis/blocks-atlas.png',
        'tile': TILE,
        'pad': PAD,
        'slot': SLOT,
        'cols': COLS,
        'rows': (len(entries) + COLS - 1) // COLS,
        'count': len(entries),
        'version': version,
    }
    with open(OUT_MAP, 'w', encoding='utf-8') as f:
        json.dump(mapping, f, ensure_ascii=False, indent=0, sort_keys=True)
    with open(OUT_META, 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    print('图集: %dx%d, %d 块, %d 字节' % (atlas.size[0], atlas.size[1], len(entries), os.path.getsize(OUT_ATLAS)))
    print('未找到贴图（回落平均色）: %d' % len(missing))
    if missing:
        print('  ' + ', '.join(missing[:40]) + (' ...' if len(missing) > 40 else ''))
    print('版本: %s' % version)


if __name__ == '__main__':
    main()
