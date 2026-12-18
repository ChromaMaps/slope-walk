import {readRange} from './read-range.js?v=2.5.0';
// cog-lite â€” a small reader for the Cloud Optimized GeoTIFFs that NRCan publishes (CanElevation:
// HRDEM Mosaic, MRDEM-30). Reads only what a window needs:
//   - the header and image directories (one or two 64 KB blocks),
//   - the index entries of the tiles in the window (one small range per table),
//   - the tiles themselves, with neighbouring tiles merged into one request.
// Why not geotiff.js: on 500 km NRCan tiles it read the whole tile index (about 1 million entries)
// before the first pixel, so a cold 3 km site took 30â€“50 s. This reader does the same site in a few seconds.
//
// Supports: TIFF and BigTIFF, either byte order; tiled; float32 / int16 / uint16 / int32 / uint8;
// compression none, LZW, Deflate; predictor 1, 2 and 3. Anything else throws, and the caller can fall back.

const BLOCK = 65536;
const HOST_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const T = { ImageWidth: 256, ImageLength: 257, BitsPerSample: 258, Compression: 259, Predictor: 317, TileWidth: 322, TileLength: 323,
  TileOffsets: 324, TileByteCounts: 325, SampleFormat: 339, NewSubfileType: 254, SamplesPerPixel: 277, PlanarConfiguration: 284,
  ModelPixelScale: 33550, ModelTiepoint: 33922, GdalNoData: 42113 };
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8 };

// Range request; reports bytes as they arrive through onBytes(n).
async function fetchRange(url, start, len, onBytes, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { signal:AbortSignal.timeout(20000), headers: { Range: `bytes=${start}-${start + len - 1}` } });
      return await readRange(r,start,len,{onBytes,allowEOF:!onBytes});
    } catch (err) { if (i >= tries - 1) throw err; await new Promise(res => setTimeout(res, 300 * (i + 1))); }
  }
}

// Persistent cache of header blocks and compressed tiles (Cache API), so a site seen before loads from disk.
// Keys look like https://terraform.cache/<file>/t<offset>-<length> (a path, not a #fragment: the Cache API
// ignores fragments, which once mapped every tile of a file to one entry).
// Size limit in bytes, not entries: about 40% of what the browser allows this site, between 200 MB and 2 GB.
// The least recently used entries go first. The Cache API does not record use, so a small index
// (key -> [bytes, last used]) is kept in the cache itself and written a few seconds after changes.
const CACHE_NAME = 'terraform-cog-v3', INDEX_KEY = 'https://terraform.cache/__index';
const MB = 1048576;
let cacheP = null, indexP = null, budget = 500 * MB, flushT = 0, trimming = false;
function store() {
  return cacheP ??= (typeof caches !== 'undefined'
    ? Promise.all(['terraform-cog-v1', 'terraform-cog-v2'].map(n => caches.delete(n).catch(() => {}))).then(() => caches.open(CACHE_NAME)).catch(() => null)
    : Promise.resolve(null));
}
function index() {
  return indexP ??= (async () => {
    const c = await store(); if (!c) return null;
    try { const q = await navigator.storage?.estimate?.(); if (q?.quota) budget = Math.min(2048 * MB, Math.max(200 * MB, q.quota * 0.4)); } catch {}
    const r = await c.match(INDEX_KEY).catch(() => null);
    const m = new Map(r ? await r.json().catch(() => []) : []);
    if (!r) {                                                        // index lost: rebuild from the keys, sizes from the tags
      for (const k of await c.keys()) { if (k.url === INDEX_KEY) continue; const t = /\/(?:t\d+-(\d+)|b\d+)$/.exec(k.url); if (t) m.set(k.url, [t[1] ? +t[1] : BLOCK, 0]); }
    }
    return m;
  })();
}
function flushSoon() {
  clearTimeout(flushT);
  flushT = setTimeout(async () => { const c = await store(), m = await index(); if (c && m) c.put(INDEX_KEY, new Response(JSON.stringify([...m]))).catch(() => {}); }, 3000);
}
async function trim() {
  if (trimming) return; trimming = true;
  try {
    const c = await store(), m = await index(); if (!c || !m) return;
    let total = 0; for (const [, v] of m) total += v[0];
    if (total <= budget) return;
    const old = [...m].sort((a, b) => a[1][1] - b[1][1]);
    for (const [k, v] of old) { if (total <= budget * 0.85) break; await c.delete(k).catch(() => {}); m.delete(k); total -= v[0]; }
    flushSoon();
  } finally { trimming = false; }
}
const keyOf = (url, tag) => `https://terraform.cache/${encodeURIComponent(url)}/${tag}`;
async function cacheGet(url, tag, expect) {
  const c = await store(); if (!c) return null;
  const key = keyOf(url, tag), r = await c.match(key); if (!r) return null;
  const b = new Uint8Array(await r.arrayBuffer());
  if (expect != null && b.length !== expect) return null;          // never trust a cached entry of the wrong size
  const m = await index(); if (m) { m.set(key, [b.length, Date.now()]); flushSoon(); }
  return b;
}
async function cachePut(url, tag, bytes) {
  const c = await store(); if (!c) return;
  const key = keyOf(url, tag);
  try { await c.put(key, new Response(bytes)); } catch { trim(); return; }   // over quota: make room for next time
  const m = await index(); if (!m) return;
  m.set(key, [bytes.length, Date.now()]); flushSoon();
  if (m.size % 25 === 0) trim();
}
// { bytes, entries, budget } of the tile cache.
export async function cacheStats() {
  const m = await index(); if (!m) return { bytes: 0, entries: 0, budget: 0 };
  let bytes = 0; for (const [, v] of m) bytes += v[0];
  return { bytes, entries: m.size, budget };
}
// For tests: put/get through the cache, and a smaller limit.
export const _cache = { put: cachePut, get: cacheGet, setBudget: b => { budget = b; }, index, trim };
export async function clearCache() {
  clearTimeout(flushT);
  if (typeof caches !== 'undefined') await caches.delete(CACHE_NAME);
  cacheP = null; indexP = null;
}

