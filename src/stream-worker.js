// Slope Walk streaming terrain chunk worker (src/stream-worker.js)
// Decodes GeoTIFF windows, mosaics a padded (N+3)x(N+3) height grid (1-cell border overlap for seamless heights & normals),
// computes central-difference gradients, curvature (when active), hillshade/colour RGBA texture, and Three.js mesh buffers.
let geoReady = false, geoErr = null;
try {
  importScripts('https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js');
  geoReady = typeof GeoTIFF !== 'undefined';
} catch (err) { geoErr = String(err.message || err); }

const SLOPE_RGB = [[102, 168, 92], [176, 198, 86], [234, 198, 72], [232, 134, 62], [204, 64, 58]];
const ELEV_RAMP = [[0, [56, 114, 152]], [0.25, [92, 154, 118]], [0.5, [196, 188, 122]], [0.75, [174, 128, 92]], [1, [238, 236, 234]]];
const ELEV_LUT = Array.from({ length: 256 }, (_, k) => {
  const t = k / 255; let a = ELEV_RAMP[0], b = ELEV_RAMP[ELEV_RAMP.length - 1];
  for (let j = 0; j < ELEV_RAMP.length - 1; j++) if (t >= ELEV_RAMP[j][0] && t <= ELEV_RAMP[j + 1][0]) { a = ELEV_RAMP[j]; b = ELEV_RAMP[j + 1]; break; }
  const f = (t - a[0]) / (b[0] - a[0] || 1); return a[1].map((v, q) => v + (b[1][q] - v) * f);
});

// Worker-side LRU cache of whole decoded tiles so adjacent chunks hitting the same 1 km tile do zero re-decode
const wCache = new Map();
let wBudget = 256 * 2 ** 20, wBytes = 0;
function cacheTrim() { for (const [k, e] of wCache) { if (wBytes <= wBudget) break; wCache.delete(k); wBytes -= e.bytes; } }
function cacheGet(k) { const e = wCache.get(k); if (!e) return null; wCache.delete(k); wCache.set(k, e); return e; }
function cachePut(k, e) {
  if (wBudget <= 0 || e.bytes > wBudget / 3) return;
  const o = wCache.get(k); if (o) { wCache.delete(k); wBytes -= o.bytes; }
  wCache.set(k, e); wBytes += e.bytes; cacheTrim();
}

async function readWorkerTile(spec, win, wantCell) {
  if (spec.cached && spec.data) {
    cachePut(spec.cacheKey, { data: spec.data, w: spec.w, h: spec.h, x0: spec.x0, x1: spec.x1, y0: spec.y0, y1: spec.y1, rx: spec.rx, ry: spec.ry, nd: spec.nd, bytes: spec.data.byteLength });
    return spec;
  }
  const hit = cacheGet(spec.cacheKey);
  if (hit) return { ...hit, fromCache: true };
  if (!geoReady) throw new Error('GeoTIFF worker unavailable: ' + (geoErr || 'offline'));
  const tiff = await GeoTIFF.fromBlob(spec.file);
  const base = await tiff.getImage();
  const [ox, oy] = base.getOrigin();
  const [rx0] = base.getResolution();
  const baseRes = Math.abs(rx0);
  const nd = base.getGDALNoData();
  let img = base, res = baseRes, lvl = 0;
  const n = await tiff.getImageCount();
  for (let i = 1; i < n; i++) {
    const ov = await tiff.getImage(i);
    const r = baseRes * base.getWidth() / ov.getWidth();
    if (r <= wantCell * 1.01 && r > res) { img = ov; res = r; lvl = i; }
  }
  const W = img.getWidth(), H = img.getHeight();
  const c0 = Math.max(0, Math.floor((win[0] - ox) / res)), c1 = Math.min(W, Math.ceil((win[2] - ox) / res));
  const r0 = Math.max(0, Math.floor((oy - win[3]) / res)), r1 = Math.min(H, Math.ceil((oy - win[1]) / res));
  if (c1 <= c0 || r1 <= r0) return null;
  const bpp = img.getBytesPerPixel ? img.getBytesPerPixel() : 4;
  const fullKey = spec.baseKey + '|' + lvl;
  const hit2 = cacheGet(fullKey);
  if (hit2) return { ...hit2, fromCache: true };
  if (wBudget > 0 && W * H * bpp <= wBudget / 3) {
    const [data] = await img.readRasters({ interleave: false });
    const rec = { data, w: W, h: H, x0: ox, x1: ox + W * res, y1: oy, y0: oy - H * res, rx: res, ry: res, nd, bytes: data.byteLength, fullKey };
    cachePut(fullKey, rec);
    return { ...rec, fromCache: false };
  }
  const [data] = await img.readRasters({ window: [c0, r0, c1, r1], interleave: false });
  return { data, w: c1 - c0, h: r1 - r0, x0: ox + c0 * res, x1: ox + c1 * res, y1: oy - r0 * res, y0: oy - r1 * res, rx: res, ry: res, nd, fromCache: false };
}

