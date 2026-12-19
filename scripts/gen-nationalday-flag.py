# 生成国庆主题素材：中华人民共和国国旗（五星红旗） PNG
# 规格 GB 12982：30x20 网格，大星中心 (5,5) 半径 3；小星中心 (10,2)(12,4)(12,7)(10,9) 半径 1
# 颜色：红 #EE1C25 黄 #FFFF00
import math
from PIL import Image, ImageDraw

W, H = 900, 600          # 3x 网格（30x20 → 每格 30px）
GRID = W / 30.0
RED = (238, 28, 37)
YELLOW = (255, 255, 0)
SS = 4                    # 超采样倍数（抗锯齿）
SW, SH = W * SS, H * SS


def star(cx, cy, r, aim_at=None):
    """返回五角星多边形顶点（坐标为像素，超采样空间）。aim_at 给定时，一个尖角指向该点。"""
    cx, cy, r = cx * SS, cy * SS, r * SS
    inner = r * 0.381966
    if aim_at is None:
        angle0 = -math.pi / 2          # 尖角朝正上
    else:
        ax, ay = aim_at[0] * SS, aim_at[1] * SS
        angle0 = math.atan2(ay - cy, ax - cx)
    pts = []
    for k in range(10):
        ang = angle0 + k * math.pi / 5
        rr = r if k % 2 == 0 else inner
        pts.append((cx + rr * math.cos(ang), cy + rr * math.sin(ang)))
    return pts


img = Image.new('RGB', (SW, SH), RED)
d = ImageDraw.Draw(img)

big_c = (5 * GRID, 5 * GRID)
d.polygon(star(5 * GRID, 5 * GRID, 3 * GRID), fill=YELLOW)
for (gx, gy) in [(10, 2), (12, 4), (12, 7), (10, 9)]:
    d.polygon(star(gx * GRID, gy * GRID, 1 * GRID, aim_at=big_c), fill=YELLOW)

img = img.resize((W, H), Image.LANCZOS)
import os
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'frontend', 'public', 'themes', 'nationalday', 'flag.png')
out = os.path.normpath(out)
os.makedirs(os.path.dirname(out), exist_ok=True)
img.save(out, 'PNG', optimize=True)
print('saved', out, os.path.getsize(out))
