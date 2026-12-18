// ======================================================================
//  Streaming Chunk Terrain (src/stream.js)
//  Sliding 5x5 (or 3x3) grid of independent square chunks decoded in
//  src/stream-worker.js with 1-cell border overlap & outer-ring LOD skirts.
//  Auto-pauses for Change Detection ('chg'), Wetness ('wet'), or Multiplayer.
// ======================================================================
import * as THREE from 'three';

export function createStream(ctx) {
  const {
    $, PHONE, scene, renderer, orbit, camera, TILECACHE, SNOWMAT, SUN,
    ELEV_LUT, SLOPE_CLASSES, AUTO,
    tilesIn, ll, mercPx, fetchImagery, dropImage, dropCPU, smooth,
    buildOverlay, renderInfo, covered, toast, kick,
    getT, getINDEX, getMesh, getMode, getVex, getTruck, getHeli,
    getSITES, getLoading, getINSTR, getPHOTOS,
  } = ctx;

  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);

  let enabled = false;
  try { enabled = localStorage.getItem('sw.streamMode') === '1'; } catch (e) {}
  const sel = $('streamMode'), note = $('streamNote');
  if (sel) sel.value = enabled ? '1' : '0';

  const chunks = new Map(), workerKeys = new Set();
  const workerMB = mb => (mb > 0 ? Math.max(64, Math.round(mb * 0.5)) : 0);
  let worker = null, epoch = 0, jobSeq = 0, inflight = null, rev = 0, covTimer = 0;
  let S = 250, cell = 0.5, step = 2, coarseStep = 4, farStep = 10, gridR = PHONE ? 1 : 3;
  let gZmin = 0, gZmax = 100, readyCount = 0, fading = false;
  let lastE = NaN, lastN = NaN, velE = 0, velN = 0, lastScan = 0, lastIx = NaN, lastIy = NaN, nudgeAt = -1e9;
  let wasLocked = false, recentring = false;

  const lockReason = () => {
    const k = $('colour').value;
    if (k === 'chg') return 'Change Detection';
    if (k === 'wet') return 'Wetness';
    if (document.body.classList.contains('mp')) return 'Multiplayer room';
    return null;
  };
  const isLocked = () => !!lockReason();
  const streaming = () => { const T = getT(); return enabled && !isLocked() && !!T && !!T.auto && !!getINDEX(); };

  function updateNote() {
    if (!note) return;
    const r = enabled ? lockReason() : null;
    if (r) { note.textContent = `Paused for ${r} (fixed area)`; note.classList.remove('hidden'); }
    else note.classList.add('hidden');
  }

  function ensureWorker() {
    if (worker) return worker;
    workerKeys.clear();
    worker = new Worker(new URL('./stream-worker.js', import.meta.url));
    worker.postMessage({ op: 'budget', mb: workerMB(Math.round(TILECACHE.budget / 2 ** 20)) });
    worker.onmessage = e => onWorkerMsg(e.data);
    worker.onerror = err => {
      console.warn('stream worker error', err);
      const job = inflight; inflight = null;
      if (job) {
        const ch = chunks.get(job.key);
        if (ch && ch.epoch === epoch) {
          if (ch.state === 'loading') ch.state = 'empty';
          else ch.lodPending = false;
        }
      }
      pump();
    };
    return worker;
  }

  function pickCellAndStep() {
    const T = getT();
    const nat = T ? Math.max(0.5, T.cell) : 1;
    S = nat >= 1.5 ? 500 : 250;
    gridR = PHONE ? 1 : (S >= 500 ? 2 : 3);
    const cands = S === 500 ? [1, 2, 2.5, 5, 10] : [0.5, 1, 2, 2.5, 5];
    cell = cands.find(v => v >= nat * 0.99) || cands[cands.length - 1];
    const N = Math.round(S / cell);
    const d = $('detail').value;
    const targetSegs = PHONE ? 64 : 125;
    const want = d === 'auto' ? Math.max(1, Math.ceil(N / targetSegs)) : Math.max(1, Math.round(parseFloat(d) / cell));
    let best = N;
    for (let s = want; s <= N; s++) if (N % s === 0) { best = s; break; }
    step = best;
    const wantCoarse = Math.min(Math.max(step * 2, 2), Math.max(step, Math.floor(N / 10)));
    let cBest = step;
    for (let s = wantCoarse; s <= N; s++) if (N % s === 0) { cBest = s; break; }
    coarseStep = cBest;
    const wantFar = Math.min(Math.max(cBest * 2, 4), Math.max(cBest, Math.floor(N / 16)));
    let fBest = cBest;
    for (let s = wantFar; s <= N; s++) if (N % s === 0) { fBest = s; break; }
    farStep = fBest;
  }

  function scheduleOverlaySync() {
    clearTimeout(covTimer);
    covTimer = setTimeout(() => {
      if (!streaming()) return;
      if (getSITES().length) buildOverlay();
      const INSTR = getINSTR();
      if (INSTR && INSTR.place) INSTR.place();
      const PHOTOS = getPHOTOS();
      if (PHOTOS && PHOTOS.syncStream) PHOTOS.syncStream();
    }, 420);
  }

  function focusEN() {
    const T = getT();
    if (!T) return null;
    const mode = getMode(), truck = getTruck(), heli = getHeli();
    const p = mode === 'drive' && truck ? truck.pos : mode === 'heli' && heli ? heli.pos : mode === 'orbit' ? orbit.target : camera.position;
    return [p.x + T.cx, T.cy - p.z];
  }

  function disposeChunk(ch) {
    if (ch.mesh) {
      group.remove(ch.mesh);
      ch.mesh.geometry.dispose();
      ch.mesh.material.dispose();
    }
    if (ch.tex) ch.tex.dispose();
    if (ch.imgTex) ch.imgTex.dispose();
    if (ch.miniCv) { ch.miniCv.width = 0; ch.miniCv.height = 0; ch.miniCv = null; }
    if (ch.state === 'ready') readyCount = Math.max(0, readyCount - 1);
    ch.H = ch.GX = ch.GY = ch.C = ch.rgba = ch.mesh = ch.tex = ch.imgTex = ch.imgMeta = null;
  }

  function clearChunks(keepMeshVisible = true) {
    epoch++;
    inflight = null;
    clearTimeout(covTimer);
    for (const ch of chunks.values()) disposeChunk(ch);
    chunks.clear();
    readyCount = 0;
    fading = false;
    lastIx = NaN; lastIy = NaN;
    group.visible = false;
    const mesh = getMesh();
    if (keepMeshVisible && mesh) mesh.visible = true;
  }

  function chunkImageryUVs(ch, img) {
    const G = 16, lat = [], E0 = ch.x0, N1 = ch.y0 + ch.size, dx = ch.size / G, dy = ch.size / G;
    for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
      const [la, lo] = ll(E0 + i * dx, N1 - j * dy); lat.push(mercPx(la, lo, img.z));
    }
    const W = img.canvas.width, H = img.canvas.height;
    const baseV = ch.vx * ch.vy, perim = ch.lod > 0 ? (2 * ch.vx + 2 * ch.vy) : 0;
    const uv = new Float32Array((baseV + perim) * 2);
    for (let jj = 0; jj < ch.vy; jj++) {
      const v = Math.min(ch.N, jj * ch.step), Np = N1 - v * ch.cell;
      for (let ii = 0; ii < ch.vx; ii++) {
        const u = Math.min(ch.N, ii * ch.step), Ep = E0 + u * ch.cell, k = jj * ch.vx + ii;
        let fi = (Ep - E0) / dx, fj = (N1 - Np) / dy;
        const i = Math.min(G - 1, Math.max(0, Math.floor(fi))), j = Math.min(G - 1, Math.max(0, Math.floor(fj)));
        fi -= i; fj -= j;
        const a = lat[j * (G + 1) + i], b = lat[j * (G + 1) + i + 1], cc = lat[(j + 1) * (G + 1) + i + 1], d = lat[(j + 1) * (G + 1) + i];
        const px = (a[0] * (1 - fi) + b[0] * fi) * (1 - fj) + (d[0] * (1 - fi) + cc[0] * fi) * fj;
        const py = (a[1] * (1 - fi) + b[1] * fi) * (1 - fj) + (d[1] * (1 - fi) + cc[1] * fi) * fj;
        uv[k * 2] = (px - img.ox) / W; uv[k * 2 + 1] = (py - img.oy) / H;
      }
    }
    if (perim > 0) {
      let sv = baseV;
      const copyEdge = indices => { for (let t = 0; t < indices.length; t++) { const src = indices[t], dst = sv++; uv[dst * 2] = uv[src * 2]; uv[dst * 2 + 1] = uv[src * 2 + 1]; } };
      const top = [], bot = [], lft = [], rgt = [];
      for (let i = 0; i < ch.vx; i++) { top.push(i); bot.push((ch.vy - 1) * ch.vx + i); }
      for (let j = 0; j < ch.vy; j++) { lft.push(j * ch.vx); rgt.push(j * ch.vx + (ch.vx - 1)); }
      copyEdge(top); copyEdge(bot); copyEdge(lft); copyEdge(rgt);
    }
    return uv;
  }

  async function loadChunkImagery(ch) {
    if (ch.imgLoading || ch.imgTex || ch.epoch !== epoch) return;
    ch.imgLoading = true;
    try {
      const img = await fetchImagery({ x0: ch.x0, y0: ch.y0, x1: ch.x0 + ch.size, y1: ch.y0 + ch.size, cell: ch.cell });
      if (ch.epoch !== epoch || !ch.mesh) return;
      const tx = dropImage(new THREE.CanvasTexture(img.canvas));
      tx.colorSpace = THREE.SRGBColorSpace; tx.flipY = false; tx.channel = 1;
      tx.anisotropy = renderer.capabilities.getMaxAnisotropy();
      ch.imgTex = tx;
      ch.imgMeta = { z: img.z, ox: img.ox, oy: img.oy, canvas: { width: img.canvas.width, height: img.canvas.height } };
      ch.mesh.geometry.setAttribute('uv1', new THREE.BufferAttribute(chunkImageryUVs(ch, img), 2).onUpload(dropCPU));
      if ($('colour').value === 'img') { ch.mesh.material.map = tx; ch.mesh.material.needsUpdate = true; kick(); }
    } catch (e) { /* keep hillshade fallback */ }
    finally { ch.imgLoading = false; }
  }

  function paintChunk(ch, kind) {
    if (!ch || ch.state !== 'ready' || !ch.mesh) return;
    if (kind === 'img') {
      if (ch.imgTex) { ch.mesh.material.map = ch.imgTex; ch.mesh.material.needsUpdate = true; return; }
      loadChunkImagery(ch);
    }
    const T = getT();
    const kEff = kind === 'img' ? 'hill' : kind;
    const { N, nx, ny, H, GX, GY, rgba } = ch, texW = N + 1, texH = N + 1;
    const alt = SUN.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
    const dirs = SUN.multi ? [225, 270, 315, 360] : [SUN.az];
    const Ls = dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
    const t10 = Math.tan(10 * Math.PI / 180) ** 2, t20 = Math.tan(20 * Math.PI / 180) ** 2, t30 = Math.tan(30 * Math.PI / 180) ** 2, t45 = 1;
    const span = Math.max(1e-6, gZmax - gZmin);
    let C = ch.C, cLim = (T && T.curv && T.curv[+$('curvScale').value]?.lim) || 5;
    if (kEff === 'curv') {
      const sc = +$('curvScale').value;
      if (!C || ch.curvScale !== sc) {
        const rad = Math.max(0, Math.round(sc / ch.cell / 2.2)), sm = smooth(H, nx, ny, rad);
        C = new Float32Array(nx * ny).fill(NaN);
        const stC = Math.max(1, Math.round(sc / ch.cell / 3)), d2 = (stC * ch.cell) ** 2;
        for (let r = stC; r < ny - stC; r++) for (let c = stC; c < nx - stC; c++) {
          const i = r * nx + c, z = sm[i]; if (z !== z) continue;
          const a = sm[i - stC], b = sm[i + stC], u = sm[i - stC * nx], d = sm[i + stC * nx];
          if (a !== a || b !== b || u !== u || d !== d) continue;
          C[i] = -100 * (a + b + u + d - 4 * z) / d2;
        }
        ch.C = C; ch.curvScale = sc;
      }
    }
    for (let v = 0; v < texH; v++) {
      const r = v + 1;
      for (let u = 0; u < texW; u++) {
        const c = u + 1, gi = r * nx + c, o = (v * texW + u) * 4, z = H[gi];
        if (z !== z) { rgba[o + 3] = 0; continue; }
        const gx = GX[gi], gy = GY[gi], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
        const snx = -gx * inv, sny = -gy * inv, snz = inv;
        let hs = 0;
        for (let l = 0; l < Ls.length; l++) { const dot = snx * Ls[l][0] + sny * Ls[l][1] + snz * Ls[l][2]; hs += dot > 0 ? dot : 0; }
        hs /= Ls.length;
        if (SUN.multi) hs = (hs - 0.35) * 1.6 + 0.35;
        hs = hs <= 0 ? 0 : hs >= 1 ? 1 : hs;
        let rr, gg, bb;
        if (kEff === 'hill') { const vv = 75 + 180 * hs; rr = vv; gg = vv * 0.99; bb = vv * 0.96; }
        else if (kEff === 'elev') {
          const lut = ELEV_LUT[Math.max(0, Math.min(255, ((z - gZmin) / span * 255) | 0))], k = 0.6 + 0.55 * hs;
          rr = lut[0] * k; gg = lut[1] * k; bb = lut[2] * k;
        } else if (kEff === 'curv' && C) {
          const cv = C[gi], t = cv === cv ? Math.max(-1, Math.min(1, cv / cLim)) : 0, k = 0.62 + 0.5 * hs;
          const col = t >= 0 ? [236 - 30 * t, 228 - 150 * t, 214 - 170 * t] : [236 + 180 * t, 228 + 90 * t, 214 + 10 * t];
          rr = col[0] * k; gg = col[1] * k; bb = col[2] * k;
        } else {
          const g2 = gx * gx + gy * gy;
          const cls = g2 < t10 ? 0 : g2 < t20 ? 1 : g2 < t30 ? 2 : g2 < t45 ? 3 : 4;
          const col = SLOPE_CLASSES[cls][2], k = 0.7 + 0.45 * hs;
          rr = col[0] * k; gg = col[1] * k; bb = col[2] * k;
        }
        rgba[o] = rr > 255 ? 255 : rr; rgba[o + 1] = gg > 255 ? 255 : gg; rgba[o + 2] = bb > 255 ? 255 : bb; rgba[o + 3] = 255;
      }
    }
    ch.tex.needsUpdate = true;
    ch.mesh.material.map = ch.tex;
    ch.mesh.material.needsUpdate = true;
  }

  function onWorkerMsg(d) {
    if (!inflight || inflight.id !== d.id) return;
    const job = inflight; inflight = null;
    if (job.epoch !== epoch || !streaming()) { pump(); return; }
    const ch = chunks.get(d.key);
    if (!ch || ch.epoch !== epoch) { pump(); return; }
    if (d.empty || d.error || !d.idx || !d.idx.length) {
      if (d.error) console.warn('stream chunk error', d.key, d.error);
      ch.state = 'empty';
      pump(); return;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3).onUpload(dropCPU));
    g.setAttribute('normal', new THREE.BufferAttribute(d.norm, 3).onUpload(dropCPU));
    g.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2).onUpload(dropCPU));
    g.setIndex(new THREE.BufferAttribute(d.idx, 1).onUpload(dropCPU));
    g.computeBoundingSphere(); g.computeBoundingBox();

    if (ch.state === 'ready' && ch.mesh) {
      ch.mesh.geometry.dispose();
      ch.mesh.geometry = g;
      ch.vx = d.vx; ch.vy = d.vy; ch.step = d.step; ch.lod = d.lod || 0; ch.lodPending = false;
      if (ch.imgMeta) g.setAttribute('uv1', new THREE.BufferAttribute(chunkImageryUVs(ch, ch.imgMeta), 2).onUpload(dropCPU));
      rev++;
      renderInfo();
      kick();
      pump();
      return;
    }

    const T = getT();
    const texW = d.N + 1, texH = d.N + 1;
    const tex = new THREE.DataTexture(d.rgba, texW, texH, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true; tex.flipY = false;
    tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    tex.needsUpdate = true;

    // 100% opaque chunks (zero transparency sorting glitches); distant horizon chunks gently settle up out of atmospheric fog
    const mat = SNOWMAT(new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide }));
    const m = new THREE.Mesh(g, mat);
    const isFar = (d.lod || 0) >= 1;
    const settleStart = isFar ? 1 : 0;
    m.position.set(d.cx - T.cx, settleStart ? -5.5 : 0, -(d.cy - T.cy));
    group.add(m);
    group.scale.y = getVex();
    group.visible = true;

    Object.assign(ch, {
      state: 'ready', x0: d.x0, y0: d.y0, size: d.size, cell: d.cell, N: d.N, nx: d.nx, ny: d.ny,
      vx: d.vx, vy: d.vy, step: d.step, lod: d.lod || 0, lodPending: false, cx: d.cx, cy: d.cy,
      H: d.H, GX: d.GX, GY: d.GY, C: d.C || null, curvScale: d.C ? +$('curvScale').value : 0,
      rgba: d.rgba, tex, mesh: m, opacity: 1, settle: settleStart, imgTex: null, imgMeta: null, imgLoading: false,
    });
    readyCount++;
    rev++;
    if (settleStart) fading = true;
    if (d.czmin < gZmin) gZmin = d.czmin;
    if (d.czmax > gZmax) gZmax = d.czmax;
    if ($('colour').value === 'img') loadChunkImagery(ch);
    scheduleOverlaySync();
    renderInfo();
    kick();
    pump();
  }

  async function pump() {
    if (inflight || !streaming()) return;
    const f = focusEN(); if (!f) return;
    const [E, N] = f, curIx = Math.floor(E / S), curIy = Math.floor(N / S);
    const lookE = E + velE * 6, lookN = N + velN * 6;
    let best = null, bestScore = Infinity, isUpgrade = false;
    for (const ch of chunks.values()) {
      const wantLoad = ch.state === 'queued';
      const wantUp = ch.state === 'ready' && ch.lodPending;
      if (!wantLoad && !wantUp) continue;
      const cx = (ch.ix + 0.5) * S, cy = (ch.iy + 0.5) * S;
      const cheb = Math.max(Math.abs(ch.ix - curIx), Math.abs(ch.iy - curIy));
      const isCur = cheb === 0;
      const ringPen = cheb <= 1 ? 0 : cheb === 2 ? 1200 : 2800;
      const sc = isCur && wantLoad ? -1e9
        : (wantUp ? 4000 : ringPen) + Math.hypot(cx - lookE, cy - lookN) + Math.hypot(cx - E, cy - N) * 0.35;
      if (sc < bestScore) { bestScore = sc; best = ch; isUpgrade = wantUp; }
    }
    if (!best) return;
    const cheb = Math.max(Math.abs(best.ix - curIx), Math.abs(best.iy - curIy));
    const jobLod = isUpgrade ? (cheb <= 1 ? 0 : 1) : (cheb <= 1 ? 0 : cheb === 2 ? 1 : 2);
    const jobStep = jobLod === 0 ? step : jobLod === 1 ? coarseStep : farStep;
    if (!isUpgrade) best.state = 'loading';
    const x0 = best.ix * S, y0 = best.iy * S;
    const padWin = [x0 - cell * 2, y0 - cell * 2, x0 + S + cell * 2, y0 + S + cell * 2];
    const hitTiles = tilesIn(...padWin);
    if (!hitTiles.length) { if (!isUpgrade) best.state = 'empty'; else best.lodPending = false; pump(); return; }

    const jobEpoch = epoch, jobId = ++jobSeq;
    inflight = { id: jobId, key: best.key, epoch: jobEpoch };
    try {
      const tileSpecs = [];
      for (const e of hitTiles) {
        const file = await e.getFile();
        if (jobEpoch !== epoch || !streaming()) { if (inflight && inflight.id === jobId) inflight = null; return; }
        const baseKey = `${e.path || e.name}|${file.size}|${file.lastModified}`;
        const hit = TILECACHE.findTile(baseKey, cell);
        if (hit) {
          const wKey = baseKey + '|c' + hit.rx;
          if (workerKeys.has(wKey)) tileSpecs.push({ cached: false, cacheKey: wKey, baseKey, name: e.name, file });
          else { workerKeys.add(wKey); tileSpecs.push({ cached: true, cacheKey: wKey, baseKey, w: hit.w, h: hit.h, x0: hit.x0, x1: hit.x1, y0: hit.y0, y1: hit.y1, rx: hit.rx, ry: hit.ry, nd: hit.nd, data: hit.data }); }
        } else tileSpecs.push({ cached: false, cacheKey: baseKey + '|0', baseKey, name: e.name, file });
      }
      const T = getT();
      const w = ensureWorker();
      const kind = $('colour').value;
      const curvLim = (T && T.curv && T.curv[+$('curvScale').value]?.lim) || 5;
      w.postMessage({
        op: 'chunk', id: jobId, key: best.key, ix: best.ix, iy: best.iy, x0, y0, size: S, cell, step: jobStep, lod: jobLod,
        z0: T.z0, zmin: gZmin, zmax: gZmax, kind, sun: { az: SUN.az, alt: SUN.alt, multi: SUN.multi },
        curvScale: +$('curvScale').value, curvLim, tiles: tileSpecs,
      });
    } catch (err) {
      console.warn('stream prepare', err);
      if (inflight && inflight.id === jobId) inflight = null;
      if (!isUpgrade) best.state = 'empty'; else best.lodPending = false;
      pump();
    }
  }

  function scanGrid(force) {
    if (!streaming()) return;
    const f = focusEN(); if (!f) return;
    const [E, N] = f, curIx = Math.floor(E / S), curIy = Math.floor(N / S);
    const keepR = gridR + 1;
    let changed = false;

    if (force || curIx !== lastIx || curIy !== lastIy) {
      lastIx = curIx; lastIy = curIy;
      for (const [k, ch] of chunks) {
        if (Math.max(Math.abs(ch.ix - curIx), Math.abs(ch.iy - curIy)) > keepR) {
          disposeChunk(ch); chunks.delete(k); rev++; changed = true;
        }
      }
      for (let dy = -gridR; dy <= gridR; dy++) {
        for (let dx = -gridR; dx <= gridR; dx++) {
          const ix = curIx + dx, iy = curIy + dy, k = `${ix},${iy}`;
          const cheb = Math.max(Math.abs(dx), Math.abs(dy));
          const wantLod = cheb <= 1 ? 0 : cheb === 2 ? 1 : 2;
          const existing = chunks.get(k);
          if (existing) {
            if (existing.state === 'ready' && existing.lod > wantLod && !existing.lodPending) {
              existing.lodPending = true; changed = true;
            }
            continue;
          }
          const x0 = ix * S, y0 = iy * S;
          const hasCov = tilesIn(x0, y0, x0 + S, y0 + S).length > 0;
          chunks.set(k, { ix, iy, key: k, epoch, state: hasCov ? 'queued' : 'empty', lod: wantLod });
          if (hasCov) { rev++; changed = true; }
        }
      }
    }
    const mesh = getMesh();
    if (mesh) {
      const cur = chunks.get(`${curIx},${curIy}`);
      const readyHere = cur && cur.state === 'ready' && cur.opacity >= 0.99;
      if (readyHere && mesh.visible) { mesh.visible = false; kick(); }
      else if (!readyHere && !mesh.visible && readyCount === 0) { mesh.visible = true; kick(); }
    }
    if (changed || force) { pump(); if (changed) { scheduleOverlaySync(); renderInfo(); } }
  }

  function frame(dt) {
    if (!streaming()) return;
    let anySettle = false;
    for (const ch of chunks.values()) {
      if (ch.state === 'ready' && ch.mesh && ch.settle > 0) {
        ch.settle = Math.max(0, ch.settle - Math.min(dt, 0.05) * 2.4);
        const e = ch.settle * ch.settle * ch.settle;   // smooth cubic ease-out into exact alignment
        ch.mesh.position.y = -5.5 * e;
        if (ch.settle > 0) anySettle = true;
      }
    }
    fading = anySettle;
    const now = performance.now();
    if (now - lastScan < 180) return;
    const dtScan = Math.max(0.05, (now - lastScan) / 1000);
    lastScan = now;
    const f = focusEN();
    if (f) {
      if (isFinite(lastE)) {
        const vx = (f[0] - lastE) / dtScan, vy = (f[1] - lastN) / dtScan;
        velE = velE * 0.65 + vx * 0.35; velN = velN * 0.65 + vy * 0.35;
      }
      lastE = f[0]; lastN = f[1];
    }
    scanGrid(false);
  }

  function chunkSampleH(ch, E, N) {
    const fc = (E - ch.x0) / ch.cell + 1, fr = (ch.y0 + ch.size - N) / ch.cell + 1;
    const c = Math.floor(fc), r = Math.floor(fr);
    if (c < 0 || r < 0 || c >= ch.nx - 1 || r >= ch.ny - 1) return NaN;
    const tx = fc - c, ty = fr - r, H = ch.H, i = r * ch.nx + c;
    const a = H[i], b = H[i + 1], d = H[i + ch.nx], e = H[i + ch.nx + 1];
    if (a !== a || b !== b || d !== d || e !== e) return H[Math.round(fr) * ch.nx + Math.round(fc)];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
  }

  function heightAtChunk(E, N) {
    const ch = chunks.get(`${Math.floor(E / S)},${Math.floor(N / S)}`);
    if (!ch || ch.state !== 'ready') return NaN;
    return chunkSampleH(ch, E, N);
  }

  function cellValChunk(field, E, N) {
    const ch = chunks.get(`${Math.floor(E / S)},${Math.floor(N / S)}`);
    if (!ch || ch.state !== 'ready') return NaN;
    const arr = ch[field]; if (!arr) return NaN;
    const c = Math.max(0, Math.min(ch.nx - 1, Math.round((E - ch.x0) / ch.cell + 1)));
    const r = Math.max(0, Math.min(ch.ny - 1, Math.round((ch.y0 + ch.size - N) / ch.cell + 1)));
    return arr[r * ch.nx + c];
  }

  async function ensureFixedAreaCentered() {
    const T = getT();
    if (!T || !T.auto || !getINDEX() || recentring || getLoading()) return;
    const f = focusEN(); if (!f) return;
    const [E, N] = f;
    const padX = (T.x1 - T.x0) * 0.2, padY = (T.y1 - T.y0) * 0.2;
    const inside = E > T.x0 + padX && E < T.x1 - padX && N > T.y0 + padY && N < T.y1 - padY;
    if (inside || !covered(E, N)) return;
    recentring = true;
    try { await AUTO.recentre(E, N); } finally { recentring = false; }
  }

  function syncLock(announce) {
    const r = lockReason(), locked = !!r;
    updateNote();
    if (enabled && locked) {
      if (!wasLocked) {
        wasLocked = true;
        const hadChunks = readyCount > 0;
        clearChunks(true);
        workerKeys.clear();
        if (worker) worker.postMessage({ op: 'clear' });
        if (announce) toast(`Streaming paused for ${r} (fixed area)`, 2400);
        if (hadChunks) ensureFixedAreaCentered();
      }
      renderInfo();
      return true;
    }
    if (wasLocked && !locked) {
      wasLocked = false;
      if (enabled && streaming()) {
        onTerrainLoaded();
        if (announce) toast('Streaming terrain resumed', 1600);
      }
      renderInfo();
    }
    return false;
  }

  function onTerrainLoaded() {
    updateNote();
    clearChunks(true);
    if (!streaming()) return;
    const T = getT();
    gZmin = T.zmin; gZmax = T.zmax;
    pickCellAndStep();
    lastE = NaN; lastN = NaN; velE = 0; velN = 0; lastScan = 0;
    group.scale.y = getVex();
    group.visible = true;
    scanGrid(true);
    renderInfo();
  }

  function killWorker() {
    workerKeys.clear();
    if (worker) { worker.terminate(); worker = null; }
  }
  function setEnabled(v) {
    enabled = !!v;
    if (sel) sel.value = enabled ? '1' : '0';
    try { localStorage.setItem('sw.streamMode', enabled ? '1' : '0'); } catch (e) {}
    updateNote();
    if (!enabled) {
      wasLocked = false;
      const hadChunks = readyCount > 0;
      clearChunks(true);
      killWorker();
      if (hadChunks) ensureFixedAreaCentered();
      renderInfo();
      toast('Streaming terrain off (fixed area)', 1500);
      return;
    }
    if (isLocked()) {
      wasLocked = true;
      toast(`Streaming enabled — paused while ${lockReason()} is active`, 2400);
      renderInfo();
      return;
    }
    const T = getT();
    if (T && T.auto && getINDEX()) {
      onTerrainLoaded();
      toast(`Streaming terrain on (${S} m chunks)`, 1800);
    } else {
      toast('Streaming terrain on (open a LiDAR folder to stream)', 2000);
    }
    renderInfo();
  }

  if (sel) sel.onchange = e => setEnabled(e.target.value === '1');
  addEventListener('pagehide', killWorker);
  updateNote();

  function bakeChunkMini(ch) {
    const M = 64, c = document.createElement('canvas'); c.width = c.height = M;
    const g = c.getContext('2d'), d = g.createImageData(M, M);
    const { H, nx, N, cell } = ch;
    for (let j = 0; j < M; j++) {
      const r = Math.min(N + 1, 1 + Math.floor((j + 0.5) / M * N));
      for (let i = 0; i < M; i++) {
        const col = Math.min(N + 1, 1 + Math.floor((i + 0.5) / M * N));
        const k = r * nx + col, a = H[k], b = H[k + 1], e = H[k + nx], o = (j * M + i) * 4;
        if (!(a === a && b === b && e === e)) { d.data[o + 3] = 0; continue; }
        const gx = (b - a) / cell, gy = (e - a) / cell;
        const l = Math.max(0, Math.min(1, 0.62 + (-gx * 0.6 + gy * 0.6) * 0.9 - Math.hypot(gx, gy) * 0.15));
        const v = 40 + 170 * l;
        d.data[o] = v; d.data[o + 1] = v + 3; d.data[o + 2] = v + 6; d.data[o + 3] = 255;
      }
    }
    g.putImageData(d, 0, 0);
    return c;
  }
  function drawMiniChunks(ctx, E, N, R, pxPerM) {
    const pad = R * 1.6, bleed = pxPerM ? 0.6 / pxPerM : 0;
    let drew = 0;
    for (const ch of chunks.values()) {
      if (ch.state !== 'ready' || !ch.H) continue;
      if (ch.x0 + ch.size < E - pad || ch.x0 > E + pad || ch.y0 + ch.size < N - pad || ch.y0 > N + pad) continue;
      if (!ch.miniCv) ch.miniCv = bakeChunkMini(ch);
      ctx.drawImage(ch.miniCv, ch.x0 - E, -((ch.y0 + ch.size) - N), ch.size + bleed, ch.size + bleed);
      drew++;
    }
    return drew;
  }

  return {
    group,
    get enabled() { return enabled; },
    get locked() { return isLocked(); },
    get lockReason() { return lockReason(); },
    get streaming() { return streaming(); },
    get active() { return streaming() && readyCount > 0; },
    get fading() { return fading; },
    get rev() { return rev; },
    drawMiniChunks,
    get stats() {
      let hi = 0, lo = 0, tot = 0;
      for (const c of chunks.values()) { if (c.state === 'empty') continue; tot++; if (c.state === 'ready') { if (c.lod > 0) lo++; else hi++; } }
      return { ready: readyCount, hi, lo, total: tot, size: S, cell, step, coarseStep };
    },
    hasPoint(E, N) {
      const ch = chunks.get(`${Math.floor(E / S)},${Math.floor(N / S)}`);
      return !!(ch && ch.state === 'ready');
    },
    chunksForMap() {
      const out = [];
      for (const c of chunks.values()) if (c.state !== 'empty') out.push({ x0: c.ix * S, y0: c.iy * S, size: S, state: c.state, lod: c.lod || 0 });
      return out;
    },
    setEnabled,
    frame,
    heightAt: heightAtChunk,
    cellVal: cellValChunk,
    onTerrainLoaded,
    onColourChange(kind) {
      if (syncLock(true)) return;
      if (streaming() && readyCount > 0) {
        for (const ch of chunks.values()) paintChunk(ch, kind);
        kick();
      }
    },
    recolorAll() {
      if (!streaming() || readyCount === 0) return;
      const kind = $('colour').value;
      for (const ch of chunks.values()) paintChunk(ch, kind);
      kick();
    },
    onDetail() { if (streaming()) onTerrainLoaded(); },
    onVex() { group.scale.y = getVex(); },
    onMPChange() { syncLock(false); },
    syncCacheBudget(mb) { if (worker) worker.postMessage({ op: 'budget', mb: workerMB(mb) }); },
    clearCache() { clearChunks(true); workerKeys.clear(); if (worker) worker.postMessage({ op: 'clear' }); },
    nudge(E, N) {
      scanGrid(true);
      const t = performance.now();
      if (t - nudgeAt > 3000) { nudgeAt = t; toast('Streaming terrain ahead…', 1200); }
    },
  };
}
