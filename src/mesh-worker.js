// Slope Walk off-thread 3D mesh + hillshade/colour texture worker (Performance Pack 1)
// Holds one active terrain grid (H, GX, GY) in worker RAM so Detail/Sun/Colour changes transfer zero input bytes.
'use strict';

const ELEV_RAMP = [[0, [38, 94, 64]], [0.25, [94, 140, 72]], [0.5, [196, 184, 112]], [0.75, [160, 110, 70]], [1, [240, 236, 230]]];
const ELEV_LUT = Array.from({ length: 256 }, (_, k) => {
  const t = k / 255;
  for (let i = 1; i < ELEV_RAMP.length; i++) if (t <= ELEV_RAMP[i][0]) {
    const [a, ca] = ELEV_RAMP[i - 1], [b, cb] = ELEV_RAMP[i], f = (t - a) / (b - a);
    return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
  }
  return ELEV_RAMP[ELEV_RAMP.length - 1][1];
});
const SLOPE_RGB = [[86, 160, 90], [214, 206, 90], [232, 150, 60], [208, 64, 52], [128, 50, 140]];
const T10 = Math.tan(10 * Math.PI / 180) ** 2;
const T20 = Math.tan(20 * Math.PI / 180) ** 2;
const T30 = Math.tan(30 * Math.PI / 180) ** 2;

let G = null;   // { gridId, nx, ny, cell, x0, y1, cx, cy, z0, zmin, zmax, H, GX, GY, HS, hsKey }