export class Cog {
  constructor(url) { this.url = url; this.blocks = new Map(); this.pending = new Map(); }

  // Bytes [off, off + len) from cached 64 KB blocks (header, directories and tile index tables).
  async bytes(off, len) {
    const b0 = Math.floor(off / BLOCK), b1 = Math.floor((off + len - 1) / BLOCK);
    const missing = []; for (let b = b0; b <= b1; b++) if (!this.blocks.has(b)) missing.push(b);
    // fetch runs of consecutive missing blocks in one request
    for (let i = 0; i < missing.length;) {
      let j = i; while (j + 1 < missing.length && missing[j + 1] === missing[j] + 1) j++;
      const s = missing[i], n = missing[j] - s + 1;
      const p = (async () => {
        const cached = await Promise.all(Array.from({ length: n }, (_, k) => cacheGet(this.url, `b${s + k}`, BLOCK)));
        if (cached.every(Boolean)) return cached;
        const a = new Uint8Array(await fetchRange(this.url, s * BLOCK, n * BLOCK));
        const parts = Array.from({ length: n }, (_, k) => a.subarray(k * BLOCK, (k + 1) * BLOCK));
        parts.forEach((b, k) => { if (b.length === BLOCK) cachePut(this.url, `b${s + k}`, b.slice()); });
        return parts;
      })();
      for (let k = 0; k < n; k++) this.blocks.set(s + k, p.then(a => a[k]));
      i = j + 1;
    }
    const parts = await Promise.all(Array.from({ length: b1 - b0 + 1 }, (_, k) => this.blocks.get(b0 + k)));
    const out = new Uint8Array(len); let w = 0;
    for (let k = 0; k < parts.length; k++) {
      const a = parts[k], from = k === 0 ? off - b0 * BLOCK : 0, to = Math.min(a.length, from + (len - w));
      out.set(a.subarray(from, to), w); w += to - from;
    }
    if (w < len) throw new Error('Read past the end of the file');
    return new DataView(out.buffer);
  }

