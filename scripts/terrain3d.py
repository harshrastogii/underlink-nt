"""Terrain, imagery and an illustrative radio chain for the web app's 3D view (web/data/terrain3d/).

Area: part of the West MacDonnell Ranges, NT (132.95-133.40 E, 23.58-23.80 S). No place in the NT
Government's community register lies inside it. Elevation: AWS Terrain Tiles (terrarium, z12;
SRTM terrain data courtesy of the U.S. Geological Survey). Imagery: Sentinel-2 cloudless 2016 by
EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016), CC BY 4.0.

The towers, links and settlements are illustrative, not real sites. Relay hilltops are chosen here
so that every hop has real line of sight over this terrain: 60% of the first Fresnel zone clear at
7 GHz, with the usual 4/3 earth radius.

    python scripts/terrain3d.py        # downloads tiles once into data_probe/terrain3d/ (not shipped)
"""
from __future__ import annotations

import io
import json
import math
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "data_probe" / "terrain3d"
OUT = ROOT / "web" / "data" / "terrain3d"
W, S, E, N = 132.95, -23.80, 133.40, -23.58
DEM_Z, IMG_Z = 12, 13
GRID = 768                    # height samples along x, about 60 m apart (y follows the aspect ratio)
FREQ_GHZ, K = 7.0, 4 / 3


