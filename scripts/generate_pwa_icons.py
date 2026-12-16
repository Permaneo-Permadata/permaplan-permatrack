#!/usr/bin/env python3
"""Deterministic N0 generator for PermaPlan / PermaTrack PWA PNG icons.

Reads the official Permaneo monogram paths from
`apps/web/public/brand/favicon.svg` and renders crisp, maskable-safe PNG icons
(192x192, 512x512, and 180x180 apple-touch-icon) onto `#051235` with a subtle
`#6467C1` accent. Uses Pillow (PIL) with 4x supersampling when available, and
falls back to a pure-Python PNG encoder (`struct` + `zlib`) otherwise.
"""

from __future__ import annotations

import re
import struct
import sys
import xml.etree.ElementTree as ET
import zlib
from pathlib import Path
from typing import Iterable, List, Sequence, Tuple

try:
    from PIL import Image, ImageDraw  # type: ignore

    HAS_PIL = True
except ImportError:
    HAS_PIL = False

ROOT_DIR = Path(__file__).resolve().parent.parent
BRAND_DIR = ROOT_DIR / "apps" / "web" / "public" / "brand"
FAVICON_SVG = BRAND_DIR / "favicon.svg"

# Official Grupo Permaneo palette
BG_NAVY = (5, 18, 53)        # #051235
BG_NAVY_LIGHT = (12, 28, 71) # #0C1C47
ACCENT_INDIGO = (100, 103, 193)  # #6467C1
DEFAULT_MARK_WHITE = (254, 255, 250)  # #FEFFFA

TARGETS: List[Tuple[str, int]] = [
    ("icon-192.png", 192),
    ("icon-512.png", 512),
    ("apple-touch-icon.png", 180),
]

Point = Tuple[float, float]
Polygon = List[Point]


def hex_to_rgb(color: str, fallback: Tuple[int, int, int]) -> Tuple[int, int, int]:
    """Convert a `#RRGGBB` string into an `(r, g, b)` tuple."""
    cleaned = color.strip().lstrip("#")
    if len(cleaned) == 6:
        try:
            return (
                int(cleaned[0:2], 16),
                int(cleaned[2:4], 16),
                int(cleaned[4:6], 16),
            )
        except ValueError:
            return fallback
    return fallback


def _cubic_bezier(p0: Point, p1: Point, p2: Point, p3: Point, steps: int = 32) -> List[Point]:
    """Sample points along a cubic Bezier curve (excluding p0, including p3)."""
    pts: List[Point] = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = (
            (mt ** 3) * p0[0]
            + 3.0 * (mt ** 2) * t * p1[0]
            + 3.0 * mt * (t ** 2) * p2[0]
            + (t ** 3) * p3[0]
        )
        y = (
            (mt ** 3) * p0[1]
            + 3.0 * (mt ** 2) * t * p1[1]
            + 3.0 * mt * (t ** 2) * p2[1]
            + (t ** 3) * p3[1]
        )
        pts.append((x, y))
    return pts


def parse_svg_path_to_polygons(d: str, curve_steps: int = 32) -> List[Polygon]:
    """Parse an SVG path `d` attribute (M/L/H/V/C/Z) into closed polygons."""
    tokens = re.findall(
        r"[MmLlHhVvCcZz]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?",
        d,
    )
    polygons: List[Polygon] = []
    current_poly: Polygon = []
    cx, cy = 0.0, 0.0
    sx, sy = 0.0, 0.0
    cmd = ""
    i = 0

    def _is_cmd(tok: str) -> bool:
        return len(tok) == 1 and tok.isalpha()

    while i < len(tokens):
        if _is_cmd(tokens[i]):
            cmd = tokens[i]
            i += 1
            if cmd in ("Z", "z"):
                if len(current_poly) >= 3:
                    polygons.append(current_poly)
                current_poly = []
                cx, cy = sx, sy
                continue

        if cmd in ("M", "m"):
            x = float(tokens[i])
            y = float(tokens[i + 1])
            i += 2
            if cmd == "m":
                x += cx
                y += cy
            if len(current_poly) >= 3:
                polygons.append(current_poly)
            cx, cy = x, y
            sx, sy = x, y
            current_poly = [(cx, cy)]
            cmd = "L" if cmd == "M" else "l"
        elif cmd in ("L", "l"):
            x = float(tokens[i])
            y = float(tokens[i + 1])
            i += 2
            if cmd == "l":
                x += cx
                y += cy
            cx, cy = x, y
            current_poly.append((cx, cy))
        elif cmd in ("H", "h"):
            x = float(tokens[i])
            i += 1
            if cmd == "h":
                x += cx
            cx = x
            current_poly.append((cx, cy))
        elif cmd in ("V", "v"):
            y = float(tokens[i])
            i += 1
            if cmd == "v":
                y += cy
            cy = y
            current_poly.append((cx, cy))
        elif cmd in ("C", "c"):
            x1 = float(tokens[i])
            y1 = float(tokens[i + 1])
            x2 = float(tokens[i + 2])
            y2 = float(tokens[i + 3])
            x3 = float(tokens[i + 4])
            y3 = float(tokens[i + 5])
            i += 6
            if cmd == "c":
                x1 += cx
                y1 += cy
                x2 += cx
                y2 += cy
                x3 += cx
                y3 += cy
            pts = _cubic_bezier((cx, cy), (x1, y1), (x2, y2), (x3, y3), steps=curve_steps)
            current_poly.extend(pts)
            cx, cy = x3, y3
        else:
            # Skip any unexpected token safely
            i += 1

    if len(current_poly) >= 3:
        polygons.append(current_poly)
    return polygons