function ensureHS(sun) {
  const key = `${sun.az}|${sun.alt}|${sun.multi}`;
  if (G.hsKey === key) return;
  const { GX, GY, HS } = G, n = HS.length;
  const alt = sun.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
  const dirs = sun.multi ? [225, 270, 315, 360] : [sun.az];
  const Ls = dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
  if (Ls.length === 1) {
    const lx = Ls[0][0], ly = Ls[0][1], lz = Ls[0][2];
    for (let i = 0; i < n; i++) {
      const gx = GX[i];
      if (gx !== gx) { HS[i] = 0; continue; }
      const gy = GY[i], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const d = (-gx * lx - gy * ly + lz) * inv;
      HS[i] = d <= 0 ? 0 : d >= 1 ? 255 : (d * 255 + 0.5) | 0;
    }
  } else {
    const invN = 1 / Ls.length;
    for (let i = 0; i < n; i++) {
      const gx = GX[i];
      if (gx !== gx) { HS[i] = 0; continue; }
      const gy = GY[i], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const nx = -gx * inv, ny = -gy * inv, nz = inv;
      let v = 0;
      for (let j = 0; j < Ls.length; j++) {
        const L = Ls[j], d = nx * L[0] + ny * L[1] + nz * L[2];
        if (d > 0) v += d;
      }
      v = (v * invN - 0.35) * 1.6 + 0.35;
      HS[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
    }
  }
  G.hsKey = key;
}

function rasterizeTex(kind, sun) {
  ensureHS(sun);
  const { nx, ny, H, GX, GY, HS, zmin, zmax } = G;
  const n = nx * ny, px = new Uint8Array(n * 4);
  const span = Math.max(1e-6, zmax - zmin), invSpan255 = 255 / span;
  if (kind === 'hill') {
    for (let i = 0; i < n; i++) {
      const z = H[i], o = i * 4;
      if (z !== z) continue;
      const v = 75 + 180 * (HS[i] / 255);
      px[o] = v > 255 ? 255 : v;
      px[o + 1] = v * 0.99 > 255 ? 255 : v * 0.99;
      px[o + 2] = v * 0.96 > 255 ? 255 : v * 0.96;
      px[o + 3] = 255;
    }
  } else if (kind === 'elev') {
    for (let i = 0; i < n; i++) {
      const z = H[i], o = i * 4;
      if (z !== z) continue;
      let idx = ((z - zmin) * invSpan255) | 0;
      if (idx < 0) idx = 0; else if (idx > 255) idx = 255;
      const c = ELEV_LUT[idx], k = 0.6 + 0.55 * (HS[i] / 255);
      const r = c[0] * k, g = c[1] * k, b = c[2] * k;
      px[o] = r > 255 ? 255 : r; px[o + 1] = g > 255 ? 255 : g; px[o + 2] = b > 255 ? 255 : b; px[o + 3] = 255;
    }
  } else { // slope
    for (let i = 0; i < n; i++) {
      const z = H[i], o = i * 4;
      if (z !== z) continue;
      const gx = GX[i], gy = GY[i], g2 = gx * gx + gy * gy;
      const cls = g2 < T10 ? 0 : g2 < T20 ? 1 : g2 < T30 ? 2 : g2 < 1 ? 3 : 4;
      const c = SLOPE_RGB[cls], k = 0.7 + 0.45 * (HS[i] / 255);
      const r = c[0] * k, g = c[1] * k, b = c[2] * k;
      px[o] = r > 255 ? 255 : r; px[o + 1] = g > 255 ? 255 : g; px[o + 2] = b > 255 ? 255 : b; px[o + 3] = 255;
    }
  }
  return px;
}

function buildMeshBuffers(step) {
  const { nx, ny, cell, x0, y1, cx, cy, z0, H } = G;
  const vx = Math.floor((nx - 1) / step) + 1;
  const vy = Math.floor((ny - 1) / step) + 1;
  const vCount = vx * vy;
  const pos = new Float32Array(vCount * 3);
  const uv = new Float32Array(vCount * 2);
  const ok = new Uint8Array(vCount);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let j = 0; j < vy; j++) {
    const r = Math.min(ny - 1, j * step), rOff = r * nx;
    const pz = -(y1 - (r + 0.5) * cell - cy), vCoord = (r + 0.5) / ny;
    for (let i = 0; i < vx; i++) {
      const c = Math.min(nx - 1, i * step), k = j * vx + i;
      const z = H[rOff + c];
      const px = x0 + (c + 0.5) * cell - cx;
      const py = z === z ? z - z0 : 0;
      const o3 = k * 3;
      pos[o3] = px; pos[o3 + 1] = py; pos[o3 + 2] = pz;
      uv[k * 2] = (c + 0.5) / nx; uv[k * 2 + 1] = vCoord;
      if (z === z) {
        ok[k] = 1;
        if (px < minX) minX = px; if (px > maxX) maxX = px;
        if (py < minY) minY = py; if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
      }
    }
  }
  if (!isFinite(minX)) { minX = minY = minZ = 0; maxX = maxY = maxZ = 0; }

  const rawIdx = new Uint32Array((vx - 1) * (vy - 1) * 6);
  let n = 0;
  for (let j = 0; j < vy - 1; j++) {
    const row = j * vx;
    for (let i = 0; i < vx - 1; i++) {
      const a = row + i, b = a + 1, c = a + vx, e = c + 1;
      if (ok[a] && ok[b] && ok[c] && ok[e]) {
        rawIdx[n++] = a; rawIdx[n++] = c; rawIdx[n++] = b;
        rawIdx[n++] = b; rawIdx[n++] = c; rawIdx[n++] = e;
      }
    }
  }
  const idx = n === rawIdx.length ? rawIdx : rawIdx.slice(0, n);

  // Exact area-weighted smooth vertex normals (matches THREE.BufferGeometry.computeVertexNormals)
  const norm = new Float32Array(vCount * 3);
  for (let t = 0; t < n; t += 3) {
    const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3;
    const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
    const abx = pos[ib] - ax, aby = pos[ib + 1] - ay, abz = pos[ib + 2] - az;
    const acx = pos[ic] - ax, acy = pos[ic + 1] - ay, acz = pos[ic + 2] - az;
    const nxv = aby * acz - abz * acy;
    const nyv = abz * acx - abx * acz;
    const nzv = abx * acy - aby * acx;
    norm[ia] += nxv; norm[ia + 1] += nyv; norm[ia + 2] += nzv;
    norm[ib] += nxv; norm[ib + 1] += nyv; norm[ib + 2] += nzv;
    norm[ic] += nxv; norm[ic + 1] += nyv; norm[ic + 2] += nzv;
  }
  for (let k = 0; k < vCount * 3; k += 3) {
    const x = norm[k], y = norm[k + 1], z = norm[k + 2];
    const len = Math.hypot(x, y, z);
    if (len > 1e-8) { const inv = 1 / len; norm[k] = x * inv; norm[k + 1] = y * inv; norm[k + 2] = z * inv; }
    else { norm[k] = 0; norm[k + 1] = 1; norm[k + 2] = 0; }
  }

  // Optional coarse motion index buffer for large meshes (> 75k quads), reusing the exact same vertices
  let motionIdx = null;
  const quads = (vx - 1) * (vy - 1);
  if (quads > 75000) {
    const mStep = Math.max(2, Math.ceil(Math.sqrt(quads / 55000)));
    const mRaw = new Uint32Array(6 * Math.ceil((vx - 1) / mStep) * Math.ceil((vy - 1) / mStep));
    let mn = 0;
    for (let j = 0; j < vy - 1; j += mStep) {
      const endJ = Math.min(vy - 1, j + mStep);
      col: for (let i = 0; i < vx - 1; i += mStep) {
        const endI = Math.min(vx - 1, i + mStep);
        for (let jj = j; jj <= endJ; jj++) {
          const rOff = jj * vx;
          for (let ii = i; ii <= endI; ii++) if (!ok[rOff + ii]) continue col;
        }
        const a = j * vx + i, b = j * vx + endI, c = endJ * vx + i, e = endJ * vx + endI;
        mRaw[mn++] = a; mRaw[mn++] = c; mRaw[mn++] = b;
        mRaw[mn++] = b; mRaw[mn++] = c; mRaw[mn++] = e;
      }
    }
    if (mn > 0 && mn < n * 0.7) motionIdx = mn === mRaw.length ? mRaw : mRaw.slice(0, mn);
  }

  return { vx, vy, step, pos, uv, norm, idx, motionIdx, box: [minX, minY, minZ, maxX, maxY, maxZ] };
}