function smoothGrid(H, nx, ny, rad) {
  if (rad < 1) return H;
  const tmp = new Float32Array(nx * ny), out = new Float32Array(nx * ny);
  let src = H;
  for (let pass = 0; pass < 2; pass++) {
    for (let r = 0; r < ny; r++) {
      let sum = 0, cnt = 0; const o = r * nx;
      for (let c = -rad; c < nx; c++) {
        const add = c + rad; if (add < nx) { const v = src[o + add]; if (v === v) { sum += v; cnt++; } }
        const rem = c - rad - 1; if (rem >= 0) { const v = src[o + rem]; if (v === v) { sum -= v; cnt--; } }
        if (c >= 0) tmp[o + c] = cnt ? sum / cnt : NaN;
      }
    }
    for (let c = 0; c < nx; c++) {
      let sum = 0, cnt = 0;
      for (let r = -rad; r < ny; r++) {
        const add = r + rad; if (add < ny) { const v = tmp[add * nx + c]; if (v === v) { sum += v; cnt++; } }
        const rem = r - rad - 1; if (rem >= 0) { const v = tmp[rem * nx + c]; if (v === v) { sum -= v; cnt--; } }
        if (r >= 0) out[r * nx + c] = cnt ? sum / cnt : NaN;
      }
    }
    src = out;
  }
  for (let i = 0; i < out.length; i++) if (H[i] !== H[i]) out[i] = NaN;
  return out;
}