def load_brand_mark(svg_path: Path) -> Tuple[float, float, Tuple[int, int, int], List[Polygon]]:
    """Read viewBox, foreground mark color, and path polygons from favicon.svg."""
    if not svg_path.exists():
        raise FileNotFoundError(f"Brand favicon SVG not found: {svg_path}")

    tree = ET.parse(svg_path)
    root = tree.getroot()

    viewbox = root.attrib.get("viewBox", "0 0 50 50").split()
    vb_w = float(viewbox[2]) if len(viewbox) == 4 else 50.0
    vb_h = float(viewbox[3]) if len(viewbox) == 4 else 50.0

    polygons: List[Polygon] = []
    mark_color = DEFAULT_MARK_WHITE

    # Skip <defs> children (clipPath shapes)
    def _walk(node: ET.Element, in_defs: bool = False) -> None:
        nonlocal mark_color
        tag = node.tag.split("}")[-1]
        if tag == "defs":
            return
        if tag == "path" and not in_defs:
            fill = node.attrib.get("fill", "").strip()
            d = node.attrib.get("d", "").strip()
            # Ignore full-bleed background rect path (`#010A1E` or `M0 0H50V50H0V0Z`)
            if fill.upper() in ("#010A1E", "NONE", "") or d.replace(" ", "") == "M00H50V50H0V0Z":
                return
            mark_color = hex_to_rgb(fill, DEFAULT_MARK_WHITE)
            polygons.extend(parse_svg_path_to_polygons(d))
        for child in node:
            _walk(child, in_defs or tag == "defs")

    _walk(root)
    if not polygons:
        raise ValueError(f"No foreground brand mark paths parsed from {svg_path}")

    return vb_w, vb_h, mark_color, polygons


def transform_polygons(
    polygons: Sequence[Polygon],
    vb_w: float,
    vb_h: float,
    canvas_size: int,
    scale_ratio: float = 0.80,
    offset_y_ratio: float = -0.025,
) -> List[Polygon]:
    """Scale and center viewBox polygons into the maskable safe zone of a square canvas."""
    scale = (canvas_size * scale_ratio) / max(vb_w, vb_h)
    ox = (canvas_size - vb_w * scale) * 0.5
    oy = (canvas_size - vb_h * scale) * 0.5 + canvas_size * offset_y_ratio
    return [[(ox + x * scale, oy + y * scale) for (x, y) in poly] for poly in polygons]