def tile_xy(lon, lat, z):
    n = 2 ** z
    return (lon + 180) / 360 * n, (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n


def fetch(url: str, path: Path) -> bytes:
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(urllib.request.urlopen(url, timeout=60).read())
    return path.read_bytes()


def mosaic(z, kind):
    x0, y0 = tile_xy(W, N, z); x1, y1 = tile_xy(E, S, z)
    tx = range(int(x0), int(x1) + 1); ty = range(int(y0), int(y1) + 1)
    big = Image.new("RGB", (256 * len(tx), 256 * len(ty)))
    for i, x in enumerate(tx):
        for j, y in enumerate(ty):
            if kind == "dem":
                b = fetch(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", CACHE / "dem" / f"{z}_{x}_{y}.png")
            else:
                b = fetch(f"https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg", CACHE / "img" / f"{z}_{x}_{y}.jpg")
            big.paste(Image.open(io.BytesIO(b)).convert("RGB"), (256 * i, 256 * j))
    # crop to the exact box (pixel coordinates in this mosaic)
    box = ((x0 - tx[0]) * 256, (y0 - ty[0]) * 256, (x1 - tx[0]) * 256, (y1 - ty[0]) * 256)
    return big.crop(tuple(round(v) for v in box))


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    dem_rgb = np.asarray(mosaic(DEM_Z, "dem"), dtype=np.float64)
    elev = dem_rgb[..., 0] * 256 + dem_rgb[..., 1] + dem_rgb[..., 2] / 256 - 32768      # terrarium decoding
    lat_mid = (S + N) / 2
    width_m = (E - W) * 111320 * math.cos(math.radians(lat_mid)); depth_m = (N - S) * 110574
    gx = GRID; gy = round(GRID * depth_m / width_m)
    h = np.asarray(Image.fromarray(elev.astype(np.float32)).resize((gx, gy), Image.BILINEAR), dtype=np.float64)
    lo, hi = float(h.min()), float(h.max())
    q = np.round((h - lo) / (hi - lo) * 65535).astype("<u2")      # 16-bit, little-endian, row 0 = north
    (OUT / "height.bin").write_bytes(q.tobytes())
    (OUT / "height.png").unlink(missing_ok=True)

    img = mosaic(IMG_Z, "img")
    img = img.resize((3072, round(3072 * depth_m / width_m)), Image.LANCZOS)
    img.save(OUT / "imagery.jpg", quality=86, optimize=True, progressive=True)

    # ---- illustrative chain: fibre side (east) -> 3 relays on hilltops -> community (west) ----
    cx, cy = width_m / (gx - 1), depth_m / (gy - 1)            # metres per height sample
    def at(px, py):
        return float(h[int(round(py)), int(round(px))])
    def clear(a, b, ha, hb, f=FREQ_GHZ):
        """Smallest clearance over the path as a share of the first Fresnel radius (1.0 = fully clear)."""
        (ax, ay), (bx, by) = a, b
        d = math.hypot((bx - ax) * cx, (by - ay) * cy); n = max(8, int(d / 60)); worst = float("inf")
        za, zb = at(ax, ay) + ha, at(bx, by) + hb
        for i in range(1, n):
            t = i / n; d1, d2 = d * t, d * (1 - t)
            ground = at(ax + (bx - ax) * t, ay + (by - ay) * t) + d1 * d2 / (2 * K * 6371000)
            beam = za + (zb - za) * t
            r = 17.32 * math.sqrt((d1 / 1000) * (d2 / 1000) / (f * d / 1000))
            worst = min(worst, (beam - ground) / r)
        return worst, d
    # candidate hilltops: local maxima in a 7-sample window
    win = 3; peaks = []
    for py in range(win, gy - win, 2):
        for px in range(win, gx - win, 2):
            v = h[py, px]
            if v >= h[py - win:py + win + 1, px - win:px + win + 1].max() - 0.01:
                peaks.append((px, py, float(v)))
    peaks.sort(key=lambda p: -p[2])
    peaks = peaks[:2000]
    # chain search: fibre site and community on low ground at the east and west ends, one hilltop per band,
    # every hop at least 60% Fresnel-clear; among those, the most even hop lengths (the way a route is planned)
    low = float(np.percentile(h, 50))
    fibres = [(x, y) for x in (gx - 8, gx - 16) for y in range(int(0.12 * gy), int(0.9 * gy), 3) if h[y, x] <= low]
    comms = [(x, y) for x in (14, 22, 30) for y in range(int(0.12 * gy), int(0.9 * gy), 3) if h[y, x] <= low]
    bands = [(0.66, 0.84), (0.42, 0.62), (0.18, 0.38)]
    pools = [[(px, py) for px, py, v in peaks if lo_f * gx <= px <= hi_f * gx and 0.1 * gy < py < 0.9 * gy][:120] for lo_f, hi_f in bands]
    memo = {}
    def ok(a, b, ha, hb):
        k = (a, b, ha, hb)
        if k not in memo: memo[k] = clear(a, b, ha, hb)
        return memo[k]
    best = None
    for f in fibres:
        for r1 in pools[0]:
            c1, d1 = ok(f, r1, 45, 40)
            if c1 < 0.6: continue
            for r2 in pools[1]:
                c2, d2 = ok(r1, r2, 40, 40)
                if c2 < 0.6: continue
                for r3 in pools[2]:
                    c3, d3 = ok(r2, r3, 40, 40)
                    if c3 < 0.6: continue
                    for c in comms:
                        c4, d4 = ok(r3, c, 40, 45)
                        if c4 < 0.6: continue
                        ds = np.array([d1, d2, d3, d4]); score = float(ds.std() / ds.mean())
                        if best is None or score < best[0]: best = (score, [f, r1, r2, r3, c])
    print("fibres", len(fibres), "comms", len(comms), "pools", [len(x) for x in pools], "low", round(low))
    if not best: raise SystemExit("no clear chain")
    chain = best[1]
    print(f"chain found, hop-length spread {best[0]:.2f}, {len(memo)} paths checked")
    fibre, community = chain[0], chain[-1]
    H = {chain[0]: 45, chain[1]: 40, chain[2]: 40, chain[3]: 40, chain[4]: 45}
    # second path: a hilltop off the chain that sees relay 1 and relay 3 directly (bypasses relay 2)
    r1, r2, r3 = chain[1], chain[2], chain[3]
    alt = None
    for px, py, v in peaks:
        if math.hypot((px - r2[0]) * cx, (py - r2[1]) * cy) > 5000 and 0.35 * gx < px < 0.72 * gx:
            if clear(r1, (px, py), 40, 45)[0] >= 0.6 and clear((px, py), r3, 45, 40)[0] >= 0.6:
                alt = (px, py); H[alt] = 45; break
    if not alt: raise SystemExit("no second-path hilltop")

    def site(p, kind, label):
        return {"kind": kind, "label": label, "gx": p[0], "gy": p[1], "x": round(p[0] * cx - width_m / 2, 1),
                "z": round(p[1] * cy - depth_m / 2, 1), "ground": round(at(*p), 1), "tower_m": H[p]}
    sites = [site(chain[0], "fibre", "Fibre-connected site"), site(r1, "relay", "Relay 1"), site(r2, "relay", "Relay 2"),
             site(r3, "relay", "Relay 3"), site(chain[4], "community", "Community mobile site")]
    alt_site = site(alt, "relay", "Second path")
    links = []
    for a, b, ha, hb, ia, ib in [(chain[i], chain[i + 1], H[chain[i]], H[chain[i + 1]], i, i + 1) for i in range(4)] + \
                                [(r1, alt, 40, 45, 1, "alt"), (alt, r3, 45, 40, "alt", 3)]:
        c, d = clear(a, b, ha, hb)
        links.append({"from": ia, "to": ib, "km": round(d / 1000, 1), "clearance": round(min(c, 99), 2)})
    meta = {"bbox": [W, S, E, N], "width_m": round(width_m, 1), "depth_m": round(depth_m, 1), "grid": [gx, gy],
            "elev_min": round(lo, 1), "elev_max": round(hi, 1), "freq_ghz": FREQ_GHZ, "k": round(K, 3),
            "sites": sites, "alt": alt_site, "links": links,
            "credits": ["Elevation: AWS Terrain Tiles; SRTM terrain data courtesy of the U.S. Geological Survey",
                        "Imagery: Sentinel-2 cloudless 2016 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016), CC BY 4.0"]}
    (OUT / "meta.json").write_text(json.dumps(meta, indent=1))
    print(f"terrain {gx}x{gy}, {lo:.0f}-{hi:.0f} m, area {width_m / 1000:.1f} x {depth_m / 1000:.1f} km")
    for l in links: print("link", l)


if __name__ == "__main__":
    main()