self.onmessage = e => {
  const m = e.data;
  try {
    if (m.op === 'setGrid') {
      G = {
        gridId: m.gridId, nx: m.nx, ny: m.ny, cell: m.cell,
        x0: m.x0, y1: m.y1, cx: m.cx, cy: m.cy, z0: m.z0, zmin: m.zmin, zmax: m.zmax,
        H: m.H, GX: m.GX, GY: m.GY,
        HS: new Uint8Array(m.nx * m.ny), hsKey: '',
      };
      return;
    }
    if (m.op === 'clear') { G = null; return; }
    if (!G || G.gridId !== m.gridId) {
      self.postMessage({ reqId: m.reqId, error: 'grid-mismatch' });
      return;
    }
    if (m.op === 'mesh') {
      const res = buildMeshBuffers(m.step);
      const transfers = [res.pos.buffer, res.uv.buffer, res.norm.buffer, res.idx.buffer];
      if (res.motionIdx) transfers.push(res.motionIdx.buffer);
      let rgba = null;
      if (m.texKind && m.sun) {
        rgba = rasterizeTex(m.texKind, m.sun);
        transfers.push(rgba.buffer);
      }
      self.postMessage({
        reqId: m.reqId, gridId: m.gridId,
        vx: res.vx, vy: res.vy, step: res.step,
        pos: res.pos, uv: res.uv, norm: res.norm, idx: res.idx, motionIdx: res.motionIdx, box: res.box,
        rgba, texKind: m.texKind || null, nx: G.nx, ny: G.ny,
      }, transfers);
      return;
    }
    if (m.op === 'tex') {
      const rgba = rasterizeTex(m.kind, m.sun);
      self.postMessage({ reqId: m.reqId, gridId: m.gridId, rgba, nx: G.nx, ny: G.ny }, [rgba.buffer]);
      return;
    }
  } catch (err) {
    self.postMessage({ reqId: m.reqId, error: String(err && err.message || err) });
  }
};