def render_with_pil(
    size: int,
    vb_w: float,
    vb_h: float,
    mark_color: Tuple[int, int, int],
    polygons: Sequence[Polygon],
    output_path: Path,
) -> None:
    """Render icon using Pillow with 4x supersampling for crisp anti-aliasing."""
    ss = 4
    hi = size * ss
    img = Image.new("RGBA", (hi, hi), (*BG_NAVY, 255))
    draw = ImageDraw.Draw(img, "RGBA")

    # Subtle vertical depth gradient (#0C1C47 top -> #051235 bottom)
    for y in range(hi):
        t = y / max(hi - 1, 1)
        r = int(round(BG_NAVY_LIGHT[0] * (1.0 - t) + BG_NAVY[0] * t))
        g = int(round(BG_NAVY_LIGHT[1] * (1.0 - t) + BG_NAVY[1] * t))
        b = int(round(BG_NAVY_LIGHT[2] * (1.0 - t) + BG_NAVY[2] * t))
        draw.line([(0, y), (hi, y)], fill=(r, g, b, 255))

    # Crisp Permaneo monogram parsed from favicon.svg (centered inside 80% maskable safe zone)
    scaled = transform_polygons(polygons, vb_w, vb_h, hi, scale_ratio=0.78, offset_y_ratio=-0.035)
    for poly in scaled:
        draw.polygon(poly, fill=(*mark_color, 255))

    # Refined #6467C1 architectural accent pill beneath monogram (strictly inside safe zone)
    bar_w = hi * 0.28
    bar_h = max(4.0, hi * 0.032)
    bar_x0 = (hi - bar_w) * 0.5
    bar_y0 = hi * 0.785
    draw.rounded_rectangle(
        [bar_x0, bar_y0, bar_x0 + bar_w, bar_y0 + bar_h],
        radius=bar_h * 0.5,
        fill=(*ACCENT_INDIGO, 255),
    )

    final_img = img.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
    final_img.save(output_path, format="PNG", optimize=True)


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _point_in_polygon(x: float, y: float, poly: Polygon) -> bool:
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) + 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def render_pure_python_png(
    size: int,
    vb_w: float,
    vb_h: float,
    mark_color: Tuple[int, int, int],
    polygons: Sequence[Polygon],
    output_path: Path,
) -> None:
    """Fallback pure-Python PNG renderer using only `struct` + `zlib`."""
    scaled = transform_polygons(polygons, vb_w, vb_h, size, scale_ratio=0.80, offset_y_ratio=-0.025)
    bar_w = size * 0.24
    bar_h = max(2.0, size * 0.028)
    bar_x0 = (size - bar_w) * 0.5
    bar_x1 = bar_x0 + bar_w
    bar_y0 = size * 0.775
    bar_y1 = bar_y0 + bar_h

    raw_rows = bytearray()
    for y in range(size):
        raw_rows.append(0)  # Filter type 0 (None)
        t = y / max(size - 1, 1)
        bg_r = int(round(BG_NAVY_LIGHT[0] * (1.0 - t) + BG_NAVY[0] * t))
        bg_g = int(round(BG_NAVY_LIGHT[1] * (1.0 - t) + BG_NAVY[1] * t))
        bg_b = int(round(BG_NAVY_LIGHT[2] * (1.0 - t) + BG_NAVY[2] * t))
        py = y + 0.5
        for x in range(size):
            px = x + 0.5
            r, g, b = bg_r, bg_g, bg_b
            if bar_x0 <= px <= bar_x1 and bar_y0 <= py <= bar_y1:
                r, g, b = ACCENT_INDIGO
            else:
                for poly in scaled:
                    if _point_in_polygon(px, py, poly):
                        r, g, b = mark_color
                        break
            raw_rows.extend((r, g, b))

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=9)
    png_bytes = (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )
    output_path.write_bytes(png_bytes)


def validate_png(path: Path, expected_size: int) -> Tuple[int, int, int]:
    """Validate PNG magic signature and IHDR dimensions."""
    data = path.read_bytes()
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"Invalid PNG signature in {path}")
    if data[12:16] != b"IHDR":
        raise ValueError(f"Missing IHDR chunk in {path}")
    width, height = struct.unpack(">II", data[16:24])
    if width != expected_size or height != expected_size:
        raise ValueError(
            f"Unexpected dimensions for {path}: got {width}x{height}, expected {expected_size}x{expected_size}"
        )
    return width, height, len(data)


def main(targets: Iterable[Tuple[str, int]] = TARGETS) -> int:
    BRAND_DIR.mkdir(parents=True, exist_ok=True)
    vb_w, vb_h, mark_color, polygons = load_brand_mark(FAVICON_SVG)
    renderer_name = "Pillow (4x supersampled LANCZOS)" if HAS_PIL else "Pure-Python (struct+zlib)"

    print(
        f"[generate_pwa_icons] Source={FAVICON_SVG.relative_to(ROOT_DIR)} "
        f"viewBox={int(vb_w)}x{int(vb_h)} paths={len(polygons)} renderer={renderer_name}"
    )

    for filename, size in targets:
        out_path = BRAND_DIR / filename
        if HAS_PIL:
            render_with_pil(size, vb_w, vb_h, mark_color, polygons, out_path)
        else:
            render_pure_python_png(size, vb_w, vb_h, mark_color, polygons, out_path)

        w, h, nbytes = validate_png(out_path, size)
        print(
            f"  OK  {out_path.relative_to(ROOT_DIR)} -> {w}x{h} px ({nbytes:,} bytes, PNG signature verified)"
        )

    return 0


if __name__ == "__main__":
    sys.exit(main())
