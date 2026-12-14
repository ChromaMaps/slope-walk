// ======================================================================
//  CHG2D: Tile-by-Tile 2D LiDAR Change Detection (Cambio-style streaming)
//  Each Year A tile (~1 km) is processed independently at native-averaged
//  resolution (~1.5 m cells, max 640 px/side) with an 8 m Year B halo,
//  per-tile sub-pixel co-registration, per-tile gentle-ground vertical
//  offset removal (with sliver-tile fallback), and a compact LRU cache.
// ======================================================================
export function createChg2D(ctx) {
  const {
    PHONE, proj4, defineEPSG, getWORK_EPSG, getINDEX, tilesIn, readTileWindow,
    CHG, SUN, CHG_GAIN, CHG_LOSS, CHG_RGB, chgClass,
  } = ctx;

  const MAX_TILES = PHONE ? 16 : 42;
  const MAX_SIDE = PHONE ? 384 : 640;
  const NA_I16 = -32768;
  const D_SCALE = 1000;      // 1 mm quantization (±32.76 m range)
  const G_SCALE = 4096;      // slope quantization (±8.0 gradient = 83°)

  const cache = new Map();   // tile object -> rec
  const inflight = new Map();
  let cmpSig = '';
  let corridorMeds = [];
  let corridorMed = 0;

  function currentCmpSig() {
    const idx = getINDEX();
    return `${idx ? idx.label + '|' + idx.tiles.length : ''}|${CHG.name}|${CHG.files.length}|${CHG.hdr.length}`;
  }

  function renderKey() {
    return `${CHG.align}|${CHG.smooth}|${CHG.thr}|${CHG.slopeAware}|${CHG.minA}|${CHG.hErr}|${CHG.coreg}|${CHG.sign}|${CHG.lim}|${CHG.style}|${CHG.opacity}|${SUN.az}|${SUN.alt}|${SUN.multi}`;
  }

  function freeRec(rec) {
    if (!rec) return;
    if (rec.cv) { rec.cv.width = 0; rec.cv.height = 0; rec.cv = null; }
    rec.d0Q = null; rec.daQ = null; rec.gxQ = null; rec.gyQ = null;
  }

  function clear() {
    for (const rec of cache.values()) freeRec(rec);
    cache.clear();
    inflight.clear();
    corridorMeds = [];
    corridorMed = 0;
    cmpSig = '';
  }

  function syncSig() {
    const sig = currentCmpSig();
    if (sig !== cmpSig) {
      clear();
      cmpSig = sig;
    }
  }

  function putCache(tile, rec) {
    if (cache.has(tile)) {
      const old = cache.get(tile);
      if (old !== rec) freeRec(old);
      cache.delete(tile);
    }
    cache.set(tile, rec);
    while (cache.size > MAX_TILES) {
      const oldestKey = cache.keys().next().value;
      freeRec(cache.get(oldestKey));
      cache.delete(oldestKey);
    }
  }

  function quantizeD(arr) {
    const N = arr.length, out = new Int16Array(N);
    for (let i = 0; i < N; i++) {
      const v = arr[i];
      if (!(v === v)) { out[i] = NA_I16; continue; }
      const q = Math.round(v * D_SCALE);
      out[i] = q <= -32767 ? -32767 : q >= 32767 ? 32767 : q;
    }
    return out;
  }

  function dequantizeD(qArr) {
    const N = qArr.length, out = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const q = qArr[i];
      out[i] = q === NA_I16 ? NaN : q / D_SCALE;
    }
    return out;
  }

  function quantizeG(arr) {
    const N = arr.length, out = new Int16Array(N);
    for (let i = 0; i < N; i++) {
      const v = arr[i];
      if (!(v === v)) { out[i] = NA_I16; continue; }
      const q = Math.round(v * G_SCALE);
      out[i] = q <= -32767 ? -32767 : q >= 32767 ? 32767 : q;
    }
    return out;
  }

  function dequantizeG(qArr) {
    const N = qArr.length, out = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const q = qArr[i];
      out[i] = q === NA_I16 ? NaN : q / G_SCALE;
    }
    return out;
  }

  function accInto(t, win, nx, ny, cell, S, Cn, fwd) {
    const ndv = t.nd == null ? null : Number(t.nd);
    const val = (c, r) => {
      if (c < 0 || r < 0 || c >= t.w || r >= t.h) return NaN;
      const v = t.data[r * t.w + c];
      return v === ndv || !(v > -1000) ? NaN : v;
    };
    const offFrac = v => Math.min(Math.abs(v), 1 - Math.abs(v));
    const useProj = !!fwd || t.rx > cell * 1.01 || (t.rx > cell * 0.6 && (
      Math.abs(t.rx - cell) > cell * 0.01 ||
      offFrac(((t.x0 - win[0]) / cell) % 1) > 0.02 ||
      offFrac(((win[3] - t.y1) / cell) % 1) > 0.02
    ));
    if (!useProj) {
      const c0 = Math.max(0, Math.floor((win[0] - t.x0) / t.rx)), c1 = Math.min(t.w, Math.ceil((win[2] - t.x0) / t.rx));
      const r0 = Math.max(0, Math.floor((t.y1 - win[3]) / t.ry)), r1 = Math.min(t.h, Math.ceil((t.y1 - win[1]) / t.ry));
      for (let r = r0; r < r1; r++) {
        const yy = t.y1 - (r + 0.5) * t.ry, gr = Math.floor((win[3] - yy) / cell);
        if (gr < 0 || gr >= ny) continue;
        for (let c = c0; c < c1; c++) {
          const v = t.data[r * t.w + c];
          if (v === ndv || !(v > -1000)) continue;
          const gc = Math.floor((t.x0 + (c + 0.5) * t.rx - win[0]) / cell);
          if (gc < 0 || gc >= nx) continue;
          const i = gr * nx + gc; S[i] += v; Cn[i]++;
        }
      }
      return;
    }
    const F = fwd || { forward: p => p };
    const ra = fwd ? 0 : Math.max(0, Math.floor((win[3] - t.y1) / cell));
    const rb = fwd ? ny : Math.min(ny, Math.ceil((win[3] - t.y0) / cell));
    const ca = fwd ? 0 : Math.max(0, Math.floor((t.x0 - win[0]) / cell));
    const cb = fwd ? nx : Math.min(nx, Math.ceil((t.x1 - win[0]) / cell));
    for (let r = ra; r < rb; r++) {
      const N0 = win[3] - (r + 0.5) * cell;
      const a = F.forward([win[0] + 0.5 * cell, N0]);
      const b2 = F.forward([win[0] + (nx - 0.5) * cell, N0]);
      for (let c = ca; c < cb; c++) {
        const f = nx > 1 ? c / (nx - 1) : 0;
        const X = a[0] + (b2[0] - a[0]) * f, Y = a[1] + (b2[1] - a[1]) * f;
        if (X < t.x0 || X >= t.x1 || Y <= t.y0 || Y > t.y1) continue;
        const fc = (X - t.x0) / t.rx - 0.5, fr = (t.y1 - Y) / t.ry - 0.5;
        const c0 = Math.min(Math.max(Math.floor(fc), 0), Math.max(0, t.w - 2));
        const r0 = Math.min(Math.max(Math.floor(fr), 0), Math.max(0, t.h - 2));
        const u = Math.max(0, Math.min(1, fc - c0)), w = Math.max(0, Math.min(1, fr - r0));
        const v00 = val(c0, r0), v10 = val(c0 + 1, r0), v01 = val(c0, r0 + 1), v11 = val(c0 + 1, r0 + 1);
        let v = (v00 * (1 - u) + v10 * u) * (1 - w) + (v01 * (1 - u) + v11 * u) * w;
        if (!(v === v)) {
          const nn = val(Math.round(fc), Math.round(fr));
          if (!(nn === nn)) continue;
          v = nn;
        }
        const i = r * nx + c; S[i] += v; Cn[i]++;
      }
    }
  }

  // Sample median vertical offset on gentle DRY terrain only (slope ~0.25°–11.3°):
  // excludes dead-flat hydro-flattened rivers/lakes (g2 <= 2e-5) so water-level changes never hijack a tile's datum offset!
  function gentleMedian(D, GX, GY) {
    const g = [], all = [];
    for (let i = 0; i < D.length; i += 2) {
      const d = D[i];
      if (!(d === d)) continue;
      const gx = GX[i], gy = GY[i];
      if (!(gx === gx && gy === gy)) continue;
      const g2 = gx * gx + gy * gy;
      if (g2 > 2e-5 && g2 < 0.04) g.push(d);
      else if (g2 > 2e-5 && (i & 7) === 0) all.push(d);
    }
    if (g.length >= 160) {
      g.sort((a, b) => a - b);
      return { med: g[g.length >> 1], nGentle: g.length * 2 };
    }
    if (all.length >= 80) {
      all.sort((a, b) => a - b);
      return { med: all[all.length >> 1], nGentle: g.length * 2 };
    }
    return { med: corridorMed, nGentle: g.length * 2 };
  }

  function safeTileMed(m, nGentle) {
    if (!Number.isFinite(m)) return corridorMed;
    if (nGentle < 320 && corridorMeds.length) return corridorMed;
    // Outlier guard: neighboring tiles in the same corridor don't jump >0.25 m vertically at a 1 km grid line
    if (corridorMeds.length >= 2 && Math.abs(m - corridorMed) > 0.25) return corridorMed;
    return m;
  }

  function recordCorridorMed(m) {
    if (!Number.isFinite(m) || Math.abs(m) > 15) return;
    corridorMeds.push(m);
    if (corridorMeds.length > 64) corridorMeds.shift();
    const s = [...corridorMeds].sort((a, b) => a - b);
    corridorMed = s[s.length >> 1];
  }

  async function computeTile(tile) {
    const mySig = currentCmpSig();
    const wM = tile.x1 - tile.x0, hM = tile.y1 - tile.y0;
    const cell = Math.max(tile.res || 0.5, wM / MAX_SIDE, hM / MAX_SIDE);
    const nx = Math.max(2, Math.round(wM / cell));
    const ny = Math.max(2, Math.round(hM / cell));
    const N = nx * ny;
    const win = [tile.x0, tile.y0, tile.x1, tile.y1];
    const span = Math.max(wM, hM);
    // Always read native pixels when within safe memory budget so A & B average identically (zero Moiré stripes)
    const want = (span / 0.25) ** 2 > 4e7 ? Math.min(cell, 1.0) : 1e-6;

    const workEpsg = getWORK_EPSG();
    const reproj = new Map();
    const fwdFor = ep => {
      if (!ep || String(ep) === String(workEpsg) || !defineEPSG(ep)) return null;
      if (!reproj.has(ep)) reproj.set(ep, proj4('EPSG:' + workEpsg, 'EPSG:' + ep));
      return reproj.get(ep);
    };
    const winPad = [win[0] - 8, win[1] - 8, win[2] + 8, win[3] + 8];
    const winIn = fwd => {
      const P = [[winPad[0], winPad[1]], [winPad[2], winPad[1]], [winPad[0], winPad[3]], [winPad[2], winPad[3]]].map(p => fwd.forward(p));
      return [Math.min(...P.map(p => p[0])) - 5, Math.min(...P.map(p => p[1])) - 5, Math.max(...P.map(p => p[0])) + 5, Math.max(...P.map(p => p[1])) + 5];
    };

    const hitsB = [];
    const candIdx = CHG.hitsIn ? CHG.hitsIn(winPad[0], winPad[1], winPad[2], winPad[3]) : CHG.files.map((_, i) => i);
    for (const i of candIdx) {
      const f = CHG.files[i], h = CHG.hdr[i];
      if (!h) continue;
      const fwd = fwdFor(h.epsg), wnd = fwd ? winIn(fwd) : winPad;
      if (h.x1 < wnd[0] || h.x0 > wnd[2] || h.y1 < wnd[1] || h.y0 > wnd[3]) continue;
      hitsB.push({ f, fwd, wnd });
    }

    // No comparison overlap for this tile: cache lightweight marker so we don't re-check every pan
    if (!hitsB.length) {
      const emptyRec = { empty: true, nx: 0, ny: 0, cell, x0: tile.x0, y0: tile.y0, x1: tile.x1, y1: tile.y1, cv: null, renderKey: '' };
      if (currentCmpSig() === mySig) putCache(tile, emptyRec);
      return emptyRec;
    }

    const SA = new Float64Array(N), CA = new Uint16Array(N);
    const SB = new Float64Array(N), CB = new Uint16Array(N);
    const readOpts = { noCache: true };

    // Read Year A and all overlapping Year B tiles in parallel without evicting active 3D tiles from TILECACHE
    let usedA = false, usedB = 0;
    const readJobs = [
      (async () => {
        const tA = await readTileWindow(await tile.getFile(), tile.name, win, want, tile.path, readOpts);
        if (tA && currentCmpSig() === mySig) { accInto(tA, win, nx, ny, cell, SA, CA, null); usedA = true; }
      })(),
      ...hitsB.map(item => (async () => {
        try {
          const tB = await readTileWindow(await CHG.fileOf(item.f), item.f.name, item.wnd, want, 'cmp/' + CHG.pathOf(item.f), readOpts);
          if (!tB || currentCmpSig() !== mySig) return;
          const fwd = item.fwd || fwdFor(tB.epsg);
          accInto(tB, win, nx, ny, cell, SB, CB, fwd);
          usedB++;
        } catch (e) { console.warn('chg2d skip', item.f.name, e); }
      })()),
    ];
    await Promise.all(readJobs);
    if (!usedA || currentCmpSig() !== mySig) return null;
    if (!usedB) {
      const emptyRec = { empty: true, nx: 0, ny: 0, cell, x0: tile.x0, y0: tile.y0, x1: tile.x1, y1: tile.y1, cv: null, renderKey: '' };
      if (currentCmpSig() === mySig) putCache(tile, emptyRec);
      return emptyRec;
    }

    const A = new Float32Array(N), B = new Float32Array(N), D0 = new Float32Array(N);
    let overlap = 0;
    for (let i = 0; i < N; i++) {
      const a = CA[i] ? SA[i] / CA[i] : NaN;
      const b = CB[i] ? SB[i] / CB[i] : NaN;
      A[i] = a; B[i] = b;
      if (a === a && b === b) { D0[i] = a - b; overlap++; }
      else D0[i] = NaN;
    }
    if (overlap < 25) {
      const emptyRec = { empty: true, nx: 0, ny: 0, cell, x0: tile.x0, y0: tile.y0, x1: tile.x1, y1: tile.y1, cv: null, renderKey: '' };
      if (currentCmpSig() === mySig) putCache(tile, emptyRec);
      return emptyRec;
    }

    // Slopes (GX, GY) from Year A (1-sided step at tile borders eliminates 1-pixel horizontal/vertical tile seams)
    const GX = new Float32Array(N), GY = new Float32Array(N), inv1 = 1 / cell, inv2 = 0.5 / cell;
    for (let r = 0; r < ny; r++) {
      const ru = r > 0 ? r - 1 : 0, rd = r < ny - 1 ? r + 1 : ny - 1;
      const iy = (r > 0 && r < ny - 1) ? inv2 : inv1;
      for (let c = 0; c < nx; c++) {
        const i = r * nx + c, z = A[i];
        if (!(z === z)) { GX[i] = NaN; GY[i] = NaN; continue; }
        let zl = A[r * nx + (c > 0 ? c - 1 : c)], zr = A[r * nx + (c < nx - 1 ? c + 1 : c)];
        let zu = A[ru * nx + c], zd = A[rd * nx + c];
        if (!(zl === zl)) zl = z; if (!(zr === zr)) zr = z;
        if (!(zu === zu)) zu = z; if (!(zd === zd)) zd = z;
        const ix = (c > 0 && c < nx - 1) ? inv2 : inv1;
        GX[i] = (zr - zl) * ix;
        GY[i] = (zu - zd) * iy;
      }
    }

    const gm0 = gentleMedian(D0, GX, GY);
    const reliable = gm0.nGentle >= 320;
    let med0 = safeTileMed(gm0.med, gm0.nGentle);
    let DA = null, medA = med0;

    if (reliable) {
      try {
        const cr = await CHG.coregAsync(A, B, D0, nx, ny, cell, true);
        if (currentCmpSig() !== mySig) return null;
        if (cr && cr.D) {
          DA = cr.D;
          const gmA = gentleMedian(DA, GX, GY);
          medA = safeTileMed(gmA.nGentle >= 320 ? gmA.med : cr.med, gmA.nGentle);
        }
      } catch (e) { console.warn('chg2d coreg', tile.name, e); }
      if (Math.abs((DA ? medA : med0) - corridorMed) <= 0.25 || corridorMeds.length < 2) {
        recordCorridorMed(DA ? medA : med0);
      }
    }

    const rec = {
      empty: false, nx, ny, cell,
      x0: tile.x0, y0: tile.y0, x1: tile.x1, y1: tile.y1,
      d0Q: quantizeD(D0),
      daQ: DA ? quantizeD(DA) : null,
      gxQ: quantizeG(GX),
      gyQ: quantizeG(GY),
      med0, medA, reliable,
      cv: null, renderKey: '',
    };
    if (currentCmpSig() === mySig) putCache(tile, rec);
    return rec;
  }

  async function renderTile(rec) {
    if (!rec || rec.empty || !rec.d0Q) return null;
    const rk = renderKey();
    if (rec.cv && rec.cv.width === rec.nx && rec.cv.height === rec.ny && rec.renderKey === rk) return rec.cv;

    const { nx, ny, cell } = rec, N = nx * ny;
    const useCoreg = CHG.coreg && rec.daQ;
    const D = dequantizeD(useCoreg ? rec.daQ : rec.d0Q);
    const GX = dequantizeG(rec.gxQ);
    const GY = dequantizeG(rec.gyQ);
    const med = useCoreg ? rec.medA : rec.med0;
    const off = CHG.align ? med : 0;

    // Fast off-thread path (Tier 2): zero-copy transfer of D, GX, GY -> runView + hillshade + RGBA in one worker pass
    if (CHG.runViewRgbaAsync) {
      const buf = await CHG.runViewRgbaAsync(D, GX, GY, nx, ny, cell, off, true);
      if (!rec.d0Q) return null; // evicted while awaiting worker
      if (buf) {
        const cv = rec.cv || document.createElement('canvas');
        if (cv.width !== nx || cv.height !== ny) { cv.width = nx; cv.height = ny; }
        cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf), nx, ny), 0, 0);
        rec.cv = cv;
        rec.renderKey = rk;
        return cv;
      }
      // Worker unavailable fallback: re-dequantize since buffers were detached
      const D2 = dequantizeD(useCoreg ? rec.daQ : rec.d0Q);
      const GX2 = dequantizeG(rec.gxQ);
      const GY2 = dequantizeG(rec.gyQ);
      return renderTileSyncFallback(rec, D2, GX2, GY2, off, rk);
    }
    return renderTileSyncFallback(rec, D, GX, GY, off, rk);
  }

  async function renderTileSyncFallback(rec, D, GX, GY, off, rk) {
    const { nx, ny, cell } = rec, N = nx * ny;
    const V = await CHG.runViewAsync(D, GX, GY, nx, ny, cell, off);
    if (!rec.d0Q) return null;

    const alt = SUN.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
    const dirs = SUN.multi ? [225, 270, 315, 360] : [SUN.az];
    const Ls = dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });

    const cv = rec.cv || document.createElement('canvas');
    if (cv.width !== nx || cv.height !== ny) { cv.width = nx; cv.height = ny; }
    const g = cv.getContext('2d');
    const im = g.createImageData(nx, ny), px = im.data;
    const cSg = CHG.sign, cLim = CHG.lim, cThr = CHG.thr, op = CHG.opacity ?? 0.9, isClass = CHG.style === 'class';

    for (let i = 0; i < N; i++) {
      const gx = GX[i], o = i * 4;
      if (!(gx === gx)) { px[o + 3] = 0; continue; }
      const gy = GY[i], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const nxv = -gx * inv, nyv = -gy * inv;
      let hs = 0;
      for (let k = 0; k < Ls.length; k++) {
        const dot = nxv * Ls[k][0] + nyv * Ls[k][1] + inv * Ls[k][2];
        if (dot > 0) hs += dot;
      }
      hs /= Ls.length;
      if (SUN.multi) hs = (hs - 0.35) * 1.6 + 0.35;
      hs = hs <= 0 ? 0 : hs >= 1 ? 1 : hs;

      const v = 70 + 170 * hs;
      let r = v, gr = v * 0.99, b = v * 0.97;
      const d = V[i] * cSg;
      if (op > 0.001 && d === d) {
        const ad = Math.abs(d);
        if (isClass) {
          const k = chgClass(ad, cLim);
          if (k >= 0 && ad > cThr) {
            const c = (d < 0 ? CHG_RGB.loss : CHG_RGB.gain)[k], f = 0.82 + 0.26 * hs;
            r += (c[0] * f - r) * op; gr += (c[1] * f - gr) * op; b += (c[2] * f - b) * op;
          }
        } else if (ad > cThr * 0.5) {
          const a = Math.min(1, (ad - cThr * 0.5) / Math.max(1e-3, cThr * 0.5 + 0.2 * (cLim - cThr))) * op;
          const t = Math.min(1, ad / cLim);
          const c = d < 0 ? CHG_LOSS(t) : CHG_GAIN(t), k = 0.72 + 0.4 * hs;
          r += (c[0] * k - r) * a; gr += (c[1] * k - gr) * a; b += (c[2] * k - b) * a;
        }
      }
      px[o] = r > 255 ? 255 : r < 0 ? 0 : r;
      px[o + 1] = gr > 255 ? 255 : gr < 0 ? 0 : gr;
      px[o + 2] = b > 255 ? 255 : b < 0 ? 0 : b;
      px[o + 3] = 255;
    }
    g.putImageData(im, 0, 0);
    rec.cv = cv;
    rec.renderKey = rk;
    return cv;
  }

  async function ensureTile(tile) {
    syncSig();
    if (!CHG.files.length) return null;
    let rec = cache.get(tile);
    if (rec) {
      // refresh LRU position
      cache.delete(tile); cache.set(tile, rec);
      if (rec.empty) return null;
      return await renderTile(rec);
    }
    if (inflight.has(tile)) {
      rec = await inflight.get(tile);
      return rec && !rec.empty ? await renderTile(rec) : null;
    }
    const p = computeTile(tile).finally(() => inflight.delete(tile));
    inflight.set(tile, p);
    rec = await p;
    return rec && !rec.empty ? await renderTile(rec) : null;
  }

  function getCanvas(tile) {
    const rec = cache.get(tile);
    if (!rec || rec.empty || !rec.cv || !rec.cv.width) return null;
    return rec.cv;
  }

  function needsWork(tile) {
    syncSig();
    const rec = cache.get(tile);
    if (!rec) return true;
    if (rec.empty) return false;
    return !(rec.cv && rec.cv.width > 0 && rec.renderKey === renderKey());
  }

  // Sample per-tile aligned + noise-filtered Δz at (E, N) for hover readout & corridor-wide 2D profiles
  function sampleAt(tile, E, N) {
    const rec = cache.get(tile);
    if (!rec || rec.empty || !rec.d0Q) return null;
    const c = Math.floor((E - rec.x0) / rec.cell), r = Math.floor((rec.y1 - N) / rec.cell);
    if (c < 0 || r < 0 || c >= rec.nx || r >= rec.ny) return null;
    const i = r * rec.nx + c;
    const useCoreg = CHG.coreg && rec.daQ;
    const q = (useCoreg ? rec.daQ : rec.d0Q)[i];
    if (q === NA_I16) return null;
    const off = CHG.align ? (useCoreg ? rec.medA : rec.med0) : 0;
    const dAligned = q / D_SCALE - off;
    const raw = dAligned * CHG.sign;
    const gx = rec.gxQ[i] === NA_I16 ? 0 : rec.gxQ[i] / G_SCALE;
    const gy = rec.gyQ[i] === NA_I16 ? 0 : rec.gyQ[i] / G_SCALE;
    const L2 = CHG.slopeAware ? CHG.thr * CHG.thr + CHG.hErr * CHG.hErr * (gx * gx + gy * gy) : CHG.thr * CHG.thr;
    const shown = dAligned * dAligned < L2 ? 0 : raw;
    return { dAligned, raw, shown, cell: rec.cell };
  }

  function sampleAtXY(E, N) {
    if (!tilesIn || !getINDEX() || !cache.size) return null;
    const cand = tilesIn(E, N, E, N);
    for (const tile of cand) {
      const hit = sampleAt(tile, E, N);
      if (hit) return hit;
    }
    return null;
  }

  addEventListener('pagehide', clear);

  return {
    ensureTile, getCanvas, needsWork, clear, sampleAt, sampleAtXY, syncSig,
    get size() { return cache.size; },
    get corridorMed() { return corridorMed; },
  };
}