  static async open(url) {
    const c = new Cog(url);
    const h = await c.bytes(0, 16);
    const le = h.getUint16(0) === 0x4949; c.le = le;
    const magic = h.getUint16(2, le);
    c.big = magic === 43; if (magic !== 42 && magic !== 43) throw new Error('Not a TIFF file');
    let ifd = c.big ? c.u64(h, 8) : h.getUint32(4, le);
    c.images = [];
    while (ifd) {
      const { tags, next } = await c.readIfd(ifd);
      ifd = next;
      const sub = tags[T.NewSubfileType]?.value ?? 0;
      if (sub & 4) continue;                                           // transparency masks
      c.images.push(tags);
    }
    if (!c.images.length) throw new Error('No images in file');
    const base = c.images[0];
    const scale = await c.values(base[T.ModelPixelScale]), tie = await c.values(base[T.ModelTiepoint]);
    c.res = scale[0]; c.ox = tie[3] - tie[0] * scale[0]; c.oy = tie[4] + tie[1] * scale[1];
    c.width = base[T.ImageWidth].value;
    const nd = base[T.GdalNoData] ? new TextDecoder().decode(new Uint8Array((await c.raw(base[T.GdalNoData])).buffer)).replace(/\0/g, '').trim() : '';
    c.nodata = nd === '' ? null : Number(nd);
    // EPSG code from the GeoKey directory (ProjectedCSTypeGeoKey 3072, else GeographicTypeGeoKey 2048), when given.
    if (base[34735]) {
      const gk = await c.values(base[34735]);
      for (let i = 4; i + 3 < gk.length; i += 4) if ((gk[i] === 3072 || gk[i] === 2048) && gk[i + 1] === 0 && gk[i + 3] > 1000 && gk[i + 3] < 32767) { c.epsg = gk[i + 3]; if (gk[i] === 3072) break; }
    }
    c.levels = c.images.map(t => ({ tags: t, w: t[T.ImageWidth].value, h: t[T.ImageLength].value, tw: t[T.TileWidth]?.value, th: t[T.TileLength]?.value }))
      .filter(l => l.tw).map(l => ({ ...l, res: c.res * c.width / l.w }));
    for (const l of c.levels) {
      const t = l.tags;
      l.comp = t[T.Compression]?.value ?? 1; l.pred = t[T.Predictor]?.value ?? 1;
      l.bps = (await c.values(t[T.BitsPerSample]))[0]; l.sf = t[T.SampleFormat] ? (await c.values(t[T.SampleFormat]))[0] : 1;
      l.spp = t[T.SamplesPerPixel]?.value ?? 1;
      if (l.spp !== 1) throw new Error('Only single-band files are supported');
      if (![1, 5, 8, 32946].includes(l.comp)) throw new Error(`Compression ${l.comp} not supported`);
      l.across = Math.ceil(l.w / l.tw);
    }
    return c;
  }

  u64(dv, o) { const lo = dv.getUint32(o + (this.le ? 0 : 4), this.le), hi = dv.getUint32(o + (this.le ? 4 : 0), this.le); return hi * 4294967296 + lo; }

  async readIfd(off) {
    const big = this.big, le = this.le;
    const head = await this.bytes(off, big ? 8 : 2);
    const n = big ? this.u64(head, 0) : head.getUint16(0, le);
    const esz = big ? 20 : 12, body = await this.bytes(off + (big ? 8 : 2), n * esz + (big ? 8 : 4));
    const tags = {};
    for (let i = 0; i < n; i++) {
      const o = i * esz, tag = body.getUint16(o, le), type = body.getUint16(o + 2, le);
      const count = big ? this.u64(body, o + 4) : body.getUint32(o + 4, le);
      const size = (TYPE_SIZE[type] || 1) * count, inline = size <= (big ? 8 : 4), vo = o + (big ? 12 : 8);
      const e = { type, count, inline, offset: inline ? null : (big ? this.u64(body, vo) : body.getUint32(vo, le)) };
      if (inline) e.inlineBytes = new Uint8Array(body.buffer, body.byteOffset + vo, big ? 8 : 4).slice();
      if (count === 1 && inline) e.value = this.num(new DataView(e.inlineBytes.buffer), 0, type);
      tags[tag] = e;
    }
    const next = big ? this.u64(body, n * esz) : body.getUint32(n * esz, le);
    return { tags, next };
  }

