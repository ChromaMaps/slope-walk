// ======================================================================
//  HI2D: Progressive Zoom-Detail 2D LiDAR (Hillshade & Slope)
//  Streams sharper tiles automatically by ground metres-per-pixel (m/px):
//    - Tier 0 (mpp > 8 m/px):   112 px overview (~9 m/px, instant IDB)
//    - Tier 1 (2.5–8 m/px):     512 px mid-detail (~2 m/px)
//    - Tier 2 (1.0–2.5 m/px):  1024 px crisp detail (~1 m/px)
//    - Tier 3 (mpp <= 1.0):    2048 px full native (~0.5 m/px)
//  Uses compact Int16 height storage, strict LRU caps, off-thread shading
//  via ovWorker, and { noCache: true } reads so 3D TILECACHE stays intact.
// ======================================================================
export function createLidar2DHi(ctx) {
  const { PHONE, getINDEX, readTileWindow, MAP2D } = ctx;

  const TIERS = {
    1: { maxSide: PHONE ? 320  : 512,  cap: PHONE ? 10 : 24, label: 'Detail' },
    2: { maxSide: PHONE ? 512  : 1024, cap: PHONE ? 4  : 10, label: 'Hi-res' },
    3: { maxSide: PHONE ? 1024 : 2048, cap: PHONE ? 2  : 4,  label: 'Native' },
  };
  const TIER_KEYS = [1, 2, 3];
  const TIER_DESC = [3, 2, 1];

  const caches = { 1: new Map(), 2: new Map(), 3: new Map() };
  const inflight = { 1: new Map(), 2: new Map(), 3: new Map() };
  let idxFor = null;

  function tierForMpp(mpp) {
    if (!(mpp > 0)) return 0;
    if (mpp <= 1.0) return 3;
    if (mpp <= 2.5) return 2;
    if (mpp <= 8.0) return 1;
    return 0;
  }

  function tierForZoom(z, lat = 55) {
    const mpp = 156543.03392 * Math.cos(lat * Math.PI / 180) / (2 ** z);
    return tierForMpp(mpp);
  }

  function freeRec(rec) {
    if (!rec) return;
    if (rec.cv) { rec.cv.width = 0; rec.cv.height = 0; rec.cv = null; }
    if (rec.slopeCv) { rec.slopeCv.width = 0; rec.slopeCv.height = 0; rec.slopeCv = null; }
    rec.q = null; rec.d = null;
  }

  function clear() {
    for (const t of TIER_KEYS) {
      for (const rec of caches[t].values()) freeRec(rec);
      caches[t].clear();
      inflight[t].clear();
    }
    idxFor = null;
  }

  function syncIndex() {
    const idx = getINDEX();
    if (idx !== idxFor) {
      clear();
      idxFor = idx;
    }
  }

  function putCache(tier, tile, rec) {
    const map = caches[tier];
    if (map.has(tile)) {
      const old = map.get(tile);
      if (old !== rec) freeRec(old);
      map.delete(tile);
    }
    map.set(tile, rec);
    const cap = TIERS[tier].cap;
    while (map.size > cap) {
      const oldest = map.keys().next().value;
      freeRec(map.get(oldest));
      map.delete(oldest);
    }
  }

  function packHeights(d, nd) {
    const ok = v => v !== nd && v > -1000 && v === v;
    let zmin = Infinity, zmax = -Infinity;
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      if (ok(v)) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; }
    }
    if (!isFinite(zmin) || zmax - zmin > 600) return { q: null, d, z0: 0 };
    const z0 = (zmin + zmax) * 0.5, q = new Int16Array(d.length);
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      q[i] = ok(v) ? Math.max(-32767, Math.min(32767, Math.round((v - z0) * 50))) : -32768;
    }
    return { q, d: null, z0 };
  }

  function unpackHeights(rec) {
    if (rec.q) {
      const q = rec.q, z0 = rec.z0, out = new Float32Array(q.length);
      for (let i = 0; i < q.length; i++) out[i] = q[i] === -32768 ? NaN : z0 + q[i] * 0.02;
      return { arr: out, owned: true };
    }
    return { arr: rec.d, owned: false };
  }

  // Exact-centre bilinear (+ 2x2 supersampling when downsampling >= 1.8x) to avoid waffle/plaid banding
  function resampleTile(t, maxSide) {
    const nd = t.nd == null ? null : Number(t.nd);
    const ok = v => v !== nd && v > -1000 && v === v;
    const tw = t.w, th = t.h, src = t.data;
    if (tw <= maxSide && th <= maxSide) {
      const d = src instanceof Float32Array ? new Float32Array(src) : Float32Array.from(src);
      return { d, sw: tw, sh: th, cx: t.rx, cy: t.ry, nd };
    }
    const scale = maxSide / Math.max(tw, th);
    const sw = Math.max(8, Math.round(tw * scale)), sh = Math.max(8, Math.round(th * scale));
    const sx = tw / sw, sy = th / sh;
    const out = new Float32Array(sw * sh);
    const val = (c, r) => {
      if (c < 0 || r < 0 || c >= tw || r >= th) return NaN;
      const v = src[r * tw + c];
      return ok(v) ? v : NaN;
    };
    const bil = (fc, fr) => {
      const c0 = Math.max(0, Math.min(tw - 2, Math.floor(fc)));
      const r0 = Math.max(0, Math.min(th - 2, Math.floor(fr)));
      const u = fc - c0, w = fr - r0;
      if (u >= 0 && u <= 1 && w >= 0 && w <= 1) {
        const i0 = r0 * tw + c0;
        const a = src[i0], b = src[i0 + 1], c = src[i0 + tw], d = src[i0 + tw + 1];
        if (ok(a) && ok(b) && ok(c) && ok(d)) {
          return (a * (1 - u) + b * u) * (1 - w) + (c * (1 - u) + d * u) * w;
        }
      }
      return val(Math.max(0, Math.min(tw - 1, Math.round(fc))), Math.max(0, Math.min(th - 1, Math.round(fr))));
    };
    const super2 = Math.max(sx, sy) >= 1.8;
    const qx = sx * 0.25, qy = sy * 0.25;
    for (let r = 0; r < sh; r++) {
      const fr = (r + 0.5) * sy - 0.5;
      for (let c = 0; c < sw; c++) {
        const fc = (c + 0.5) * sx - 0.5;
        let v;
        if (super2) {
          let s = 0, k = 0;
          const v1 = bil(fc - qx, fr - qy); if (v1 === v1) { s += v1; k++; }
          const v2 = bil(fc + qx, fr - qy); if (v2 === v2) { s += v2; k++; }
          const v3 = bil(fc - qx, fr + qy); if (v3 === v3) { s += v3; k++; }
          const v4 = bil(fc + qx, fr + qy); if (v4 === v4) { s += v4; k++; }
          v = k ? s / k : NaN;
        } else {
          v = bil(fc, fr);
        }
        out[r * sw + c] = v;
      }
    }
    return { d: out, sw, sh, cx: (t.x1 - t.x0) / sw, cy: (t.y1 - t.y0) / sh, nd: NaN };
  }

  async function decodeTile(tile, tier) {
    const myIdx = getINDEX();
    const { maxSide } = TIERS[tier];
    const wM = tile.x1 - tile.x0, hM = tile.y1 - tile.y0;
    const wantCell = Math.max(0.25, wM / maxSide, hM / maxSide);
    const t = await readTileWindow(await tile.getFile(), tile.name, null, wantCell, tile.path, { noCache: true });
    if (!t || getINDEX() !== myIdx) return null;
    const isNative = t.rx <= (t.native || t.rx) * 1.05 && t.w <= maxSide && t.h <= maxSide;
    const { d, sw, sh, cx, cy, nd } = resampleTile(t, maxSide);
    const packed = packHeights(d, nd);
    const rec = {
      tier, isNative, sw, sh, cx, cy, nd: packed.q ? NaN : nd,
      q: packed.q, d: packed.d, z0: packed.z0,
      x0: tile.x0, y0: tile.y0, x1: tile.x1, y1: tile.y1,
      cv: null, sunKey: '', slopeCv: null, slopeSunKey: '',
    };
    putCache(tier, tile, rec);
    return rec;
  }

  async function shadeRec(rec, wantSlope) {
    if (!rec || (!rec.q && !rec.d)) return null;
    const sk = MAP2D.sunKey ? MAP2D.sunKey() : '';
    if (wantSlope) {
      if (rec.slopeCv && rec.slopeCv.width === rec.sw && rec.slopeSunKey === sk) return rec.slopeCv;
    } else {
      if (rec.cv && rec.cv.width === rec.sw && rec.sunKey === sk) return rec.cv;
    }
    const { arr, owned } = unpackHeights(rec);
    if (!arr) return null;
    const buf = MAP2D.shadeInWorker
      ? await MAP2D.shadeInWorker({ mode: wantSlope ? 'slope' : 'hill', d: arr, sw: rec.sw, sh: rec.sh, cx: rec.cx, cy: rec.cy, nd: rec.nd }, owned)
      : null;
    if (!rec.q && !rec.d) return null; // evicted while shading
    if (!buf) return null;
    const prev = wantSlope ? rec.slopeCv : rec.cv;
    const cv = prev && prev.width === rec.sw && prev.height === rec.sh ? prev : document.createElement('canvas');
    if (cv.width !== rec.sw || cv.height !== rec.sh) { cv.width = rec.sw; cv.height = rec.sh; }
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf), rec.sw, rec.sh), 0, 0);
    if (wantSlope) { rec.slopeCv = cv; rec.slopeSunKey = sk; }
    else { rec.cv = cv; rec.sunKey = sk; }
    return cv;
  }

  function findSatisfying(tile, tier) {
    // Reuse any cached record at >= tier, OR any lower-tier record that already captured full native resolution
    for (const t of TIER_DESC) {
      const rec = caches[t].get(tile);
      if (rec && (t >= tier || rec.isNative)) return { t, rec };
    }
    return null;
  }

  async function ensureTile(tile, tier, wantSlope) {
    syncIndex();
    if (!tier || !TIERS[tier]) return null;
    const hit = findSatisfying(tile, tier);
    if (hit) {
      caches[hit.t].delete(tile); caches[hit.t].set(tile, hit.rec);
      return await shadeRec(hit.rec, wantSlope);
    }
    if (inflight[tier].has(tile)) {
      const rec = await inflight[tier].get(tile);
      return rec ? await shadeRec(rec, wantSlope) : null;
    }
    const p = decodeTile(tile, tier).finally(() => inflight[tier].delete(tile));
    inflight[tier].set(tile, p);
    const rec = await p;
    return rec ? await shadeRec(rec, wantSlope) : null;
  }

  function needsWork(tile, tier, wantSlope) {
    syncIndex();
    if (!tier || !TIERS[tier]) return false;
    const hit = findSatisfying(tile, tier);
    if (!hit) return true;
    const rec = hit.rec;
    const sk = MAP2D.sunKey ? MAP2D.sunKey() : '';
    if (wantSlope) return !(rec.slopeCv && rec.slopeCv.width > 0 && rec.slopeSunKey === sk);
    return !(rec.cv && rec.cv.width > 0 && rec.sunKey === sk);
  }

  function getCanvas(tile, wantSlope) {
    // Prefer sharpest ready cached canvas (tier 3 -> tier 2 -> tier 1 -> null for overview fallback)
    for (const t of TIER_DESC) {
      const rec = caches[t].get(tile);
      if (!rec) continue;
      const cv = wantSlope ? rec.slopeCv : rec.cv;
      if (cv && cv.width > 0) return cv;
    }
    return null;
  }

  // Elevation & slope sampler from sharpest cached tile (used by hover readout, 2D Profile & Measure)
  function sampleAt(tile, E, N) {
    for (const t of TIER_DESC) {
      const rec = caches[t].get(tile);
      if (!rec || (!rec.q && !rec.d)) continue;
      const { sw, sh, cx, cy, x0, y0, x1, y1, nd, q, d, z0 } = rec;
      const u = ((E - x0) / Math.max(1e-6, x1 - x0)) * sw - 0.5;
      const v = ((y1 - N) / Math.max(1e-6, y1 - y0)) * sh - 0.5;
      const read = (cc, rr) => {
        const c = Math.max(0, Math.min(sw - 1, cc)), r = Math.max(0, Math.min(sh - 1, rr));
        const i = r * sw + c;
        if (q) return q[i] === -32768 ? NaN : z0 + q[i] * 0.02;
        const val = d[i];
        return val !== nd && val > -1000 && val === val ? val : NaN;
      };
      const c0 = Math.max(0, Math.min(sw - 1, Math.floor(u)));
      const r0 = Math.max(0, Math.min(sh - 1, Math.floor(v)));
      const c1 = Math.min(sw - 1, c0 + 1), r1 = Math.min(sh - 1, r0 + 1);
      const fx = Math.max(0, Math.min(1, u - c0)), fy = Math.max(0, Math.min(1, v - r0));
      const z00 = read(c0, r0), z10 = read(c1, r0), z01 = read(c0, r1), z11 = read(c1, r1);
      let z = NaN;
      if (z00 === z00 && z10 === z10 && z01 === z01 && z11 === z11) {
        z = (z00 * (1 - fx) + z10 * fx) * (1 - fy) + (z01 * (1 - fx) + z11 * fx) * fy;
      } else {
        z = read(Math.round(u), Math.round(v));
      }
      if (!(z === z)) continue;
      const cc = Math.max(0, Math.min(sw - 1, Math.round(u))), rr = Math.max(0, Math.min(sh - 1, Math.round(v)));
      const xL = read(cc - 1, rr), xR = read(cc + 1, rr), yU = read(cc, rr - 1), yD = read(cc, rr + 1);
      const ix = (cc > 0 && cc < sw - 1) ? 0.5 / cx : 1 / cx;
      const iy = (rr > 0 && rr < sh - 1) ? 0.5 / cy : 1 / cy;
      const dx = ((xR === xR ? xR : z) - (xL === xL ? xL : z)) * ix;
      const dy = ((yU === yU ? yU : z) - (yD === yD ? yD : z)) * iy;
      const slope = Math.atan(Math.hypot(dx, dy)) * 57.29578;
      const aspect = slope > 0.5 ? (Math.atan2(-dx, -dy) * 180 / Math.PI + 360) % 360 : NaN;
      return { z, slope, aspect, hiRes: false, cell: Math.max(cx, cy), tier: t };
    }
    return null;
  }

  function capForTier(tier) { return TIERS[tier] ? TIERS[tier].cap : 0; }
  function labelForTier(tier) { return TIERS[tier] ? TIERS[tier].label : 'Detail'; }

  addEventListener('pagehide', clear);

  return { tierForMpp, tierForZoom, capForTier, labelForTier, ensureTile, needsWork, getCanvas, sampleAt, clear, syncIndex };
}