self.onmessage = async e => {
  const m = e.data;
  if (m.op === 'clear') { wCache.clear(); wBytes = 0; return; }
  if (m.op === 'budget') { wBudget = Math.max(0, (m.mb || 0) * 2 ** 20); cacheTrim(); return; }
  if (m.op !== 'chunk') return;
  const { id, key, ix, iy, x0, y0, size, cell, step, z0, zmin, zmax, kind, sun, curvScale, tiles } = m;
  try {
    const N = Math.round(size / cell), nx = N + 3, ny = N + 3;
    const y1 = y0 + size;
    const padWin = [x0 - cell * 1.5, y0 - cell * 1.5, x0 + size + cell * 1.5, y1 + cell * 1.5];
    const parts = [];
    for (const ts of tiles) {
      try { const p = await readWorkerTile(ts, padWin, cell); if (p) parts.push(p); } catch (err) { /* skip bad tile */ }
    }
    if (!parts.length) { self.postMessage({ id, key, empty: true }); return; }

    // Mosaic into padded (N+3)x(N+3) grid using exact-centre bilinear resampling (eliminates nearest-neighbour banding on slopes)
    const H = new Float32Array(nx * ny).fill(NaN);
    for (const t of parts) {
      const ndv = t.nd == null ? null : Number(t.nd), data = t.data, tw = t.w, th = t.h;
      const rx = t.rx, ry = t.ry, tx0 = t.x0, ty1 = t.y1;
      const bil = (Ep, Np) => {
        const fc = (Ep - tx0) / rx - 0.5, fr = (ty1 - Np) / ry - 0.5;
        if (fc < -0.5 || fr < -0.5 || fc > tw - 0.5 || fr > th - 0.5) return NaN;
        const c0 = Math.max(0, Math.min(tw - 2, Math.floor(fc)));
        const r0 = Math.max(0, Math.min(th - 2, Math.floor(fr)));
        const u = fc - c0, w = fr - r0;
        if (u >= 0 && u <= 1 && w >= 0 && w <= 1) {
          const i0 = r0 * tw + c0;
          const a = data[i0], b = data[i0 + 1], c = data[i0 + tw], d = data[i0 + tw + 1];
          if (a !== ndv && b !== ndv && c !== ndv && d !== ndv && a > -1000 && b > -1000 && c > -1000 && d > -1000) {
            return (a * (1 - u) + b * u) * (1 - w) + (c * (1 - u) + d * u) * w;
          }
        }
        const tc = Math.max(0, Math.min(tw - 1, Math.round(fc))), tr = Math.max(0, Math.min(th - 1, Math.round(fr)));
        const v = data[tr * tw + tc];
        return v === ndv || !(v > -1000) ? NaN : v;
      };
      const c0 = Math.max(0, Math.floor((t.x0 - x0) / cell) + 1), c1 = Math.min(nx, Math.ceil((t.x1 - x0) / cell) + 2);
      const r0 = Math.max(0, Math.floor((y1 - t.y1) / cell) + 1), r1 = Math.min(ny, Math.ceil((y1 - t.y0) / cell) + 2);
      for (let r = r0; r < r1; r++) {
        const Np = y1 - (r - 1) * cell;
        for (let c = c0; c < c1; c++) {
          const v = bil(x0 + (c - 1) * cell, Np);
          if (v === v) H[r * nx + c] = v;
        }
      }
    }

    let valid = 0, czmin = Infinity, czmax = -Infinity;
    for (let r = 1; r <= N + 1; r++) {
      for (let c = 1; c <= N + 1; c++) {
        const v = H[r * nx + c];
        if (v === v) { valid++; if (v < czmin) czmin = v; if (v > czmax) czmax = v; }
      }
    }
    if (!valid) { self.postMessage({ id, key, empty: true }); return; }

    // Central-difference gradients across entire padded grid (exact across chunk edges thanks to the 1-cell halo)
    const GX = new Float32Array(nx * ny), GY = new Float32Array(nx * ny);
    const inv2 = 1 / (2 * cell);
    for (let r = 0; r < ny; r++) {
      const ru = r > 0 ? r - 1 : r, rd = r < ny - 1 ? r + 1 : r;
      for (let c = 0; c < nx; c++) {
        const i = r * nx + c, z = H[i];
        if (z !== z) { GX[i] = NaN; GY[i] = NaN; continue; }
        let zl = H[r * nx + (c > 0 ? c - 1 : c)], zr = H[r * nx + (c < nx - 1 ? c + 1 : c)];
        let zu = H[ru * nx + c], zd = H[rd * nx + c];
        if (zl !== zl) zl = z; if (zr !== zr) zr = z; if (zu !== zu) zu = z; if (zd !== zd) zd = z;
        GX[i] = (zr - zl) * inv2; GY[i] = (zu - zd) * inv2;
      }
    }

    // Build chunk mesh buffers (local coords centred at chunk centre so Float32 precision stays sub-mm anywhere)
    const lod = m.lod || 0;
    const vx = Math.floor(N / step) + 1, vy = Math.floor(N / step) + 1;
    const cx = x0 + size * 0.5, cy = y0 + size * 0.5;
    const baseV = vx * vy, perim = lod > 0 ? (2 * vx + 2 * vy) : 0;
    const pos = new Float32Array((baseV + perim) * 3), norm = new Float32Array((baseV + perim) * 3), uv = new Float32Array((baseV + perim) * 2), ok = new Uint8Array(baseV);
    const texW = N + 1, texH = N + 1;
    for (let j = 0; j < vy; j++) {
      const v = Math.min(N, j * step), r = v + 1;
      for (let i = 0; i < vx; i++) {
        const u = Math.min(N, i * step), c = u + 1, k = j * vx + i, gi = r * nx + c;
        const z = H[gi];
        pos[k * 3] = (x0 + u * cell) - cx;
        pos[k * 3 + 1] = z === z ? z - z0 : 0;
        pos[k * 3 + 2] = -((y1 - v * cell) - cy);
        const gx = GX[gi], gy = GY[gi];
        if (gx === gx && gy === gy) {
          const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
          norm[k * 3] = -gx * inv; norm[k * 3 + 1] = inv; norm[k * 3 + 2] = gy * inv;
        } else { norm[k * 3] = 0; norm[k * 3 + 1] = 1; norm[k * 3 + 2] = 0; }
        uv[k * 2] = (u + 0.5) / texW; uv[k * 2 + 1] = (v + 0.5) / texH;
        ok[k] = z === z ? 1 : 0;
      }
    }
    const maxTris = (vx - 1) * (vy - 1) + (lod > 0 ? 2 * (vx - 1) + 2 * (vy - 1) : 0);
    const idx = new Uint32Array(maxTris * 6); let ni = 0;
    for (let j = 0; j < vy - 1; j++) for (let i = 0; i < vx - 1; i++) {
      const a = j * vx + i, b = a + 1, c = a + vx, d = c + 1;
      if (ok[a] && ok[b] && ok[c] && ok[d]) { idx[ni++] = a; idx[ni++] = c; idx[ni++] = b; idx[ni++] = b; idx[ni++] = c; idx[ni++] = d; }
    }
    // Outer-ring coarse LOD chunks add a subtle downward perimeter skirt so T-junctions against inner full-detail chunks never crack
    if (lod > 0) {
      const drop = Math.max(1.5, cell * step * 0.8);
      let sv = baseV;
      const addEdge = indices => {
        const start = sv;
        for (let t = 0; t < indices.length; t++) {
          const src = indices[t], dst = sv++;
          pos[dst * 3] = pos[src * 3]; pos[dst * 3 + 1] = pos[src * 3 + 1] - drop; pos[dst * 3 + 2] = pos[src * 3 + 2];
          norm[dst * 3] = norm[src * 3]; norm[dst * 3 + 1] = norm[src * 3 + 1]; norm[dst * 3 + 2] = norm[src * 3 + 2];
          uv[dst * 2] = uv[src * 2]; uv[dst * 2 + 1] = uv[src * 2 + 1];
        }
        for (let t = 0; t < indices.length - 1; t++) {
          const a = indices[t], b = indices[t + 1], sa = start + t, sb = start + t + 1;
          if (ok[a] && ok[b]) { idx[ni++] = a; idx[ni++] = sa; idx[ni++] = b; idx[ni++] = b; idx[ni++] = sa; idx[ni++] = sb; }
        }
      };
      const top = [], bot = [], lft = [], rgt = [];
      for (let i = 0; i < vx; i++) { top.push(i); bot.push((vy - 1) * vx + i); }
      for (let j = 0; j < vy; j++) { lft.push(j * vx); rgt.push(j * vx + (vx - 1)); }
      addEdge(top); addEdge(bot); addEdge(lft); addEdge(rgt);
    }
    const idxOut = idx.slice(0, ni);

    // Optional curvature on padded grid
    let C = null, cLim = 5;
    if (kind === 'curv') {
      const rad = Math.max(0, Math.round((curvScale || 5) / cell / 2.2));
      const S = smoothGrid(H, nx, ny, rad);
      C = new Float32Array(nx * ny).fill(NaN);
      const stepC = Math.max(1, Math.round((curvScale || 5) / cell / 3)), d2 = (stepC * cell) ** 2;
      for (let r = stepC; r < ny - stepC; r++) for (let c = stepC; c < nx - stepC; c++) {
        const i = r * nx + c, z = S[i]; if (z !== z) continue;
        const a = S[i - stepC], b = S[i + stepC], u = S[i - stepC * nx], d = S[i + stepC * nx];
        if (a !== a || b !== b || u !== u || d !== d) continue;
        C[i] = -100 * (a + b + u + d - 4 * z) / d2;
      }
      cLim = m.curvLim || 5;
    }

    // Hillshade & RGBA texture for interior (N+1)x(N+1)
    const rgba = new Uint8ClampedArray(texW * texH * 4);
    const alt = (sun.alt || 45) * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
    const dirs = sun.multi ? [225, 270, 315, 360] : [sun.az || 315];
    const Ls = dirs.map(a => { const rad = a * Math.PI / 180; return [Math.sin(rad) * ca, Math.cos(rad) * ca, sa]; });
    const t10 = Math.tan(10 * Math.PI / 180) ** 2, t20 = Math.tan(20 * Math.PI / 180) ** 2, t30 = Math.tan(30 * Math.PI / 180) ** 2, t45 = 1;
    const span = Math.max(1e-6, (zmax - zmin) || (czmax - czmin) || 1);
    const kEff = kind === 'img' ? 'hill' : kind;

    for (let v = 0; v < texH; v++) {
      const r = v + 1;
      for (let u = 0; u < texW; u++) {
        const c = u + 1, gi = r * nx + c, o = (v * texW + u) * 4;
        const z = H[gi];
        if (z !== z) { rgba[o + 3] = 0; continue; }
        const gx = GX[gi], gy = GY[gi], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
        const snx = -gx * inv, sny = -gy * inv, snz = inv;
        let hs = 0;
        for (let l = 0; l < Ls.length; l++) { const dot = snx * Ls[l][0] + sny * Ls[l][1] + snz * Ls[l][2]; hs += dot > 0 ? dot : 0; }
        hs /= Ls.length;
        if (sun.multi) hs = (hs - 0.35) * 1.6 + 0.35;
        hs = hs <= 0 ? 0 : hs >= 1 ? 1 : hs;
        let rr, gg, bb;
        if (kEff === 'hill') { const vv = 75 + 180 * hs; rr = vv; gg = vv * 0.99; bb = vv * 0.96; }
        else if (kEff === 'elev') {
          const lut = ELEV_LUT[Math.max(0, Math.min(255, ((z - zmin) / span * 255) | 0))], k = 0.6 + 0.55 * hs;
          rr = lut[0] * k; gg = lut[1] * k; bb = lut[2] * k;
        } else if (kEff === 'curv' && C) {
          const cv = C[gi], t = cv === cv ? Math.max(-1, Math.min(1, cv / cLim)) : 0, k = 0.62 + 0.5 * hs;
          const col = t >= 0 ? [236 - 30 * t, 228 - 150 * t, 214 - 170 * t] : [236 + 180 * t, 228 + 90 * t, 214 + 10 * t];
          rr = col[0] * k; gg = col[1] * k; bb = col[2] * k;
        } else {
          const g2 = gx * gx + gy * gy;
          const cls = g2 < t10 ? 0 : g2 < t20 ? 1 : g2 < t30 ? 2 : g2 < t45 ? 3 : 4;
          const col = SLOPE_RGB[cls], k = 0.7 + 0.45 * hs;
          rr = col[0] * k; gg = col[1] * k; bb = col[2] * k;
        }
        rgba[o] = rr > 255 ? 255 : rr; rgba[o + 1] = gg > 255 ? 255 : gg; rgba[o + 2] = bb > 255 ? 255 : bb; rgba[o + 3] = 255;
      }
    }

    const xfer = [H.buffer, GX.buffer, GY.buffer, pos.buffer, norm.buffer, uv.buffer, idxOut.buffer, rgba.buffer];
    if (C) xfer.push(C.buffer);
    self.postMessage({ id, key, ix, iy, x0, y0, size, cell, N, nx, ny, vx, vy, step, lod, cx, cy, valid, czmin, czmax, kind: kEff, H, GX, GY, C, pos, norm, uv, idx: idxOut, rgba }, xfer);
  } catch (err) {
    self.postMessage({ id, key, error: String(err.message || err) });
  }
};