  num(dv, o, type) {
    const le = this.le;
    switch (type) {
      case 1: case 2: case 7: return dv.getUint8(o); case 6: return dv.getInt8(o);
      case 3: return dv.getUint16(o, le); case 8: return dv.getInt16(o, le);
      case 4: return dv.getUint32(o, le); case 9: return dv.getInt32(o, le);
      case 11: return dv.getFloat32(o, le); case 12: return dv.getFloat64(o, le);
      case 16: case 18: return this.u64(dv, o); case 17: return this.u64(dv, o);
      case 5: return dv.getUint32(o, le) / dv.getUint32(o + 4, le);
      default: return dv.getUint8(o);
    }
  }
  async raw(e) { return e.inline ? new DataView(e.inlineBytes.buffer) : this.bytes(e.offset, (TYPE_SIZE[e.type] || 1) * e.count); }
  async values(e) {
    if (!e) return [];
    const dv = await this.raw(e), sz = TYPE_SIZE[e.type] || 1, out = new Array(e.count);
    for (let i = 0; i < e.count; i++) out[i] = this.num(dv, i * sz, e.type);
    return out;
  }
  // Entries [first, first + n) of an index table (TileOffsets / TileByteCounts).
  async entries(e, first, n) {
    if (e.inline) return (await this.values(e)).slice(first, first + n);
    const sz = TYPE_SIZE[e.type], dv = await this.bytes(e.offset + first * sz, n * sz), out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = this.num(dv, i * sz, e.type);
    return out;
  }

  // Coarsest level whose resolution is still at least as fine as `cell` metres.
  pick(cell) { let best = this.levels[0]; for (const l of this.levels) if (l.res <= cell * 1.01 && l.res > best.res) best = l; return best; }

  // Read pixel window [x0, x1) Ã— [y0, y1) of a level as Float32Array (nodata as NaN).
  async read(l, x0, y0, x1, y1, { onBytes, onTotal } = {}) {
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(l.w, x1); y1 = Math.min(l.h, y1);
    const W = x1 - x0, H = y1 - y0, out = new Float32Array(Math.max(0, W * H)).fill(NaN);
    if (W <= 0 || H <= 0) return { data: out, w: 0, h: 0 };
    const tx0 = Math.floor(x0 / l.tw), tx1 = Math.floor((x1 - 1) / l.tw), ty0 = Math.floor(y0 / l.th), ty1 = Math.floor((y1 - 1) / l.th);
    if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 4096) throw new Error('Window too large');
    const first = ty0 * l.across + tx0, n = (ty1 - ty0) * l.across + (tx1 - tx0) + 1;
    const [offs, cnts] = await Promise.all([this.entries(l.tags[T.TileOffsets], first, n), this.entries(l.tags[T.TileByteCounts], first, n)]);
    const tiles = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      const k = (ty - ty0) * l.across + (tx - tx0);
      if (cnts[k] > 0 && cnts[k] < 64 * 1048576) tiles.push({ tx, ty, off: offs[k], len: cnts[k] });
    }
    // Tiles already on disk; the rest are fetched, with neighbours merged into requests of up to 4 MB
    // (gap up to 256 KB): several mid-size requests ride out a slow one better than one big one.
    const hits = await Promise.all(tiles.map(t => cacheGet(this.url, `t${t.off}-${t.len}`, t.len)));
    const todo = [], waits = [];
    tiles.forEach((t, i) => {
      if (hits[i]) t.bytes = hits[i];
      else if (this.pending.has(t.off)) waits.push(this.pending.get(t.off).then(b => { t.bytes = b; }));   // another read is fetching it
      else todo.push(t);
    });
    onTotal?.(todo.reduce((a, t) => a + t.len, 0), tiles.reduce((a, t) => a + t.len, 0));
    todo.sort((a, b) => a.off - b.off);
    const runs = [];
    for (const t of todo) {
      const r = runs[runs.length - 1];
      if (r && t.off - (r.end) <= 262144 && t.off + t.len - r.start <= 4 * 1048576) { r.end = Math.max(r.end, t.off + t.len); r.tiles.push(t); }
      else runs.push({ start: t.off, end: t.off + t.len, tiles: [t] });
    }
    for (const r of runs) {
      r.data = fetchRange(this.url, r.start, r.end - r.start, onBytes).then(b => new Uint8Array(b));
      for (const t of r.tiles) {
        const p = r.data.then(buf => buf.subarray(t.off - r.start, t.off - r.start + t.len));
        this.pending.set(t.off, p); p.finally(() => this.pending.delete(t.off)).catch(() => {});
      }
    }
    await Promise.all(waits);
    const le = this.le, bpp = l.bps / 8;
    // Big windows decode on a pool of helper threads; small ones here (a message costs more than a tile or two).
    const usePool = tiles.length >= 6;
    const decodeInto = async (t, src) => {
        const job = { src, comp: l.comp, size: l.tw * l.th * bpp, pred: l.pred, tw: l.tw, th: l.th, bpp, le };
        const px = usePool ? await decodePooled(job) : await decodeTile(job);
        const ax = t.tx * l.tw, ay = t.ty * l.th, nd = this.nodata;
        const sx0 = Math.max(x0, ax), sx1 = Math.min(x1, ax + l.tw), sy0 = Math.max(y0, ay), sy1 = Math.min(y1, ay + l.th);
        if (l.sf === 3 && l.bps === 32 && le === HOST_LE && px.byteOffset % 4 === 0) {   // float32 in host order: read in place
          const f32 = new Float32Array(px.buffer, px.byteOffset, l.tw * l.th);
          for (let y = sy0; y < sy1; y++) {
            const row = (y - ay) * l.tw - ax, o = (y - y0) * W - x0;
            for (let x = sx0; x < sx1; x++) { const v = f32[row + x]; out[o + x] = v === nd || v < -1e30 || v !== v ? NaN : v; }
          }
          return;
        }
        const dv = new DataView(px.buffer, px.byteOffset, px.byteLength);
        const get = sampler(dv, l.bps, l.sf, le);
        for (let y = sy0; y < sy1; y++) {
          const row = (y - ay) * l.tw, o = (y - y0) * W - x0;
          for (let x = sx0; x < sx1; x++) {
            const v = get((row + x - ax) * bpp);
            out[o + x] = v === this.nodata || v < -1e30 || Number.isNaN(v) ? NaN : v;
          }
        }
    };
    await Promise.all([
      ...tiles.filter(t => t.bytes).map(t => decodeInto(t, t.bytes)),
      ...runs.map(async r => {
        const buf = await r.data;
        await Promise.all(r.tiles.map(t => {
          const src = buf.subarray(t.off - r.start, t.off - r.start + t.len);
          cachePut(this.url, `t${t.off}-${t.len}`, src.slice());
          return decodeInto(t, src);
        }));
      }),
    ]);
    return { data: out, w: W, h: H };
  }
}

