#!/usr/bin/env python3
"""狐狸形象资产：源 PNG → 透明底标志 + favicon/logo 副本。

为什么单独一个脚本（而不是并进 build-brand-assets.py）：
  · `build-brand-assets.py` 是**矢量**资产（首图 / 架构图 / 六边形标志）的生成器，
    全部用 SVG 路径描述，改一个字重排一次；
  · 狐狸是**位图**源（`design-system/brand/source/acf-mark-bare.png`，人手出的图），
    仓库里没有、也不该有它的矢量稿。
  两条流水线的事实源不同（矢量路径 vs 位图），混在一个脚本里会让两边都难读。

这个脚本做什么：
  1. 把裸形狐狸**紧裁**到内容边界（源图 1254² 里狐狸只占 83%，直接缩放会显得小）；
  2. 补成正方形、四周留 8% 安全边距（任务栏 / 圆形头像 / 浏览器标签会裁到主体）；
  3. 输出 1024（执行器应用图标源）与 256（favicon / 站点 logo）两档；
  4. 把 256 档**内嵌成 SVG**（base64 PNG），favicon 与文档站 logo 仍是单文件；
     内嵌前会先做一次「视觉等价」的降熵重编码（见 `svg_payload()` 上方那段：
     这一步只减小载荷，不改 256 档 PNG 产物本身）；
  5. 写两份落地副本（admin-web 的 favicon、docs-site 的 logo）。

**为什么是透明底、没有底板**（2026-11-02 改）：
  第一版把狐狸合成到品牌深色圆角底板上（怕白狐在浅色桌面上隐身）。实测在任务栏 /
  托盘里它就是个**深色贴纸**——满幅方块，与旁边那些自带透明轮廓的系统图标并排时
  尤其难看。而狐狸本身并不靠底板才看得见：它是**灰蓝头 + 淡紫身 + 白脸**，
  浅底深底都立得住（实测 24px 以上都清楚）。底板只解决「16px 下的对比」，
  却用「每个尺寸都像贴纸」来付账——不值。所以去掉底板，图标回归「浮空图形」。

用法：python3 scripts/brand/build-fox-assets.py
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import pathlib
import zlib

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC_DIR = ROOT / "design-system/brand/source"
GEN_DIR = ROOT / "design-system/brand/generated"
SVG_DIR = ROOT / "design-system/brand/svg"

# 安全边距：四周各留 8%（README §4 的「出框留白」纪律，六边形那边是 6/64）
MARGIN = 0.08
# 裁剪阈值：源图整幅铺了一层 **alpha=1** 的近透明残影（实测），
# 用 `getbbox()`（alpha>0）会把整块画布都算成内容，裁出来左边多 203px 空白，
# 居中之后可见的狐狸被推到右边 **5.7%**——肉眼一眼就看出来「不居中」。
# 所以按阈值取 bbox：alpha ≥ 8 才算内容。
ALPHA_FLOOR = 8
# 居中自检容差：bbox 中心与画布中心的偏差不得超过 1%（超出即构建失败，不产出歪图）
CENTER_TOLERANCE = 0.01


def load_bare() -> Image.Image:
    """裸形狐狸（透明底）。缺失即报错。"""
    path = SRC_DIR / "acf-mark-bare.png"
    if not path.exists():
        raise SystemExit(
            f"缺少源图 {path}\n"
            "  需要一张透明底的狐狸图（不带底板）。"
        )
    return Image.open(path).convert("RGBA")


def content_bbox(mark: Image.Image) -> tuple[int, int, int, int] | None:
    """按 alpha 阈值取内容边界（不能用 `getbbox()`，理由见 ALPHA_FLOOR）。"""
    alpha = mark.getchannel("A").point(lambda v: 255 if v >= ALPHA_FLOOR else 0)
    return alpha.getbbox()


def center_offset(img: Image.Image) -> tuple[float, float]:
    """返回内容 bbox 中心相对画布中心的偏移（比例，+ = 偏右/偏下）。"""
    bbox = content_bbox(img)
    if bbox is None:
        return (1.0, 1.0)
    side = img.size[0]
    cx = (bbox[0] + bbox[2]) / 2
    cy = (bbox[1] + bbox[3]) / 2
    return ((cx - side / 2) / side, (cy - side / 2) / side)


def assert_centered(img: Image.Image, what: str) -> None:
    """构建期自检：产出图的 bbox 中心必须与画布中心重合（容差 1%）。"""
    dx, dy = center_offset(img)
    if abs(dx) > CENTER_TOLERANCE or abs(dy) > CENTER_TOLERANCE:
        raise SystemExit(
            f"{what}：内容不居中（水平 {dx * 100:+.1f}%，垂直 {dy * 100:+.1f}%，"
            f"容差 ±{CENTER_TOLERANCE * 100:.0f}%）——检查 content_bbox 的阈值与裁剪逻辑"
        )


def normalize(mark: Image.Image, size: int) -> Image.Image:
    """紧裁到内容边界 → 补正方形 → 留安全边距 → 缩放到目标尺寸。"""
    bbox = content_bbox(mark)
    if bbox is None:  # 全透明图：直接缩放，避免后续崩
        return mark.resize((size, size), Image.LANCZOS)
    content = mark.crop(bbox)
    side = max(content.size)
    pad = round(side * MARGIN)
    canvas = Image.new("RGBA", (side + 2 * pad, side + 2 * pad), (0, 0, 0, 0))
    canvas.alpha_composite(
        content,
        ((side - content.size[0]) // 2 + pad, (side - content.size[1]) // 2 + pad),
    )
    return canvas.resize((size, size), Image.LANCZOS)


# ---------------------------------------------------------------------------
# SVG 载荷编码（F4，2026-12-01）
#
# **先摆事实**：`acf-fox.svg` 里没有一条 `<path>`。它是一个 `<svg>` 外壳 + 一段
# 内嵌 base64 PNG（`<image href="data:image/png;base64,…">`）。所以对这类文件谈
# 「路径坐标量化 / 合并同色路径 / 删不可见层 / svgo」全部落空——那些是矢量手段，
# 而这里一个矢量节点都没有。它 54.9 KB gz 的来源只有一个：256 档 PNG 本身 54.4 KB，
# base64 之后 gzip 几乎压不动（+1%）。
#
# **熵在哪**：源图是 LANCZOS 从 1024 缩到 256 的，重采样振铃把「看不见的抖动」
# 写进了每一个像素：
#   · alpha 有 **247 个**不同取值，其中 16,047 px 是 253、4,634 px 是 252、
#     3,570 px 是 254 —— 三者肉眼完全不可分，却让每一行像素都要重新编码，
#     PNG 的 filter 收益被这点噪声吃干净；
#   · RGB 每通道 251~252 个取值（渐变本身是低频的，多出来的都是振铃）。
#
# **对策（三步降熵，不改格式、不加依赖、不动 256 档 PNG 产物）**：
#   1. alpha 收口：>=250 → 255、<=8 → 0（8 与本脚本 `ALPHA_FLOOR` 同一口径，
#      也就是说「本来就当透明」的那一层直接归零）；
#   2. RGB 与 alpha 各量化到 5 bit（32 级）：渐变每级差 8/255 ≈ 3%，
#      实测在 32 / 96 / 256 三个渲染尺寸 × 亮/暗两个底上，与原件相比
#      单通道最大像素差 ≤ 8（Chrome 实拍 diff，见下方 SVG_PAYLOAD_* 注释）；
#   3. 重新编码 PNG（optimize + compress_level=9）。
# 结果：**54,931 → 26,664 B gz（-51.5%）**；raw 72,735 → 35,234 B。
#
# **为什么不换 WebP（实测过）**：WebP q=90 的 gz 只有 15 KB，但 256 档渲染的
# 单通道最大像素差 **63**（渐变区出现可见色块），而且 SVG `<image>` 里的 WebP
# 并不像 PNG 那样「到处都能显示」——favicon 位是老 Safari 与部分非 Blink/Gecko
# 光栅器的盲区。品牌图是长期资产、还要被文档站和 favicon 共用，为了 11 KB
# 去赌「某些环境直接不显示」不划算。同理没有走 4 bit（gz 22.3 KB，但渐变出现
# 肉眼可见的色阶带）。
#
# 注意：这两个常量只影响 **SVG 载荷**，不影响 `acf-fox-256.png`（banner 内嵌的
# 就是它，`check-brand-drift` 判据①③按字节比对那份文件）。改这里不会牵动
# banner / 桌面图标 / README 图标。
# ---------------------------------------------------------------------------
SVG_PAYLOAD_RGB_BITS = 5
SVG_PAYLOAD_ALPHA_BITS = 5
# alpha 收口的两端：>= ceil 视作全不透明、<= floor 视作全透明（floor 与 ALPHA_FLOOR 同源）
SVG_PAYLOAD_ALPHA_CEIL = 250


def _quant_lut(bits: int, *, top_full: bool = False) -> list[int]:
    """N-bit 均匀量化的查找表（取每档中点）。

    `top_full`：**整档最高位映射成 255**，而不是中点（5 bit 的中点是 252）。
    为什么要动这一档：不这么做，收口后的「全不透明」区会出现 252 与 255 两种
    取值交替（alpha 收口把它推到 255，量化又把它拉回 252），凭空多出一层噪声，
    实测让载荷多 463 B。而且 252 会让暗色底透出 1.2% 底色——虽然量不出来，
    但它是一个**没有理由的不透明**。
    """
    step = 256 >> bits
    lut = [min(255, (v // step) * step + step // 2) for v in range(256)]
    # 最低档必须回到 **0**：中点取值会把 0 抬成 4，等于把上面 alpha 收口的成果
    # 又还回去（全透明区变成 alpha=4，暗色底上整块画布浮一层 1.6% 的底色）。
    lut[0] = 0
    if top_full:
        lut = [255 if v >= 256 - step else x for v, x in enumerate(lut)]
    return lut


def svg_payload(small: Image.Image) -> bytes:
    """把 256 档的 RGBA 压成「视觉等价、熵更低」的 PNG，专供 SVG 内嵌用。

    四步（顺序有意义）：
      1. alpha 收口：>= 250 → 255、<= ALPHA_FLOOR → 0（8 与 `content_bbox` 同源）；
      2. RGB 量化到 5 bit（中点取值）；
      3. alpha 量化到 5 bit（**最高档取满 255**，理由见 `_quant_lut`）；
      4. 全透明像素的 RGB 清 0：本来有 38 个不可见像素还带着原色，
         它们对画面零贡献，却让 PNG 在该行 filter 上白付字节。
    """
    r, g, b, a = small.convert("RGBA").split()
    a = a.point(
        lambda v: 255
        if v >= SVG_PAYLOAD_ALPHA_CEIL
        else (0 if v <= ALPHA_FLOOR else v)
    )
    rgb_lut = _quant_lut(SVG_PAYLOAD_RGB_BITS)
    a_lut = _quant_lut(SVG_PAYLOAD_ALPHA_BITS, top_full=True)
    merged = Image.merge(
        "RGBA", (r.point(rgb_lut), g.point(rgb_lut), b.point(rgb_lut), a.point(a_lut))
    )
    # 全透明处清 0：mask=255 保留原像素，mask=0 换成纯透明黑
    keep = merged.getchannel("A").point(lambda v: 0 if v == 0 else 255)
    merged = Image.composite(merged, Image.new("RGBA", merged.size, (0, 0, 0, 0)), keep)
    buf = io.BytesIO()
    merged.save(buf, "PNG", optimize=True, compress_level=9)
    return buf.getvalue()


def svg_with_embedded_png(small: Image.Image, size: int) -> str:
    """把 PNG 内嵌进 SVG：单文件、浏览器可直接当 favicon 用，引用路径不用改。

    `href`（SVG2）与 `xlink:href` 二选一即可，这里只留前者：目标浏览器
    （Chrome / Firefox / Safari 12+）都认，省掉一行命名空间与属性的重复。
    """
    b64 = base64.b64encode(svg_payload(small)).decode("ascii")
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" '
        f'viewBox="0 0 {size} {size}" width="{size}" height="{size}" role="img">\n'
        f"  <title>AutoCodeFlow</title>\n"
        f'  <image width="{size}" height="{size}" '
        f'href="data:image/png;base64,{b64}"/>\n'
        f"</svg>\n"
    )


def main() -> None:
    bare = load_bare()
    GEN_DIR.mkdir(parents=True, exist_ok=True)

    full = normalize(bare, 1024)
    assert_centered(full, "acf-fox-1024.png")
    full_path = GEN_DIR / "acf-fox-1024.png"
    full.save(full_path, optimize=True)

    small = normalize(bare, 256)
    assert_centered(small, "acf-fox-256.png")
    small_path = GEN_DIR / "acf-fox-256.png"
    small.save(small_path, optimize=True)

    # 居中度量写盘（守卫据此判定「图标是否居中」，用 sha256 防度量过期）
    dx, dy = center_offset(small)
    metrics = {
        "sha256": hashlib.sha256(small_path.read_bytes()).hexdigest(),
        "centerOffsetX": round(dx, 6),
        "centerOffsetY": round(dy, 6),
        "tolerance": CENTER_TOLERANCE,
        "alphaFloor": ALPHA_FLOOR,
        "note": "由 build-fox-assets.py 生成；守卫 scripts/check-brand-drift.mjs 校验",
    }
    (GEN_DIR / "acf-fox-metrics.json").write_text(
        json.dumps(metrics, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    svg = svg_with_embedded_png(small, 256)
    (SVG_DIR / "acf-fox.svg").write_text(svg, encoding="utf-8")

    # 落地副本：favicon 与文档站 logo 只能吃静态文件
    (ROOT / "apps/admin-web/public/acf-fox.svg").write_text(svg, encoding="utf-8")
    (ROOT / "packages/docs-site/public/logo.svg").write_text(svg, encoding="utf-8")

    # 桌面执行器渲染层（2026-11-02）：顶栏 / 向导品牌位 / 向导 hero 三处原本是
    # `Icon name="zap"`（闪电）。换狐狸时必须**同源**，否则又是一份「仓库里没有源」
    # 的图。128 档的理由：三处显示尺寸 26 / 34 / 48，最大 48×DPR2=96 < 128；
    # 再大一档（256 内嵌 SVG）在 48px 里看不出差别，却让包体多 40KB。
    # 渲染层只用一张，由 check-brand-drift 判据⑦与上面三处源码锚点一起钉住。
    desktop = ROOT / "apps/executor-desktop/src/renderer/assets/acf-fox.png"
    desktop.parent.mkdir(parents=True, exist_ok=True)
    normalize(bare, 128).save(desktop, optimize=True)

    # README 标题旁的独立图标（2026-11-02）：GitHub 正文里用 `width="48"` 显示，
    # 96 档 = 2x，视网膜屏也是锐的；256 档在这里是白付 41KB（53→12）。
    # 它必须走这条流水线而不是手工缩一张：手缩的图会在源图更新后悄悄变旧，
    # 而这正是本脚本存在的理由（见文件头「为什么单独一个脚本」）。
    readme_icon = ROOT / "docs/assets/acf-fox-96.png"
    normalize(bare, 96).save(readme_icon, optimize=True)

    for p in (full_path, small_path, desktop, readme_icon):
        print(f"  {p.relative_to(ROOT)}  {p.stat().st_size // 1024} KB")
    print(f"  居中偏移：水平 {dx * 100:+.2f}% / 垂直 {dy * 100:+.2f}%（容差 ±{CENTER_TOLERANCE * 100:.0f}%）")
    print(
        f"  design-system/brand/svg/acf-fox.svg  {len(svg) / 1024:.1f} KB raw / "
        f"{len(zlib.compress(svg.encode(), 9)) / 1024:.1f} KB gzip9"
        f"（载荷 {len(svg_payload(small))} B ← 256 档 PNG {small_path.stat().st_size} B，"
        f"rgb{SVG_PAYLOAD_RGB_BITS}bit/alpha{SVG_PAYLOAD_ALPHA_BITS}bit）"
    )


if __name__ == "__main__":
    main()
