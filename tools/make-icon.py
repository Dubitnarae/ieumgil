# 앱 아이콘 build/icon.png 를 그린다: 소리·빛·방송 세 갈래 길이 하나로 이어지는 모양.
# 실행: python tools/make-icon.py  (Pillow 필요)
from pathlib import Path
from PIL import Image, ImageDraw

S = 1024  # 크게 그리고 줄여서 가장자리를 부드럽게
W = 60  # 길의 굵기
JOIN, END = (560, 512), (840, 512)
ROADS = ((250, (86, 196, 130, 255)), (512, (51, 140, 237, 255)), (774, (251, 179, 21, 255)))

img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([24, 24, S - 24, S - 24], radius=200, fill=(25, 25, 25, 255))


def dot(x, y, r, color):
    d.ellipse([x - r, y - r, x + r, y + r], fill=color)


for y, color in ROADS:
    # 왼쪽에서 수평으로 나와 가운데 점으로 부드럽게 모이는 곡선
    for i in range(401):
        t = i / 400
        ease = t * t * (3 - 2 * t)
        dot(190 + (JOIN[0] - 190) * t, y + (JOIN[1] - y) * ease, W / 2, color)
for x in range(JOIN[0], END[0] + 1):
    dot(x, JOIN[1], W / 2, (240, 243, 248, 255))
for y, color in ROADS:
    dot(190, y, 62, color)
dot(*JOIN, 74, (240, 243, 248, 255))
dot(*JOIN, 34, (25, 25, 25, 255))
dot(*END, 62, (240, 243, 248, 255))

out = Path(__file__).resolve().parent.parent / 'build' / 'icon.png'
out.parent.mkdir(exist_ok=True)
img.resize((512, 512), Image.LANCZOS).save(out)