function sampler(dv, bps, sf, le) {
  if (sf === 3 && bps === 32) return o => dv.getFloat32(o, le);
  if (sf === 3 && bps === 64) return o => dv.getFloat64(o, le);
  if (bps === 16) return sf === 2 ? o => dv.getInt16(o, le) : o => dv.getUint16(o, le);
  if (bps === 32) return sf === 2 ? o => dv.getInt32(o, le) : o => dv.getUint32(o, le);
  if (bps === 8) return sf === 2 ? o => dv.getInt8(o) : o => dv.getUint8(o);
  throw new Error(`${bps}-bit samples not supported`);
}

// One tile: decompress and undo the predictor. Bytes in the file's order. Used here and by decode-worker.js.
export async function decodeTile({ src, comp, size, pred, tw, th, bpp, le }) {
  let px = await decompress(src, comp, size);
  if (pred === 2) undoHorizontal(px, tw, th, bpp, le);
  if (pred === 3) px = undoFloat(px, tw, th, bpp, le);
  return px;
}

// Pool of decode threads (decode-worker.js): up to 4, one fewer than the device's cores. Where a thread
// cannot be made (no nested workers, one core) or fails, tiles decode on this thread.
let pool = null;
function getPool() {
  if (pool !== null) return pool;
  try {
    const n = Math.min(4, (globalThis.navigator?.hardwareConcurrency || 2) - 1);
    if (typeof Worker === 'undefined' || n < 2) return pool = false;
    const url = new URL('./decode-worker.js?v=2.5.0', import.meta.url);
    const active=pool = { ws: [], next: 0, jobs: new Map(), id: 0 };
    for (let i = 0; i < n; i++) {
      const w = new Worker(url, { type: 'module' });
      w.onmessage = ({ data }) => { const j = active.jobs.get(data.id); if (!j) return; active.jobs.delete(data.id); data.ok ? j.resolve(data.px) : j.reject(new Error(data.error)); };
      w.onerror=w.onmessageerror=e=>{
        e.preventDefault?.();
        if(pool!==active) return;
        active.ws.forEach(worker=>worker.terminate());
        pool=false;
        for(const job of active.jobs.values()) job.reject(new Error('Decode thread failed'));
        active.jobs.clear();
      };
      pool.ws.push(w);
    }
  } catch { pool?.ws?.forEach(w=>w.terminate()); pool = false; }
  return pool;
}
async function decodePooled(job) {
  const P = getPool();
  if (!P) return decodeTile(job);
  try {
    const src = job.src.slice();                                    // own copy, transferred to the thread
    return await new Promise((resolve, reject) => {
      const id = ++P.id; P.jobs.set(id, { resolve, reject });
      try { P.ws[P.next++ % P.ws.length].postMessage({ id, job: { ...job, src } }, [src.buffer]); }
      catch(err) { P.jobs.delete(id); reject(err); }
    });
  } catch { return decodeTile(job); }
}

