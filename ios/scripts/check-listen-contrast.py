#!/usr/bin/env python3
"""Check the opaque sRGB foreground/background pairs used in ListenStyle.swift."""
import re
from pathlib import Path

source = (Path(__file__).resolve().parents[1] / "App/ListenStyle.swift").read_text()
colors = {name: (light, dark or light) for name, light, dark in re.findall(
    r"static let (\w+) = Color\(listen: (0x\w+)(?:, dark: (0x\w+))?\)", source)}
colors.update(white=("0xFFFFFF",)*2, primary=("0x000000", "0xFFFFFF"))


def luminance(rgb):
    def linear(x):
        return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4
    channels = bytes.fromhex(rgb[2:])
    return sum(w * linear(x / 255) for w, x in zip((.2126, .7152, .0722), channels))


pairs = [(fg, bg) for fg in ("primary", "listenDetail", "listenAccent")
         for bg in ("listenPage", "listenPanel", "listenChip")]
pairs += [("white", bg) for bg in ("listenViolet", "midnightRadio", "royalRadio")]
pairs += [("ink", "lavender"), ("ink", "mintPlay")]
for mode, label in enumerate(("light", "dark")):
    ratios = []
    for fg, bg in pairs:
        low, high = sorted(luminance(colors[c][mode]) for c in (fg, bg))
        ratio = (high + .05) / (low + .05)
        if ratio < 4.5:
            raise SystemExit(f"{label} {fg} on {bg}: {ratio:.2f}:1")
        ratios.append(ratio)
    print(f"{label}: {len(pairs)} pairs, minimum {min(ratios):.2f}:1")
