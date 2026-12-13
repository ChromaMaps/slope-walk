// ======================================================================
//  2D LiDAR Map Suite (src/lidar2d.js)
//  Exports createLidar2D(ctx) -> { LMAP, PROF2D, BOX2D, MEAS2D }
//    - LMAP:   2D LiDAR canvas overlay on Leaflet (hillshade, slope, change, blend, hover readout, GIS scale bar)
//    - PROF2D: Works-anywhere 2D cross-section profile (Elevation + Before/After Δz strip)
//    - BOX2D:  Drag-to-draw custom rectangular area loader on 2D LiDAR
//    - MEAS2D: 2D multi-point distance, bearing, elevation & slope-grade ruler
// ======================================================================
export function createLidar2D(ctx) {
  const {
    $, map, L, PHONE, utm, ll, tilesIn, makeTexture, tick, esc, toggleBig,
    flyToLL, covLayer, drawMini, heightAt, cellVal, loadArea, applyColour,
    toast, PIN, PHOTOS, CHG, MAP2D, getT, getINDEX, getLoading, getSITES,
  } = ctx;

  let PROF2D, BOX2D, MEAS2D, HOTSPOTS;

  // ---- LMAP: LiDAR layer on Leaflet (exact view sync with satellite + full-map Hillshade/Slope + Sat blend + Analyze View) ----
  const LMAP = (() => {
    let on = false, loaded = null, building = false, dirty = false, gatherGen = 0, pane = null, cv = null, gctx = null, phL = null, phFor = null, zooming = false, idxFor = null, shrinkT = 0;
    let paintOrigin = null, paintOriginLL = null, paintZoom = null;
    const PAD = PHONE ? 96 : 192;
    let alpha = 1;
    try { const a0 = parseFloat(localStorage.getItem('sw.lidAlpha')); if (isFinite(a0)) alpha = Math.max(0.15, Math.min(1, a0)); } catch (e) {}
    const srcs = new Map(), SRCS_MAX = PHONE ? 120 : 600;
    const cornersOf = (x0, y0, x1, y1) => ({ nw: ll(x0, y1), ne: ll(x1, y1), sw: ll(x0, y0), se: ll(x1, y0) });
    function freeLoaded() {
      if (loaded && loaded.cv) { loaded.cv.width = 0; loaded.cv.height = 0; }
      loaded = null;
    }
    function freeSrcChg(s) {
      if (s && s.chg && s.chg.cv) { s.chg.cv.width = 0; s.chg.cv.height = 0; s.chg.cv = null; }
    }
    function clearSrcs() {
      for (const s of srcs.values()) freeSrcChg(s);
      srcs.clear();
    }
    function putSrc(t, rec) {
      const prev = srcs.get(t);
      if (prev) srcs.delete(t);
      const entry = { r: rec, chg: prev && prev.chg ? prev.chg : null, ...cornersOf(t.x0, t.y0, t.x1, t.y1) };
      srcs.set(t, entry);
      while (srcs.size > SRCS_MAX) {
        const oldestKey = srcs.keys().next().value;
        freeSrcChg(srcs.get(oldestKey));
        srcs.delete(oldestKey);
      }
      return entry;
    }
    function syncAlpha() {
      if (!cv) return;
      cv.style.opacity = on ? String(alpha) : '0';
      document.body.classList.toggle('lidarBlend', on && alpha < 0.99);
    }
    function setAlpha(v) {
      alpha = Math.max(0.15, Math.min(1, +v || 1));
      try { localStorage.setItem('sw.lidAlpha', String(alpha)); } catch (e) {}
      syncAlpha();
    }
    async function analyzeView() {
      if (!getINDEX()) { toast('Open your LiDAR folder first.', 1600); return; }
      if (getLoading && getLoading()) return;
      if (!CHG.files || !CHG.files.length) {
        $('colour').value = 'chg';
        toast('Choose a comparison LiDAR folder to analyze this view', 3200);
        CHG.pick('dir');
        return;
      }
      const vb = map.getBounds();
      const cs = [vb.getNorthWest(), vb.getNorthEast(), vb.getSouthWest(), vb.getSouthEast()].map(q => utm(q.lat, q.lng));
      const xs = cs.map(q => q[0]), ys = cs.map(q => q[1]);
      let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const E = (x0 + x1) / 2, N = (y0 + y1) / 2;
      const MAX_SPAN = 3000;
      let clamped = false;
      if (x1 - x0 > MAX_SPAN) { x0 = E - MAX_SPAN / 2; x1 = E + MAX_SPAN / 2; clamped = true; }
      if (y1 - y0 > MAX_SPAN) { y0 = N - MAX_SPAN / 2; y1 = N + MAX_SPAN / 2; clamped = true; }
      const win = [x0, y0, x1, y1];
      if (!tilesIn(x0, y0, x1, y1).length) { toast('No LiDAR covers the current view', 1800); return; }
      if (clamped) toast('Zoomed out — analyzing central 3 × 3 km of view', 2200);
      if (PROF2D) PROF2D.cancel();
      if (BOX2D) BOX2D.cancel();
      if (PIN) PIN.hide();
      $('colour').value = 'chg';
      const ok = await loadArea(E, N, Math.max(x1 - x0, y1 - y0) / 2, false, null, win, { fast2D: true });
      if (!ok) return;
      await applyColour('chg');
      if (on) { freeLoaded(); gather(); drawMini(); }
    }

    // Works-anywhere 2D DEM sampler: high-res loaded T when inside it, otherwise bilinearly interpolated cached overview DEM
    function sampleAt(E, N) {
      const T = getT();
      if (T && E >= T.x0 && E <= T.x1 && N >= T.y0 && N <= T.y1) {
        const z = heightAt(E, N);
        if (isFinite(z)) {
          const gx = cellVal(T.GX, E, N), gy = cellVal(T.GY, E, N);
          const slope = isFinite(gx) && isFinite(gy) ? Math.atan(Math.hypot(gx, gy)) * 57.29578 : NaN;
          const aspect = isFinite(gx) && isFinite(gy) && slope > 0.5 ? (Math.atan2(-gx, -gy) * 180 / Math.PI + 360) % 360 : NaN;
          return { z, slope, aspect, hiRes: true };
        }
      }
      if (!srcs.size || !getINDEX()) return null;
      const cand = tilesIn(E, N, E, N);
      for (const t of cand) {
        const hit = srcs.get(t);
        if (!hit || !hit.r || !hit.r.d) continue;
        const { d, sw, sh, cx, cy, ok } = hit.r;
        const u = ((E - t.x0) / Math.max(1e-6, t.x1 - t.x0)) * sw - 0.5;
        const v = ((t.y1 - N) / Math.max(1e-6, t.y1 - t.y0)) * sh - 0.5;
        const c0 = Math.max(0, Math.min(sw - 1, Math.floor(u)));
        const r0 = Math.max(0, Math.min(sh - 1, Math.floor(v)));
        const c1 = Math.min(sw - 1, c0 + 1), r1 = Math.min(sh - 1, r0 + 1);
        const fx = Math.max(0, Math.min(1, u - c0)), fy = Math.max(0, Math.min(1, v - r0));
        const z00 = d[r0 * sw + c0], z10 = d[r0 * sw + c1], z01 = d[r1 * sw + c0], z11 = d[r1 * sw + c1];
        let z = NaN;
        if (ok(z00) && ok(z10) && ok(z01) && ok(z11)) {
          z = (z00 * (1 - fx) + z10 * fx) * (1 - fy) + (z01 * (1 - fx) + z11 * fx) * fy;
        } else {
          const near = d[Math.round(Math.max(0, Math.min(sh - 1, v))) * sw + Math.round(Math.max(0, Math.min(sw - 1, u)))];
          if (ok(near)) z = near;
        }
        if (!isFinite(z)) continue;
        const cr = Math.max(0, Math.min(sh - 1, Math.round(v))), cc = Math.max(0, Math.min(sw - 1, Math.round(u)));
        const val = (cc2, rr2) => {
          const x = d[Math.max(0, Math.min(sh - 1, rr2)) * sw + Math.max(0, Math.min(sw - 1, cc2))];
          return ok(x) ? x : z;
        };
        const dx = (val(cc + 1, cr) - val(cc - 1, cr)) / (2 * cx);
        const dy = (val(cc, cr - 1) - val(cc, cr + 1)) / (2 * cy);
        const slope = Math.atan(Math.hypot(dx, dy)) * 57.29578;
        const aspect = slope > 0.5 ? (Math.atan2(-dx, -dy) * 180 / Math.PI + 360) % 360 : NaN;
        let ovChg = NaN;
        if (hit.chg && hit.chg.diff && $('colour').value === 'chg') {
          const rawD = hit.chg.diff[cr * sw + cc];
          if (rawD === rawD) ovChg = (rawD - (CHG.align ? hit.chg.med : 0)) * (CHG.sign || 1);
        }
        return { z, slope, aspect, hiRes: false, ovChg };
      }
      return null;
    }

    // Dynamic GIS metric scale bar + North arrow (bottom-left on full-screen 2D map)
    const scaleEl = document.createElement('div');
    scaleEl.id = 'lidScale';
    scaleEl.innerHTML = '<span class="scN"><i></i>N</span><span class="scBar" id="lidScBar"></span><span id="lidScLbl">100 m</span>';
    document.body.appendChild(scaleEl);
    const NICE_M = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
    function updateScale() {
      if (!document.body.classList.contains('bigmap')) return;
      const sz = map.getSize();
      if (!sz || sz.x < 60 || sz.y < 60) return;
      const y = sz.y * 0.5, p1 = map.containerPointToLatLng([sz.x * 0.5, y]), p2 = map.containerPointToLatLng([sz.x * 0.5 + 100, y]);
      const mPer100 = map.distance(p1, p2);
      if (!isFinite(mPer100) || mPer100 <= 0) return;
      const mpp = mPer100 / 100;
      let best = NICE_M[NICE_M.length - 1];
      for (const m of NICE_M) { if (m / mpp >= 56 && m / mpp <= 145) { best = m; break; } if (m / mpp > 145) { best = m; break; } }
      const px = Math.max(24, Math.min(160, Math.round(best / mpp)));
      const bEl = $('lidScBar'), lEl = $('lidScLbl');
      if (bEl) bEl.style.width = px + 'px';
      if (lEl) lEl.textContent = best >= 1000 ? `${best / 1000} km` : `${best} m`;
    }
    map.on('zoomend moveend resize', updateScale);

    // Live 2D LiDAR hover readout (works across entire folder using high-res T or cached overview DEM)
    const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    let lastHover = 0;
    map.on('mousemove', e => {
      if (!on || !document.body.classList.contains('bigmap')) return;
      const now = performance.now();
      if (now - lastHover < 65) return;
      lastHover = now;
      const [E, N] = utm(e.latlng.lat, e.latlng.lng);
      const s = sampleAt(E, N);
      const rt = $('readTitle'), rs = $('rSlope'), rr = $('rRest'), rm = $('rMore');
      if (!rt || !rs || !rr || !rm) return;
      if (!s) {
        rt.textContent = '2D LiDAR';
        rs.textContent = '–';
        rr.innerHTML = `E ${E.toFixed(1)} · N ${N.toFixed(1)}`;
        rm.innerHTML = '';
        return;
      }
      rt.textContent = s.hiRes ? '2D LiDAR' : '2D LiDAR (~)';
      rs.textContent = isFinite(s.slope) ? `${s.slope.toFixed(1)}°` : '–';
      const dc = s.hiRes && CHG && CHG.at ? CHG.at(E, N) : (isFinite(s.ovChg) ? s.ovChg : NaN);
      const chgTxt = isFinite(dc) ? ` · ${s.hiRes ? '' : '~'}Δ <b style="color:${dc < 0 ? '#8fb4ff' : '#ff8a7a'}">${dc >= 0 ? '+' : '−'}${Math.abs(dc).toFixed(s.hiRes ? 2 : 1)} m</b>` : '';
      rr.innerHTML = `Elev ${s.hiRes ? '' : '~'}${s.z.toFixed(s.hiRes ? 2 : 1)} m${chgTxt}<br>E ${E.toFixed(1)} · N ${N.toFixed(1)}`;
      const asp = isFinite(s.aspect) ? `Faces ${DIRS[Math.round(s.aspect / 45) % 8]} (${s.aspect.toFixed(0)}°)` : '';
      rm.innerHTML = [asp, s.hiRes ? 'High-res DEM' : 'Overview DEM'].filter(Boolean).join('<br>');
    });
    function mount() {
      if (pane) return;
      pane = map.createPane('lidarPane'); pane.style.zIndex = 250; pane.style.pointerEvents = 'none';
      cv = document.createElement('canvas'); cv.id = 'lmapCv'; cv.className = 'leaflet-zoom-animated'; cv.style.cssText = 'position:absolute;opacity:0;transition:opacity .25s'; pane.appendChild(cv); gctx = cv.getContext('2d');
      map.on('zoomanim', e => {
        if (!on) return;
        zooming = true;
        const sc = map.getZoomScale(e.zoom, paintZoom != null ? paintZoom : map.getZoom());
        const off = map._latLngToNewLayerPoint(paintOriginLL || map.containerPointToLatLng([-PAD, -PAD]), e.zoom, e.center);
        L.DomUtil.setTransform(cv, off, sc);
      });
      map.on('zoomend', () => { zooming = false; redraw(); if (on) covVis(); });
      // Zero-redraw smooth panning: Leaflet GPU-translates lidarPane during drag; only re-composite if panned near overscan edge
      map.on('move', () => {
        if (!on || zooming) return;
        if (!paintOrigin || map.getZoom() !== paintZoom) { redraw(); return; }
        const cur = map.containerPointToLayerPoint([0, 0]);
        if (Math.abs((cur.x - PAD) - paintOrigin.x) > PAD - 24 || Math.abs((cur.y - PAD) - paintOrigin.y) > PAD - 24) redraw();
      });
      map.on('resize viewreset', () => { if (!zooming) redraw(); });
      map.on('moveend', () => { if (!on) return; redraw(); gatherGen++; if (building) dirty = true; else gather(); });
    }
    async function gather() {
      const INDEX = getINDEX(), T = getT();
      if (!INDEX || building) return; building = true;
      const myGen = ++gatherGen;
      if (idxFor !== INDEX) { clearSrcs(); idxFor = INDEX; }
      try {
        const kind = $('colour').value === 'img' ? 'hill' : $('colour').value, key = T ? T.x0 + ',' + T.y0 + ',' + T.x1 + ',' + T.y1 + ',' + kind + ',' + (kind === 'chg' ? CHG.opacity + ',' : '') + (T.CH ? CHG.view() && T.CH.vk : '') : '';
        if (!T) freeLoaded();
        else if (!loaded || loaded.key !== key) {
          freeLoaded();
          let tx; try { tx = makeTexture(kind); } catch (e) { console.warn('lidar map colour', kind, e); tx = makeTexture('hill'); }
          loaded = { key, cv: tx.image, ...cornersOf(T.x0, T.y0, T.x1, T.y1) };
          tx.dispose();
        }
        const wantSlope = kind === 'slope' && typeof MAP2D.ovPreShadeSlope === 'function';
        const wantChg = kind === 'chg' && CHG && CHG.files && CHG.files.length > 0 && typeof MAP2D.ovChange === 'function';
        const chgStyleKey = wantChg ? `${CHG.sign}|${CHG.lim}|${CHG.style}|${CHG.align}|${CHG.thr}|${CHG.opacity}` : '';
        draw();
        if (wantChg && CHG.ensureIndexed) {
          await CHG.ensureIndexed();
          if (!on || myGen !== gatherGen || getINDEX() !== INDEX) return;
        }
        const c = map.getCenter(), [E, N] = utm(c.lat, c.lng), vb = map.getBounds(), cs = [vb.getNorthWest(), vb.getNorthEast(), vb.getSouthWest(), vb.getSouthEast()].map(q => utm(q.lat, q.lng));
        const xs = cs.map(q => q[0]), ys = cs.map(q => q[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const list = tilesIn(x0, y0, x1, y1).filter(t => {
          const s = srcs.get(t);
          if (!s) return true;
          if (wantSlope && !(s.r && s.r.slopeCv && s.r.slopeCv.width > 0)) return true;
          if (wantChg && (!s.chg || s.chg.cmpFiles !== CHG.files || (s.chg.diff && s.chg.key !== chgStyleKey))) return true;
          return false;
        }).sort((a, b) => Math.hypot((a.x0 + a.x1) / 2 - E, (a.y0 + a.y1) / 2 - N) - Math.hypot((b.x0 + b.x1) / 2 - E, (b.y0 + b.y1) / 2 - N)).slice(0, PHONE ? 60 : 160);
        // 6-way concurrent tile overview + off-thread Slope / Change Preview shading with viewport-aware cancellation
        let next = 0, lastPaint = 0;
        const conc = Math.min(PHONE ? 4 : 6, list.length);
        await Promise.all(Array.from({ length: conc }, async () => {
          while (on && myGen === gatherGen && next < list.length && getINDEX() === INDEX) {
            const tile = list[next++];
            try {
              let s = srcs.get(tile);
              if (!s) {
                const r = await MAP2D.ovRaster(tile);
                if (getINDEX() !== INDEX) continue;
                s = putSrc(tile, r);
              }
              if (wantSlope && !(s.r.slopeCv && s.r.slopeCv.width > 0)) {
                await MAP2D.ovPreShadeSlope(s.r);
              }
              if (wantChg) {
                if (!s.chg || s.chg.cmpFiles !== CHG.files) {
                  const chgRec = await MAP2D.ovChange(tile, s.r);
                  if (getINDEX() === INDEX) { freeSrcChg(s); s.chg = chgRec; }
                }
                if (s.chg && s.chg.diff && s.chg.key !== chgStyleKey && MAP2D.ovPreShadeChange) {
                  await MAP2D.ovPreShadeChange(s.r, s.chg);
                }
              }
              if (on && myGen === gatherGen) {
                const now = performance.now();
                if (now - lastPaint > 55) { lastPaint = now; redraw(); }
              }
            } catch (e) { console.warn('lidar map tile', tile.name, e); }
          }
        }));
        if (on && myGen === gatherGen) draw();
      } finally { building = false; if (dirty && on) { dirty = false; gather(); } }
    }
    function draw() {
      if (!on || !cv) return; const sz = map.getSize(), dpr = Math.min(2, devicePixelRatio || 1);
      const cwCss = sz.x + PAD * 2, chCss = sz.y + PAD * 2;
      paintOrigin = map.containerPointToLayerPoint([0, 0]).subtract([PAD, PAD]);
      paintOriginLL = map.layerPointToLatLng(paintOrigin);
      paintZoom = map.getZoom();
      L.DomUtil.setPosition(cv, paintOrigin);
      const bw = Math.round(cwCss * dpr), bh = Math.round(chCss * dpr);
      if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; cv.style.width = cwCss + 'px'; cv.style.height = chCss + 'px'; }
      gctx.setTransform(1, 0, 0, 1, 0, 0); gctx.clearRect(0, 0, cv.width, cv.height); gctx.imageSmoothingEnabled = true;
      const colMode = $('colour').value;
      const wantSlope = colMode === 'slope' && typeof MAP2D.ovSlope === 'function';
      const wantChg = colMode === 'chg' && CHG && CHG.files && CHG.files.length > 0 && typeof MAP2D.ovChangeCanvas === 'function';
      for (const s of srcs.values()) {
        const tileCv = (wantChg && s.chg && s.chg.diff) ? MAP2D.ovChangeCanvas(s.r, s.chg) : (wantSlope ? MAP2D.ovSlope(s.r) : s.r.cv);
        blit(s, tileCv, cwCss, chCss, dpr);
      }
      if (loaded) blit(loaded, loaded.cv, cwCss, chCss, dpr);
      gctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    function blit(s, tileCv, cwCss, chCss, dpr) {
      if (!tileCv || !tileCv.width || !tileCv.height) return;
      const pt = latlng => { const q = map.latLngToContainerPoint(latlng); return { x: (q.x + PAD) * dpr, y: (q.y + PAD) * dpr }; };
      const a = pt(s.nw), b = pt(s.ne), c = pt(s.sw), d = pt(s.se);
      const W = cwCss * dpr, H = chCss * dpr;
      if (Math.max(a.x, b.x, c.x, d.x) < 0 || Math.min(a.x, b.x, c.x, d.x) > W || Math.max(a.y, b.y, c.y, d.y) < 0 || Math.min(a.y, b.y, c.y, d.y) > H) return;
      const w = tileCv.width, h = tileCv.height;
      // 0.6 px overlap bleed eliminates hairline subpixel seams between adjacent tiles
      const dx1 = b.x - a.x, dy1 = b.y - a.y, l1 = Math.hypot(dx1, dy1) || 1;
      const dx2 = c.x - a.x, dy2 = c.y - a.y, l2 = Math.hypot(dx2, dy2) || 1;
      const sx = (l1 + 0.6) / l1, sy = (l2 + 0.6) / l2;
      gctx.setTransform((dx1 * sx) / w, (dy1 * sx) / w, (dx2 * sy) / h, (dy2 * sy) / h, a.x, a.y); gctx.drawImage(tileCv, 0, 0);
    }
    function photos() {
      const L0 = (PHOTOS && PHOTOS.list) || [];
      if (phFor === L0 && phL && phL._n === L0.length) return;
      if (phL) { map.removeLayer(phL); phL = null; }
      phFor = L0; if (!L0.length) return;
      phL = L.layerGroup(); phL._n = L0.length;
      L0.forEach((r, i) => {
        if (!isFinite(r.lat) || !isFinite(r.lon)) return;
        L.circleMarker([r.lat, r.lon], { radius: 4.5, weight: 2, color: '#fff', fillColor: '#ff9f6b', fillOpacity: 1, pane: 'markerPane' })
          .bindTooltip(esc(r.name), { direction: 'top', offset: [0, -6] })
          .on('click', () => { if (r.in) { toggleBig(false); setTimeout(() => PHOTOS.open(i), 120); } else { toggleBig(false); flyToLL(r.lat, r.lon, r.name); } })
          .addTo(phL);
      });
      phL.addTo(map);
    }
    let mt = 0; const redraw = () => { if (!on) return; cancelAnimationFrame(mt); mt = requestAnimationFrame(draw); };
    function covVis() { const want = !on || map.getZoom() < 11; if (want && !map.hasLayer(covLayer)) covLayer.addTo(map); else if (!want && map.hasLayer(covLayer)) map.removeLayer(covLayer); }
    function setOn(v, instant) {
      if (v && !getINDEX()) { toast('Open a LiDAR folder first', 1600); return; }
      mount(); clearTimeout(shrinkT);
      on = v; cv.style.transition = instant ? 'none' : 'opacity .25s'; document.body.classList.toggle('lidarMap', v);
      syncAlpha();
      covVis();
      if (map.boxZoom) { if (v) map.boxZoom.disable(); else map.boxZoom.enable(); }
      drawMini();
      if (PIN) { if (v || document.body.classList.contains('bigmap')) PIN.refresh(); else PIN.hide(); }
      if (!v) {
        gatherGen++;
        cancelAnimationFrame(mt);
        PROF2D.cancel(); BOX2D.cancel(); if (MEAS2D) MEAS2D.cancel(); if (HOTSPOTS) HOTSPOTS.cancel();
        freeLoaded();
        shrinkT = setTimeout(() => { if (!on && cv) { cv.width = 0; cv.height = 0; } }, 300);
      }
      if (v) { draw(); updateScale(); gather().catch(e => console.warn('lidar map', e)); setTimeout(redraw, 300); }
      if (instant) requestAnimationFrame(() => { if (cv) cv.style.transition = 'opacity .25s'; });
    }
    addEventListener('pagehide', () => { clearTimeout(shrinkT); freeLoaded(); clearSrcs(); if (cv) { cv.width = 0; cv.height = 0; } });
    return { setOn, setAlpha, analyzeView, sampleAt, updateScale, photos, get alpha() { return alpha; }, get on() { return on; }, get n() { return srcs.size; }, get busy() { return building; }, refresh: () => { freeLoaded(); if (!on) return; gatherGen++; if (building) dirty = true; else gather(); } };
  })();

  // ---- PROF2D: 2D LiDAR cross-section profile (draggable A/B ends + Global Mapper slope angle tool) ----
  PROF2D = (() => {
    let armed = false, ptA = null, ptB = null, prevLine = null, profLine = null, mkA = null, mkB = null, tracker = null, box = null, pts = [], stopDrag = null, savedPos = null, slopeSeg = null, rebuildT = 0;
    const grp = L.layerGroup();
    const endIcon = (cls, lbl) => L.divIcon({ className: `profEnd ${cls}`, iconSize: [18, 18], iconAnchor: [9, 9], html: `<i>${lbl}</i>` });

    function clearMap() {
      clearTimeout(rebuildT); rebuildT = 0;
      grp.clearLayers();
      if (map.hasLayer(grp)) map.removeLayer(grp);
      prevLine = null; profLine = null; mkA = null; mkB = null; tracker = null; ptA = null; ptB = null; slopeSeg = null;
    }
    function closeBox() {
      if (stopDrag) { stopDrag(); stopDrag = null; }
      if (box) { box.remove(); box = null; }
    }
    function setCursor(c) { if (map.getContainer) map.getContainer().style.cursor = c; }
    function cancel() {
      armed = false; setCursor(''); savedPos = null;
      clearMap(); closeBox(); pts = [];
    }
    function toggle(force) {
      const next = force !== undefined ? !!force : !armed;
      if (next) {
        if (!getINDEX() && !getT()) { toast('Open a LiDAR folder first to plot a profile', 2200); return; }
        BOX2D.cancel();
        if (MEAS2D) MEAS2D.cancel();
        if (CHG && CHG.armed) CHG.arm(false);
        PIN.hide();
        clearMap(); closeBox();
        armed = true; setCursor('crosshair');
        toast('Click start (A) and end (B) points anywhere on the 2D LiDAR map for a profile', 2600);
      } else {
        armed = false; setCursor('');
        if (!box) clearMap();
      }
    }

    map.on('mousemove', e => {
      if (!armed || !ptA) return;
      if (!prevLine) prevLine = L.polyline([ptA.ll, e.latlng], { color: '#4fd1c5', weight: 2, dashArray: '5 5', interactive: false }).addTo(grp);
      else prevLine.setLatLngs([ptA.ll, e.latlng]);
    });

    function wireHandle(mk, isA) {
      mk.on('drag', () => {
        const ll0 = mk.getLatLng(), [E, N] = utm(ll0.lat, ll0.lng);
        if (isA) ptA = { E, N, ll: ll0 }; else ptB = { E, N, ll: ll0 };
        if (profLine && ptA && ptB) profLine.setLatLngs([ptA.ll, ptB.ll]);
        clearTimeout(rebuildT);
        rebuildT = setTimeout(() => {
          if (!ptA || !ptB) return;
          const len = Math.hypot(ptB.E - ptA.E, ptB.N - ptA.N);
          if (len >= 1) { slopeSeg = null; buildProfile(ptA.E, ptA.N, ptB.E, ptB.N, len, true); }
        }, 55);
      });
      mk.on('dragend', () => {
        clearTimeout(rebuildT);
        if (!ptA || !ptB) return;
        const len = Math.hypot(ptB.E - ptA.E, ptB.N - ptA.N);
        if (len >= 1) { slopeSeg = null; buildProfile(ptA.E, ptA.N, ptB.E, ptB.N, len, true); }
      });
    }

    function onMapClick(latlng) {
      if (!armed) return;
      const [E, N] = utm(latlng.lat, latlng.lng);
      if (!ptA) {
        if (!map.hasLayer(grp)) grp.addTo(map);
        ptA = { E, N, ll: latlng };
        mkA = L.marker(latlng, { icon: endIcon('a', 'A'), draggable: true, keyboard: false, zIndexOffset: 500 }).addTo(grp);
        wireHandle(mkA, true);
        return;
      }
      const len = Math.hypot(E - ptA.E, N - ptA.N);
      if (len < 1) return;
      armed = false; setCursor('');
      ptB = { E, N, ll: latlng };
      if (prevLine) { grp.removeLayer(prevLine); prevLine = null; }
      profLine = L.polyline([ptA.ll, ptB.ll], { color: '#4fd1c5', weight: 2.5, interactive: false }).addTo(grp);
      mkB = L.marker(latlng, { icon: endIcon('b', 'B'), draggable: true, keyboard: false, zIndexOffset: 500 }).addTo(grp);
      wireHandle(mkB, false);
      tracker = L.circleMarker(ptA.ll, { radius: 6, color: '#fff', weight: 2, fillColor: '#ffd27a', fillOpacity: 1, interactive: false });
      slopeSeg = null;
      buildProfile(ptA.E, ptA.N, ptB.E, ptB.N, len, false);
    }

    function buildProfile(E0, N0, E1, N1, len, keepOnEmpty) {
      const T = getT();
      const step = T ? Math.max(0.5, T.cell * 0.8) : Math.max(2, len / 180);
      const Nsamp = Math.max(40, Math.min(240, Math.round(len / step)));
      const hasCH = !!(T && T.CH && $('colour').value === 'chg');
      const chView = hasCH ? CHG.view() : null;
      const medOff = hasCH && CHG.align ? T.CH.med : 0;
      const samples = [];
      let zmin = Infinity, zmax = -Infinity, maxGain = 0, maxLoss = 0, validN = 0, hiN = 0, ovN = 0, chN = 0;

      for (let i = 0; i <= Nsamp; i++) {
        const f = i / Nsamp, E = E0 + (E1 - E0) * f, N = N0 + (N1 - N0) * f, d = len * f;
        const sp = LMAP.sampleAt(E, N);
        const zLoaded = sp ? sp.z : NaN;
        const slope = sp ? sp.slope : NaN;
        let zNew = zLoaded, zOld = NaN, dz = NaN;
        if (isFinite(zLoaded)) {
          validN++;
          if (sp.hiRes) hiN++; else ovN++;
          if (hasCH && sp.hiRes) {
            const c = Math.floor((E - T.x0) / T.cell), r = Math.floor((T.y1 - N) / T.cell);
            if (c >= 0 && r >= 0 && c < T.nx && r < T.ny) {
              const idx = r * T.nx + c, dRaw = T.CH.D[idx];
              const dShown = chView ? chView[idx] * CHG.sign : NaN;
              if (dRaw === dRaw) {
                chN++;
                const zOther = zLoaded - (dRaw - medOff);
                if (CHG.sign > 0) { zNew = zLoaded; zOld = zOther; }
                else { zNew = zOther; zOld = zLoaded; }
                dz = dShown === dShown ? dShown : (zNew - zOld);
                if (dz > maxGain) maxGain = dz;
                if (dz < maxLoss) maxLoss = dz;
              }
            }
          }
          if (isFinite(zNew)) { if (zNew < zmin) zmin = zNew; if (zNew > zmax) zmax = zNew; }
          if (isFinite(zOld)) { if (zOld < zmin) zmin = zOld; if (zOld > zmax) zmax = zOld; }
        }
        samples.push({ f, d, E, N, zNew, zOld, dz, slope });
      }
      if (validN < 2) {
        if (!keepOnEmpty) { toast('Profile line does not cross visible LiDAR tiles (wait a moment for tiles to load)', 2400); clearMap(); }
        return;
      }
      pts = samples;
      renderChart(len, zmin, zmax, hasCH && chN > 1, maxGain, maxLoss, ovN > 0 && hiN === 0);
    }

    function renderChart(len, zmin, zmax, hasCH, maxGain, maxLoss, isOvOnly) {
      if (box && box.style.left) savedPos = { left: box.style.left, top: box.style.top };
      closeBox();
      const W = 520, H = hasCH ? 176 : 152, pl = 44, pr = 12, pt = 10, pb = 22, pw = W - pl - pr;
      const eH = hasCH ? 96 : (H - pt - pb);
      const dTop = pt + eH + 14, dH = hasCH ? (H - dTop - pb) : 0;
      const zPad = Math.max(0.5, (zmax - zmin) * 0.1), lo = zmin - zPad, hi = zmax + zPad, zSpan = Math.max(1e-3, hi - lo);
      const sx = d => pl + (d / Math.max(1e-3, len)) * pw;
      const sy = z => pt + (1 - (z - lo) / zSpan) * eH;

      const pathFor = getZ => {
        let s = '', pen = false;
        for (const p of pts) {
          const z = getZ(p);
          if (!isFinite(z)) { pen = false; continue; }
          s += (pen ? 'L' : 'M') + sx(p.d).toFixed(1) + ',' + sy(z).toFixed(1);
          pen = true;
        }
        return s;
      };
      let bands = '', dzSvg = '';
      if (hasCH) {
        const dMax = Math.max(0.25, Math.abs(maxGain), Math.abs(maxLoss));
        const dMid = dTop + dH * 0.5;
        const syD = dz => dMid - (Math.max(-dMax, Math.min(dMax, dz)) / dMax) * (dH * 0.46);
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          if (isFinite(a.zNew) && isFinite(a.zOld) && isFinite(b.zNew) && isFinite(b.zOld)) {
            const avgD = ((a.zNew - a.zOld) + (b.zNew - b.zOld)) * 0.5;
            if (Math.abs(avgD) >= 0.02) {
              const fill = avgD > 0 ? 'rgba(232,96,60,.4)' : 'rgba(74,168,255,.4)';
              bands += `<polygon points="${sx(a.d).toFixed(1)},${sy(a.zNew).toFixed(1)} ${sx(b.d).toFixed(1)},${sy(b.zNew).toFixed(1)} ${sx(b.d).toFixed(1)},${sy(b.zOld).toFixed(1)} ${sx(a.d).toFixed(1)},${sy(a.zOld).toFixed(1)}" fill="${fill}"/>`;
            }
          }
          if (isFinite(a.dz) && isFinite(b.dz)) {
            const avg = (a.dz + b.dz) * 0.5;
            const col = avg >= 0 ? 'rgba(232,96,60,.72)' : 'rgba(74,168,255,.72)';
            dzSvg += `<polygon points="${sx(a.d).toFixed(1)},${dMid.toFixed(1)} ${sx(a.d).toFixed(1)},${syD(a.dz).toFixed(1)} ${sx(b.d).toFixed(1)},${syD(b.dz).toFixed(1)} ${sx(b.d).toFixed(1)},${dMid.toFixed(1)}" fill="${col}"/>`;
          }
        }
        dzSvg = `<line x1="${pl}" y1="${dMid.toFixed(1)}" x2="${W - pr}" y2="${dMid.toFixed(1)}" stroke="rgba(255,255,255,.22)" stroke-width="1"/>` +
          `<text x="${pl - 5}" y="${(dTop + 7).toFixed(1)}" text-anchor="end" fill="#ff9c8c" font-size="9">+${dMax.toFixed(1)}</text>` +
          `<text x="${pl - 5}" y="${(dMid + 3).toFixed(1)}" text-anchor="end" fill="#8f9ba2" font-size="9">Δz</text>` +
          `<text x="${pl - 5}" y="${(dTop + dH).toFixed(1)}" text-anchor="end" fill="#8fb4ff" font-size="9">−${dMax.toFixed(1)}</text>` + dzSvg;
      }
      const pNew = pathFor(p => p.zNew), pOld = hasCH ? pathFor(p => p.zOld) : '';
      const firstValid = pts.find(p => isFinite(p.zNew)), lastValid = [...pts].reverse().find(p => isFinite(p.zNew));
      const fillArea = !hasCH && pNew && firstValid && lastValid ? `${pNew}L${sx(lastValid.d).toFixed(1)},${(pt + eH).toFixed(1)}L${sx(firstValid.d).toFixed(1)},${(pt + eH).toFixed(1)}Z` : '';

      const yr = CHG.years ? [Math.max(...CHG.years), Math.min(...CHG.years)] : null;
      const lblNew = yr ? String(yr[0]) : 'Newer', lblOld = yr ? String(yr[1]) : 'Older';
      const endDz = firstValid && lastValid ? (lastValid.zNew - firstValid.zNew) : NaN;
      const avgGrade = isFinite(endDz) && len > 0.5 ? (endDz / len) * 100 : NaN;
      const ovTag = isOvOnly ? ' · Overview DEM' : '';
      const meta = hasCH
        ? `Relief ${(zmax - zmin).toFixed(1)} m · <span style="color:#4fd1c5">${lblNew}</span> vs <span style="color:#b8c7d1">${lblOld}</span> · <span style="color:#ff8a7a">+${maxGain.toFixed(2)} m</span> / <span style="color:#8fb4ff">${maxLoss.toFixed(2)} m</span>`
        : `Relief ${(zmax - zmin).toFixed(1)} m${isFinite(avgGrade) ? ` · Grade ${avgGrade >= 0 ? '+' : ''}${avgGrade.toFixed(1)}%` : ''} · ${zmin.toFixed(1)}–${zmax.toFixed(1)} m${ovTag}`;

      const yTicks = [hi, (lo + hi) / 2, lo].map(z =>
        `<line x1="${pl}" y1="${sy(z).toFixed(1)}" x2="${W - pr}" y2="${sy(z).toFixed(1)}" stroke="rgba(255,255,255,.09)" stroke-width="1"/>` +
        `<text x="${pl - 5}" y="${(sy(z) + 3.5).toFixed(1)}" text-anchor="end" fill="#8f9ba2" font-size="10">${z.toFixed(1)}</text>`).join('');
      const xTicks = [0, len / 2, len].map(d =>
        `<text x="${sx(d).toFixed(1)}" y="${H - 5}" text-anchor="${d === 0 ? 'start' : d === len ? 'end' : 'middle'}" fill="#8f9ba2" font-size="10">${d < 1000 ? d.toFixed(0) + ' m' : (d / 1000).toFixed(2) + ' km'}</text>`).join('');

      box = document.createElement('div');
      box.id = 'profBox';
      if (savedPos) { box.style.left = savedPos.left; box.style.top = savedPos.top; box.style.right = 'auto'; box.style.bottom = 'auto'; }
      box.innerHTML = `<div class="phd" title="Drag to move"><span style="color:#6f808a;letter-spacing:-1px">⋮⋮</span><b>Profile · ${len < 1000 ? len.toFixed(0) + ' m' : (len / 1000).toFixed(2) + ' km'}</b><span class="pmeta">${meta}</span><div class="pbtns"><button type="button" id="profSlpClr" class="hidden" title="Clear slope line">Clear slope</button><button type="button" id="profCp" title="Copy profile summary">Copy</button><button type="button" id="profNew">New line</button><button type="button" id="profX">✕</button></div></div>
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          ${yTicks}${xTicks}
          ${fillArea ? `<path d="${fillArea}" fill="rgba(79,209,197,.16)"/>` : ''}
          ${bands}
          ${pOld ? `<path d="${pOld}" fill="none" stroke="rgba(220,232,240,.65)" stroke-width="1.6" stroke-dasharray="4 3"/>` : ''}
          <path d="${pNew}" fill="none" stroke="#4fd1c5" stroke-width="2.2"/>
          ${dzSvg}
          <g id="profSlpG" style="display:none">
            <line id="profSlpBase" stroke="rgba(255,210,122,.35)" stroke-width="1" stroke-dasharray="3 3"/>
            <line id="profSlpRise" stroke="rgba(255,210,122,.35)" stroke-width="1" stroke-dasharray="3 3"/>
            <line id="profSlpL" stroke="#ffd27a" stroke-width="2.4"/>
            <circle id="profSlpA" r="4" fill="#ffd27a" stroke="#0d1418" stroke-width="1.4"/>
            <circle id="profSlpB" r="4" fill="#ff9f6b" stroke="#0d1418" stroke-width="1.4"/>
            <rect id="profSlpBg" rx="6" ry="6" fill="rgba(11,17,22,.92)" stroke="rgba(255,210,122,.65)" stroke-width="1"/>
            <text id="profSlpTxt" fill="#ffd27a" font-size="10.5" font-weight="700" text-anchor="middle"></text>
          </g>
          <line id="profCur" x1="-10" y1="${pt}" x2="-10" y2="${H - pb}" stroke="rgba(255,210,122,.85)" stroke-width="1.2"/>
          <circle id="profDot" cx="-10" cy="-10" r="3.8" fill="#ffd27a" stroke="#0d1418" stroke-width="1.2"/>
        </svg>
        <div class="pread" id="profRead">Drag on chart to measure a slope angle · drag A/B on map to adjust · hover to inspect.</div>`;
      document.body.appendChild(box);
      const phd = box.querySelector('.phd');
      phd.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('button')) return;
        e.preventDefault(); e.stopPropagation();
        if (stopDrag) stopDrag();
        const r = box.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
        const move = ev => {
          const x = Math.max(8, Math.min(innerWidth - box.offsetWidth - 8, ev.clientX - ox));
          const y = Math.max(8, Math.min(innerHeight - box.offsetHeight - 8, ev.clientY - oy));
          box.style.left = x + 'px'; box.style.top = y + 'px'; box.style.right = 'auto'; box.style.bottom = 'auto';
          savedPos = { left: box.style.left, top: box.style.top };
        };
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); stopDrag = null; };
        stopDrag = up;
        addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
      });

      const svg = box.querySelector('svg'), curL = box.querySelector('#profCur'), dot = box.querySelector('#profDot'), rd = box.querySelector('#profRead');
      const slpG = box.querySelector('#profSlpG'), slpL = box.querySelector('#profSlpL'), slpBase = box.querySelector('#profSlpBase'), slpRise = box.querySelector('#profSlpRise');
      const slpA = box.querySelector('#profSlpA'), slpB = box.querySelector('#profSlpB'), slpBg = box.querySelector('#profSlpBg'), slpTxt = box.querySelector('#profSlpTxt');
      const clrBtn = box.querySelector('#profSlpClr');

      function sampleFromClient(clientX) {
        const r = svg.getBoundingClientRect(), fx = ((clientX - r.left) / r.width * W - pl) / pw;
        const idx = Math.max(0, Math.min(pts.length - 1, Math.round(fx * (pts.length - 1))));
        return pts[idx];
      }
      function slopeInfo(a, b) {
        const run = Math.abs(b.d - a.d), rise = b.zNew - a.zNew;
        if (run < 0.5 || !isFinite(rise)) return null;
        const deg = Math.atan(Math.abs(rise) / run) * 57.29578;
        const pct = (rise / run) * 100;
        const hv = Math.abs(rise) > 0.05 ? (run / Math.abs(rise)) : Infinity;
        return { a, b, run, rise, deg, pct, hv };
      }
      function renderSlopeOverlay(seg) {
        if (!seg) {
          slpG.style.display = 'none';
          clrBtn.classList.add('hidden');
          return;
        }
        const x1 = sx(seg.a.d), y1 = sy(seg.a.zNew), x2 = sx(seg.b.d), y2 = sy(seg.b.zNew);
        slpL.setAttribute('x1', x1); slpL.setAttribute('y1', y1); slpL.setAttribute('x2', x2); slpL.setAttribute('y2', y2);
        slpBase.setAttribute('x1', x1); slpBase.setAttribute('y1', y2); slpBase.setAttribute('x2', x2); slpBase.setAttribute('y2', y2);
        slpRise.setAttribute('x1', x1); slpRise.setAttribute('y1', y1); slpRise.setAttribute('x2', x1); slpRise.setAttribute('y2', y2);
        slpA.setAttribute('cx', x1); slpA.setAttribute('cy', y1);
        slpB.setAttribute('cx', x2); slpB.setAttribute('cy', y2);
        const hvTxt = isFinite(seg.hv) && seg.hv < 50 ? ` · ${seg.hv.toFixed(1)}H:1V` : '';
        const lbl = `${seg.deg.toFixed(1)}° (${Math.abs(seg.pct).toFixed(0)}%${hvTxt})`;
        const mx = Math.max(pl + 68, Math.min(W - pr - 68, (x1 + x2) * 0.5));
        const my = Math.max(pt + 16, Math.min(pt + eH - 12, Math.min(y1, y2) - 10));
        slpTxt.textContent = lbl; slpTxt.setAttribute('x', mx); slpTxt.setAttribute('y', my);
        const bw = Math.max(84, lbl.length * 6.4 + 14);
        slpBg.setAttribute('x', mx - bw / 2); slpBg.setAttribute('y', my - 12); slpBg.setAttribute('width', bw); slpBg.setAttribute('height', 16);
        slpG.style.display = '';
        clrBtn.classList.remove('hidden');
        rd.innerHTML = `<b style="color:#ffd27a">Slope ${seg.deg.toFixed(1)}°</b> · Grade ${seg.pct >= 0 ? '+' : ''}${seg.pct.toFixed(1)}%${hvTxt} · Run ${seg.run.toFixed(1)} m · Rise ${seg.rise >= 0 ? '+' : '−'}${Math.abs(seg.rise).toFixed(2)} m`;
      }

      clrBtn.onclick = e => { e.currentTarget.blur(); slopeSeg = null; renderSlopeOverlay(null); rd.textContent = 'Drag on chart to measure a slope angle · drag A/B on map to adjust · hover to inspect.'; };
      box.querySelector('#profCp').onclick = e => {
        e.currentTarget.blur();
        const slpStr = slopeSeg ? ` | Measured slope ${slopeSeg.deg.toFixed(1)}° (${slopeSeg.pct >= 0 ? '+' : ''}${slopeSeg.pct.toFixed(1)}%, Run ${slopeSeg.run.toFixed(1)} m, Rise ${slopeSeg.rise >= 0 ? '+' : ''}${slopeSeg.rise.toFixed(2)} m)` : '';
        const txt = `Profile ${len < 1000 ? len.toFixed(1) + ' m' : (len / 1000).toFixed(3) + ' km'} | Relief ${(zmax - zmin).toFixed(1)} m (${zmin.toFixed(1)}–${zmax.toFixed(1)} m)` +
          (isFinite(avgGrade) ? ` | Grade ${avgGrade >= 0 ? '+' : ''}${avgGrade.toFixed(1)}%` : '') +
          (hasCH ? ` | Change +${maxGain.toFixed(2)} m / ${maxLoss.toFixed(2)} m` : '') + slpStr;
        if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => toast('Profile summary copied', 1400)).catch(() => {});
      };
      box.querySelector('#profX').onclick = e => { e.currentTarget.blur(); cancel(); };
      box.querySelector('#profNew').onclick = e => { e.currentTarget.blur(); toggle(true); };

      let slpDragStart = null;
      svg.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        const p = sampleFromClient(e.clientX);
        if (!p || !isFinite(p.zNew)) return;
        e.preventDefault(); e.stopPropagation();
        svg.setPointerCapture(e.pointerId);
        slpDragStart = p;
      });
      svg.addEventListener('pointermove', e => {
        const p = sampleFromClient(e.clientX);
        if (!p) return;
        const cx = sx(p.d);
        curL.setAttribute('x1', cx); curL.setAttribute('x2', cx);
        if (isFinite(p.zNew)) { dot.setAttribute('cx', cx); dot.setAttribute('cy', sy(p.zNew)); }
        if (tracker) { tracker.setLatLng(ll(p.E, p.N)); if (!grp.hasLayer(tracker)) tracker.addTo(grp); }
        if (slpDragStart && isFinite(p.zNew)) {
          const seg = slopeInfo(slpDragStart, p);
          if (seg) { slopeSeg = seg; renderSlopeOverlay(seg); }
          return;
        }
        const bits = [`<b>${p.d.toFixed(1)} m</b>`];
        if (isFinite(p.zNew)) bits.push(`${hasCH ? lblNew + ': ' : 'Elev '}${p.zNew.toFixed(2)} m`);
        if (hasCH && isFinite(p.zOld)) bits.push(`${lblOld}: ${p.zOld.toFixed(2)} m`);
        if (hasCH && isFinite(p.dz)) bits.push(`Δ <b style="color:${p.dz < 0 ? '#8fb4ff' : '#ff8a7a'}">${p.dz >= 0 ? '+' : '−'}${Math.abs(p.dz).toFixed(2)} m</b>`);
        if (isFinite(p.slope)) bits.push(`Slope ${p.slope.toFixed(1)}°`);
        rd.innerHTML = bits.join(' · ');
      });
      const endSlopeDrag = e => {
        if (!slpDragStart) return;
        const p = sampleFromClient(e.clientX);
        const seg = p && isFinite(p.zNew) ? slopeInfo(slpDragStart, p) : null;
        if (seg && seg.run >= 1.5) { slopeSeg = seg; renderSlopeOverlay(seg); }
        else if (!seg || seg.run < 1.5) { slopeSeg = null; renderSlopeOverlay(null); }
        slpDragStart = null;
      };
      svg.addEventListener('pointerup', endSlopeDrag);
      svg.addEventListener('pointercancel', () => { slpDragStart = null; });
      svg.addEventListener('pointerleave', () => {
        if (slpDragStart) return;
        curL.setAttribute('x1', -10); curL.setAttribute('x2', -10); dot.setAttribute('cx', -10);
        if (tracker && grp.hasLayer(tracker)) grp.removeLayer(tracker);
        if (slopeSeg) renderSlopeOverlay(slopeSeg);
      });
    }

    return {
      toggle, cancel, onMapClick,
      get armed() { return armed; },
      get open() { return !!box; },
    };
  })();

  // ---- BOX2D: Drag-to-draw custom rectangular area on 2D LiDAR map ----
  BOX2D = (() => {
    let armed = false, drawing = false, startLL = null, rect = null, tip = null, curWin = null, ignoreClickUntil = 0;

    function clearBox() {
      if (rect) { map.removeLayer(rect); rect = null; }
      if (tip) { map.removeLayer(tip); tip = null; }
      curWin = null;
      if (PIN && PIN.clearBox) PIN.clearBox();
    }
    function setCursor(c) { if (map.getContainer) map.getContainer().style.cursor = c; }
    function cancel() {
      armed = false; drawing = false; startLL = null;
      if (!map.dragging.enabled()) map.dragging.enable();
      setCursor('');
      clearBox();
    }
    function toggle(force) {
      const next = force !== undefined ? !!force : !armed;
      if (next) {
        if (!getINDEX()) { toast('Open your LiDAR folder first.', 1600); return; }
        PROF2D.cancel();
        if (MEAS2D) MEAS2D.cancel();
        if (CHG && CHG.armed) CHG.arm(false);
        PIN.hide(); clearBox();
        armed = true; setCursor('crosshair');
        toast('Drag a rectangle on the 2D LiDAR map (Esc to cancel)', 2200);
      } else cancel();
    }

    async function loadCustom(win, stay2d, change) {
      if (getLoading && getLoading()) return;
      const [x0, y0, x1, y1] = win, E = (x0 + x1) / 2, N = (y0 + y1) / 2, R = Math.max(x1 - x0, y1 - y0) / 2;
      if (!tilesIn(x0, y0, x1, y1).length) return toast('No LiDAR covers that box', 1600);
      const wasChg = $('colour').value === 'chg';
      cancel();
      if (!stay2d && document.body.classList.contains('bigmap')) toggleBig(false);
      const ok = await loadArea(E, N, R, false, null, win, stay2d ? { fast2D: true } : undefined);
      if (!ok) return;
      if (change) {
        $('colour').value = 'chg';
        if (!CHG.files.length) { toast('Choose a comparison LiDAR folder for Change Detection', 3200); CHG.pick('dir'); }
        else if (stay2d || !wasChg) await applyColour('chg');
      }
      if (stay2d && LMAP.on) { LMAP.refresh(); drawMini(); PIN.hide(); }
    }

    const mc = map.getContainer();
    mc.addEventListener('mousedown', e => {
      if (!LMAP.on || !getINDEX() || e.button !== 0) return;
      if (!armed && !e.shiftKey) return;
      if (e.target.closest('.leaflet-tooltip,button,input,select,#mapHead,#profBox,#mapAct,#measBox,#hotBox')) return;
      e.preventDefault(); e.stopPropagation();
      if (PROF2D.armed) PROF2D.toggle(false);
      if (MEAS2D && MEAS2D.armed) MEAS2D.cancel();
      PIN.hide(); clearBox();
      drawing = true;
      map.dragging.disable();
      const r = mc.getBoundingClientRect();
      startLL = map.containerPointToLatLng(L.point(e.clientX - r.left, e.clientY - r.top));
      const isChg = $('colour').value === 'chg';
      rect = L.rectangle([startLL, startLL], { color: isChg ? '#ff9f6b' : '#4fd1c5', weight: 2, dashArray: '5 5', fillOpacity: 0.08, interactive: false }).addTo(map);
    }, true);

    addEventListener('mousemove', e => {
      if (!drawing || !startLL || !rect) return;
      const r = mc.getBoundingClientRect();
      const curLL = map.containerPointToLatLng(L.point(e.clientX - r.left, e.clientY - r.top));
      rect.setBounds(L.latLngBounds(startLL, curLL));
      const [e0, n0] = utm(startLL.lat, startLL.lng), [e1, n1] = utm(curLL.lat, curLL.lng);
      const w = Math.abs(e1 - e0), h = Math.abs(n1 - n0);
      if (!tip) tip = L.tooltip({ permanent: true, direction: 'top', className: 'swSel', offset: [0, -6] }).setLatLng(curLL).addTo(map);
      tip.setLatLng(curLL).setContent(`${w.toFixed(0)} × ${h.toFixed(0)} m`);
    });

    addEventListener('mouseup', e => {
      if (!drawing) return;
      drawing = false;
      map.dragging.enable();
      ignoreClickUntil = performance.now() + 260;
      const r = mc.getBoundingClientRect();
      const endLL = map.containerPointToLatLng(L.point(e.clientX - r.left, e.clientY - r.top));
      const [e0, n0] = utm(startLL.lat, startLL.lng), [e1, n1] = utm(endLL.lat, endLL.lng);
      const x0 = Math.min(e0, e1), x1 = Math.max(e0, e1), y0 = Math.min(n0, n1), y1 = Math.max(n0, n1);
      if (x1 - x0 < 15 || y1 - y0 < 15) { clearBox(); if (!armed) setCursor(''); return; }
      curWin = [x0, y0, x1, y1];
      armed = false; setCursor('');
      if ($('colour').value === 'chg') {
        loadCustom(curWin, true, true);
        return;
      }
      if (tip) { map.removeLayer(tip); tip = null; }
      if (PIN && PIN.showBox) {
        PIN.showBox(x1 - x0, y1 - y0,
          () => loadCustom(curWin, false, false),
          () => loadCustom(curWin, true, true),
          () => clearBox());
      }
    });

    return {
      toggle, cancel,
      consumeClick() { return performance.now() < ignoreClickUntil; },
      get armed() { return armed; },
      get busy() { return armed || drawing; },
      get hasBox() { return !!curWin; },
    };
  })();

  // ---- MEAS2D: 2D multi-point distance, bearing, elevation & grade ruler ----
  MEAS2D = (() => {
    const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const fmtD = m => m < 1000 ? `${m.toFixed(1)} m` : `${(m / 1000).toFixed(3)} km`;
    const bearingOf = (dE, dN) => { const a = (Math.atan2(dE, dN) * 180 / Math.PI + 360) % 360; return `${String(Math.round(a)).padStart(3, '0')}° ${DIRS[Math.round(a / 45) % 8]}`; };
    let armed = false, verts = [], poly = null, rubber = null, rubTip = null, box = null;
    const grp = L.layerGroup();

    function setCursor(c) { if (map.getContainer) map.getContainer().style.cursor = c; }
    function closeBox() { if (box) { box.remove(); box = null; } }
    function clearMap() {
      grp.clearLayers();
      if (map.hasLayer(grp)) map.removeLayer(grp);
      poly = null; rubber = null; rubTip = null; verts = [];
    }
    function cancel() {
      armed = false; setCursor('');
      clearMap(); closeBox();
    }
    function finish() {
      armed = false; setCursor('');
      if (rubber) { grp.removeLayer(rubber); rubber = null; }
      if (rubTip) { grp.removeLayer(rubTip); rubTip = null; }
      if (verts.length < 2) cancel();
      else updateBox();
    }
    function toggle(force) {
      const next = force !== undefined ? !!force : !armed;
      if (next) {
        PROF2D.cancel(); BOX2D.cancel();
        if (CHG && CHG.armed) CHG.arm(false);
        PIN.hide();
        clearMap(); closeBox();
        armed = true; setCursor('crosshair');
        toast('Click points to measure distance, bearing & grade (double-click or Esc to finish)', 2600);
      } else if (verts.length >= 2) {
        finish();
      } else {
        cancel();
      }
    }

    function stats() {
      let horiz = 0, slope3d = 0, hasZ = true;
      for (let i = 1; i < verts.length; i++) {
        const a = verts[i - 1], b = verts[i];
        const dh = Math.hypot(b.E - a.E, b.N - a.N);
        horiz += dh;
        if (isFinite(a.z) && isFinite(b.z)) slope3d += Math.hypot(dh, b.z - a.z);
        else hasZ = false;
      }
      const first = verts[0], last = verts[verts.length - 1], prev = verts[verts.length - 2];
      const dz = first && last && isFinite(first.z) && isFinite(last.z) ? last.z - first.z : NaN;
      const gradePct = isFinite(dz) && horiz > 0.5 ? (dz / horiz) * 100 : NaN;
      const gradeDeg = isFinite(dz) && horiz > 0.5 ? Math.atan(Math.abs(dz) / horiz) * 57.29578 : NaN;
      const brg = prev && last ? bearingOf(last.E - prev.E, last.N - prev.N) : '';
      return { horiz, slope3d: hasZ ? slope3d : NaN, dz, gradePct, gradeDeg, brg };
    }

    function updateBox() {
      if (verts.length < 2) { closeBox(); return; }
      const s = stats();
      if (!box) {
        box = document.createElement('div');
        box.id = 'measBox';
        box.addEventListener('pointerdown', e => e.stopPropagation());
        box.addEventListener('click', e => {
          e.stopPropagation();
          const b = e.target.closest('button'); if (!b) return;
          b.blur();
          if (b.dataset.m === 'new') toggle(true);
          else if (b.dataset.m === 'cp') {
            const cur = stats();
            const txt = `Distance ${fmtD(cur.horiz)}` +
              (isFinite(cur.slope3d) ? ` (3D ${fmtD(cur.slope3d)})` : '') +
              (isFinite(cur.dz) ? ` | Δz ${cur.dz >= 0 ? '+' : '−'}${Math.abs(cur.dz).toFixed(1)} m (${cur.gradePct >= 0 ? '+' : ''}${cur.gradePct.toFixed(1)}% / ${cur.gradeDeg.toFixed(1)}°)` : '') +
              (cur.brg ? ` | Bearing ${cur.brg}` : '');
            if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => toast('Measurement copied', 1400)).catch(() => {});
          } else if (b.dataset.m === 'x') cancel();
        });
        document.body.appendChild(box);
      }
      const bits = [`<b>${fmtD(s.horiz)}</b>`];
      if (isFinite(s.slope3d) && Math.abs(s.slope3d - s.horiz) >= 0.2) bits.push(`3D ${fmtD(s.slope3d)}`);
      if (isFinite(s.dz)) bits.push(`Δz ${s.dz >= 0 ? '+' : '−'}${Math.abs(s.dz).toFixed(1)} m (${s.gradePct >= 0 ? '+' : ''}${s.gradePct.toFixed(1)}% · ${s.gradeDeg.toFixed(1)}°)`);
      if (s.brg) bits.push(s.brg);
      box.innerHTML = bits.join('<span class="msep"> · </span>') +
        `<button type="button" data-m="cp" title="Copy measurement">Copy</button>` +
        `<button type="button" data-m="new">New</button>` +
        `<button type="button" data-m="x" title="Clear (Esc)">✕</button>`;
    }

    function onMapClick(latlng) {
      if (!armed) return;
      const [E, N] = utm(latlng.lat, latlng.lng);
      const sp = LMAP.sampleAt(E, N);
      const z = sp ? sp.z : NaN;
      if (verts.length) {
        const last = verts[verts.length - 1];
        if (Math.hypot(E - last.E, N - last.N) < 0.5) return;
      }
      if (!map.hasLayer(grp)) grp.addTo(map);
      verts.push({ E, N, z, ll: latlng });
      const first = verts.length === 1;
      L.circleMarker(latlng, { radius: first ? 5.5 : 4.5, color: '#fff', weight: 2, fillColor: first ? '#4fd1c5' : '#ffd27a', fillOpacity: 1, interactive: false }).addTo(grp);
      if (verts.length >= 2) {
        const prev = verts[verts.length - 2];
        const segLen = Math.hypot(E - prev.E, N - prev.N);
        if (!poly) poly = L.polyline(verts.map(v => v.ll), { color: '#4fd1c5', weight: 2.5, interactive: false }).addTo(grp);
        else poly.setLatLngs(verts.map(v => v.ll));
        const midLL = L.latLng((prev.ll.lat + latlng.lat) / 2, (prev.ll.lng + latlng.lng) / 2);
        L.tooltip({ permanent: true, direction: 'center', className: 'measLbl', interactive: false })
          .setLatLng(midLL).setContent(fmtD(segLen)).addTo(grp);
        updateBox();
      }
    }

    map.on('mousemove', e => {
      if (!armed || !verts.length) return;
      const prev = verts[verts.length - 1];
      if (!rubber) rubber = L.polyline([prev.ll, e.latlng], { color: '#4fd1c5', weight: 2, dashArray: '5 5', interactive: false }).addTo(grp);
      else rubber.setLatLngs([prev.ll, e.latlng]);
      const [E, N] = utm(e.latlng.lat, e.latlng.lng);
      const d = Math.hypot(E - prev.E, N - prev.N);
      const txt = `${fmtD(d)} · ${bearingOf(E - prev.E, N - prev.N)}`;
      if (!rubTip) rubTip = L.tooltip({ permanent: true, direction: 'top', offset: [0, -8], className: 'measLbl', interactive: false }).setLatLng(e.latlng).setContent(txt).addTo(grp);
      else rubTip.setLatLng(e.latlng).setContent(txt);
    });

    return {
      toggle, cancel, finish, onMapClick,
      get armed() { return armed; },
      get open() { return verts.length > 0 || !!box; },
    };
  })();

  // ---- HOTSPOTS: Whole-corridor 2D Change Preview hotspot scanner ----
  HOTSPOTS = (() => {
    let scanning = false, scanGen = 0, box = null, stopDrag = null, selIdx = -1;
    const grp = L.layerGroup();

    function setBtn(txt) {
      const b = $('lidScan');
      if (b) b.textContent = txt || 'Hotspots';
    }
    function closeBox() {
      if (stopDrag) { stopDrag(); stopDrag = null; }
      if (box) { box.remove(); box = null; }
    }
    function clearMap() {
      grp.clearLayers();
      if (map.hasLayer(grp)) map.removeLayer(grp);
    }
    function cancel() {
      scanGen++;
      scanning = false;
      selIdx = -1;
      setBtn('Hotspots');
      clearMap();
      closeBox();
    }
    function nearestSite(E, N) {
      const sites = (getSITES && getSITES()) || [];
      let best = null, bestD = 2500;
      for (const s of sites) {
        const d = Math.hypot(s.E - E, s.N - N);
        if (d < bestD) { bestD = d; best = s.name; }
      }
      return best ? `near ${best} (${bestD < 1000 ? Math.round(bestD) + ' m' : (bestD / 1000).toFixed(1) + ' km'})` : null;
    }
    function findPeaks(tile, rA, chgRec) {
      if (!rA || !chgRec || !chgRec.diff) return [];
      const { d, sw, sh, cx, cy, ok } = rA, diff = chgRec.diff;
      const off = CHG.align ? chgRec.med : 0, sg = CHG.sign || 1;
      const cands = [];
      for (let r = 1; r < sh - 1; r++) for (let c = 1; c < sw - 1; c++) {
        const i = r * sw + c, rawD = diff[i];
        if (!(rawD === rawD)) continue;
        const v = d[i]; if (!ok(v)) continue;
        const dv = (rawD - off) * sg, ad = Math.abs(dv);
        if (ad < 0.5) continue;
        const xL = d[i - 1], xR = d[i + 1], yU = d[i - sw], yD = d[i + sw];
        const dx = ((ok(xR) ? xR : v) - (ok(xL) ? xL : v)) / (2 * cx);
        const dy = ((ok(yU) ? yU : v) - (ok(yD) ? yD : v)) / (2 * cy);
        const g2 = dx * dx + dy * dy;
        const thr = Math.max(0.5, Math.sqrt(0.1225 + 0.22 * g2));
        if (ad < thr) continue;
        // Require at least 2 of 4 cardinal neighbours with same-sign change >= 60% of threshold (rejects single-pixel spikes)
        let sup = 0;
        const nbs = [diff[i - 1], diff[i + 1], diff[i - sw], diff[i + sw]];
        for (let k = 0; k < 4; k++) {
          const nd = nbs[k];
          if (nd === nd) {
            const ndv = (nd - off) * sg;
            if ((ndv > 0) === (dv > 0) && Math.abs(ndv) >= thr * 0.6) sup++;
          }
        }
        if (sup < 2) continue;
        const E = tile.x0 + (c + 0.5) * cx, N = tile.y1 - (r + 0.5) * cy;
        cands.push({ E, N, dz: dv, ad });
      }
      cands.sort((a, b) => b.ad - a.ad);
      const picked = [];
      for (const p of cands) {
        if (picked.every(q => Math.hypot(p.E - q.E, p.N - q.N) >= 150)) {
          picked.push(p);
          if (picked.length >= 3) break;
        }
      }
      return picked;
    }
    function wireDrag(el, handle) {
      let ox = 0, oy = 0, down = false;
      const move = ev => {
        if (!down) return;
        const x = Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, ev.clientX - ox));
        const y = Math.max(58, Math.min(innerHeight - 60, ev.clientY - oy));
        el.style.left = x + 'px'; el.style.top = y + 'px'; el.style.right = 'auto'; el.style.bottom = 'auto';
      };
      const up = () => { down = false; removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
      const start = ev => {
        if (ev.button !== 0 || ev.target.closest('button')) return;
        ev.preventDefault(); ev.stopPropagation(); down = true;
        const r = el.getBoundingClientRect(); ox = ev.clientX - r.left; oy = ev.clientY - r.top;
        addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
      };
      handle.addEventListener('pointerdown', start);
      return () => { handle.removeEventListener('pointerdown', start); up(); };
    }
    async function analyzeSpot(h) {
      if (getLoading && getLoading()) return;
      const R = 300, win = [h.E - R, h.N - R, h.E + R, h.N + R];
      map.setView(ll(h.E, h.N), Math.max(map.getZoom(), 16), { animate: true });
      $('colour').value = 'chg';
      const ok = await loadArea(h.E, h.N, R, false, null, win, { fast2D: true });
      if (!ok) return;
      await applyColour('chg');
      if (LMAP.on) { LMAP.refresh(); drawMini(); }
    }
    function showResults(items, scannedN, totalN) {
      clearMap(); closeBox();
      if (!items.length) {
        toast(`Scanned ${scannedN} overlapping tiles — no major vertical hotspots (> 0.5 m) found`, 3200);
        return;
      }
      if (!map.hasLayer(grp)) grp.addTo(map);
      box = document.createElement('div');
      box.id = 'hotBox';
      box.innerHTML = `<div class="hhd"><b>Change Hotspots</b><span class="hsub">${items.length} of ${scannedN}${totalN > scannedN ? '/' + totalN : ''} tiles</span><button type="button" id="hotX" title="Close">✕</button></div><div class="hlist"></div>`;
      const listEl = box.querySelector('.hlist');
      const rows = [];
      const select = idx => {
        selIdx = idx;
        rows.forEach((el, k) => el.classList.toggle('sel', k === idx));
        const h = items[idx];
        if (h) map.setView(ll(h.E, h.N), Math.max(map.getZoom(), 16), { animate: true });
      };
      items.forEach((h, idx) => {
        const cls = h.dz < 0 ? 'loss' : 'gain';
        const dzTxt = `${h.dz >= 0 ? '+' : '−'}${Math.abs(h.dz).toFixed(1)} m`;
        const loc = h.site || `E ${Math.round(h.E)} · N ${Math.round(h.N)}`;
        const row = document.createElement('div');
        row.className = 'hrow';
        row.innerHTML = `<span class="hrank ${cls}">${idx + 1}</span><div class="hinfo"><div class="hdz ${cls}">${dzTxt} <span style="font-weight:400;opacity:.75;font-size:11px">${h.dz < 0 ? 'lost' : 'gained'}</span></div><div class="hloc">${esc(loc)}</div></div><button type="button" class="hgo" title="Run full-res 600×600 m Change Detection here">Analyze</button>`;
        row.onclick = ev => { if (ev.target.closest('.hgo')) return; select(idx); };
        row.querySelector('.hgo').onclick = ev => { ev.stopPropagation(); select(idx); analyzeSpot(h); };
        listEl.appendChild(row);
        rows.push(row);

        const ic = L.divIcon({ className: `hotMk ${cls}`, iconSize: [22, 22], iconAnchor: [11, 11], html: `<i>${idx + 1}</i>` });
        L.marker(ll(h.E, h.N), { icon: ic, zIndexOffset: 500 })
          .bindTooltip(`#${idx + 1} · ${dzTxt} (${h.dz < 0 ? 'lost' : 'gained'})`, { direction: 'top', offset: [0, -10] })
          .on('click', () => { select(idx); if (rows[idx]) rows[idx].scrollIntoView({ block: 'nearest' }); })
          .addTo(grp);
      });
      box.querySelector('#hotX').onclick = cancel;
      document.body.appendChild(box);
      stopDrag = wireDrag(box, box.querySelector('.hhd'));
      toast(`Found ${items.length} change hotspots — click any row to inspect or Analyze`, 2800);
    }
    async function scan() {
      const INDEX = getINDEX();
      if (!INDEX) { toast('Open your LiDAR folder first.', 1800); return; }
      if (!CHG.files || !CHG.files.length) {
        toast('Choose a comparison LiDAR folder first', 2600);
        CHG.pick('dir');
        return;
      }
      if (PROF2D) PROF2D.cancel();
      if (BOX2D) BOX2D.cancel();
      if (MEAS2D) MEAS2D.cancel();
      const myGen = ++scanGen;
      scanning = true;
      setBtn('Indexing…');
      try {
        if (CHG.ensureIndexed) await CHG.ensureIndexed();
        if (myGen !== scanGen) return;
        const c = map.getCenter(), [E0, N0] = utm(c.lat, c.lng);
        const overlap = INDEX.tiles.filter(t => CHG.cmpTilesIn(t.x0, t.y0, t.x1, t.y1).length > 0);
        if (!overlap.length) { toast('No overlapping tiles between the two LiDAR folders', 2800); return; }
        overlap.sort((a, b) => Math.hypot((a.x0 + a.x1) / 2 - E0, (a.y0 + a.y1) / 2 - N0) - Math.hypot((b.x0 + b.x1) / 2 - E0, (b.y0 + b.y1) / 2 - N0));
        const MAX_SCAN = PHONE ? 60 : 220;
        const list = overlap.slice(0, MAX_SCAN);
        let next = 0, done = 0;
        const allPeaks = [];
        setBtn(`Scan 0/${list.length}`);
        const conc = Math.min(PHONE ? 4 : 6, list.length);
        await Promise.all(Array.from({ length: conc }, async () => {
          while (myGen === scanGen && next < list.length && getINDEX() === INDEX) {
            const tile = list[next++];
            try {
              const rA = await MAP2D.ovRaster(tile);
              if (myGen !== scanGen) return;
              const chgRec = await MAP2D.ovChange(tile, rA);
              if (myGen !== scanGen) return;
              const peaks = findPeaks(tile, rA, chgRec);
              for (const p of peaks) allPeaks.push(p);
            } catch (e) {}
            done++;
            if (done % 3 === 0 || done === list.length) setBtn(`Scan ${done}/${list.length}`);
          }
        }));
        if (myGen !== scanGen) return;
        allPeaks.sort((a, b) => b.ad - a.ad);
        const top = [];
        for (const p of allPeaks) {
          if (top.every(q => Math.hypot(p.E - q.E, p.N - q.N) >= 140)) {
            top.push({ ...p, site: nearestSite(p.E, p.N) });
            if (top.length >= 12) break;
          }
        }
        showResults(top, list.length, overlap.length);
      } finally {
        if (myGen === scanGen) { scanning = false; setBtn('Hotspots'); }
      }
    }
    function toggle() {
      if (scanning || box) cancel();
      else scan();
    }
    return {
      toggle, cancel,
      get scanning() { return scanning; },
      get open() { return !!box; },
    };
  })();

  return { LMAP, PROF2D, BOX2D, MEAS2D, HOTSPOTS };
}