async function decompress(src, comp, size) {
  if (comp === 1) return src.slice();
  if (comp === 5) return lzw(src, size);
  // Deflate (zlib stream)
  const ds = new DecompressionStream('deflate');
  const out = new Uint8Array(await new Response(new Blob([src]).stream().pipeThrough(ds)).arrayBuffer());
  return out;
}

// TIFF LZW: codes of 9â€“12 bits, most significant bit first, code width grows one code early.
export function lzw(input, outSize) {
  const out = new Uint8Array(outSize);
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), len = new Int32Array(4096);
  for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; len[i] = 1; }
  const nbits = input.length * 8;
  let bit = 0, width = 9, next = 258, old = -1, op = 0;
  const emit = code => {
    const L = len[code];
    if (op + L <= outSize) { let p = op + L - 1, c = code; while (c >= 0) { out[p--] = suffix[c]; c = prefix[c]; } op += L; }
    else { const tmp = new Uint8Array(L); let p = L - 1, c = code; while (c >= 0) { tmp[p--] = suffix[c]; c = prefix[c]; } out.set(tmp.subarray(0, outSize - op), op); op = outSize; }
  };
  while (op < outSize && bit + width <= nbits) {
    const byte = bit >>> 3, chunk = (input[byte] << 16) | ((input[byte + 1] || 0) << 8) | (input[byte + 2] || 0);
    const code = (chunk >>> (24 - (bit & 7) - width)) & ((1 << width) - 1);
    bit += width;
    if (code === 257) break;
    if (code === 256) { width = 9; next = 258; old = -1; continue; }
    if (old === -1) { emit(code); old = code; continue; }
    if (code < next) {
      emit(code);
      if (next < 4096) { prefix[next] = old; suffix[next] = first[code]; first[next] = first[old]; len[next] = len[old] + 1; next++; }
    } else {
      if (next < 4096) { prefix[next] = old; suffix[next] = first[old]; first[next] = first[old]; len[next] = len[old] + 1; next++; }
      emit(next - 1);
    }
    old = code;
    if (next >= (1 << width) - 1 && width < 12) width++;
  }
  return out;
}

function undoHorizontal(px, w, h, bpp, le) {
  const dv = new DataView(px.buffer, px.byteOffset, px.byteLength);
  for (let y = 0; y < h; y++) for (let x = 1; x < w; x++) {
    const o = (y * w + x) * bpp, p = o - bpp;
    if (bpp === 1) px[o] = (px[o] + px[p]) & 255;
    else if (bpp === 2) dv.setUint16(o, (dv.getUint16(o, le) + dv.getUint16(p, le)) & 65535, le);
    else if (bpp === 4) dv.setUint32(o, (dv.getUint32(o, le) + dv.getUint32(p, le)) >>> 0, le);
  }
}

// Predictor 3: bytes of each row are split by significance and differenced; undo both steps.
function undoFloat(px, w, h, bpp, le) {
  const out = new Uint8Array(px.length), row = w * bpp;
  for (let y = 0; y < h; y++) {
    const o = y * row;
    for (let i = 1; i < row; i++) px[o + i] = (px[o + i] + px[o + i - 1]) & 255;
    for (let x = 0; x < w; x++) for (let b = 0; b < bpp; b++)
      out[o + x * bpp + (le ? bpp - 1 - b : b)] = px[o + b * w + x];
  }
  return out;
}
