// ======================================================================
//  2D LiDAR Map Suite (src/lidar2d.js)
//  Exports createLidar2D(ctx) -> { LMAP, PROF2D, BOX2D }
//    - LMAP:   2D LiDAR canvas overlay on Leaflet (hillshade, slope, change, photos)
//    - PROF2D: 2D cross-section profile (Elevation + Before/After Δz strip)
//    - BOX2D:  Drag-to-draw custom rectangular area loader on 2D LiDAR
// ======================================================================
export function createLidar2D(ctx) {
  const {
    $, map, L, PHONE, utm, ll, tilesIn, makeTexture, tick, esc, toggleBig,
    flyToLL, covLayer, drawMini, heightAt, cellVal, loadArea, applyColour,
    toast, PIN, PHOTOS, CHG, MAP2D, getT, getINDEX, getLoading,
  } = ctx;

  let PROF2D, BOX2D;

  // ---- LMAP: LiDAR layer on Leaflet (exact view sync with satellite + full-map Hillshade/Slope + Sat blend + Analyze View) ----
  const LMAP = (() => {
    let on = false, loaded = null, building = false, dirty = false, pane = null, cv = null, gctx = null, phL = null, phFor = null, zooming = false, idxFor = null, shrinkT = 0;
    let alpha = 1;
    try { const a0 = parseFloat(localStorage.getItem('sw.lidAlpha')); if (isFinite(a0)) alpha = Math.max(0.15, Math.min(1, a0)); } catch (e) {}
    const srcs = new Map(), SRCS_MAX = PHONE ? 120 : 400;
    const cornersOf = (x0, y0, x1, y1) => ({ nw: ll(x0, y1), ne: ll(x1, y1), sw: ll(x0, y0), se: ll(x1, y0) });
    function freeLoaded() {
      if (loaded && loaded.cv) { loaded.cv.width = 0; loaded.cv.height = 0; }
      loaded = null;
    }
    function putSrc(t, rec) {
      if (srcs.has(t)) srcs.delete(t);
      srcs.set(t, { r: rec, ...cornersOf(t.x0, t.y0, t.x1, t.y1) });
      while (srcs.size > SRCS_MAX) {
        const oldestKey = srcs.keys().next().value;
        srcs.delete(oldestKey);
      }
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
      const wasChg = $('colour').value === 'chg';
      const ok = await loadArea(E, N, Math.max(x1 - x0, y1 - y0) / 2, false, null, win);
      if (!ok) return;
      $('colour').value = 'chg';
      if (!wasChg) await applyColour('chg');
      if (on) { freeLoaded(); gather(); drawMini(); }
    }
    function mount() {
      if (pane) return;
      pane = map.createPane('lidarPane'); pane.style.zIndex = 250; pane.style.pointerEvents = 'none';
      cv = document.createElement('canvas'); cv.id = 'lmapCv'; cv.className = 'leaflet-zoom-animated'; cv.style.cssText = 'position:absolute;opacity:0;transition:opacity .25s'; pane.appendChild(cv); gctx = cv.getContext('2d');
      map.on('zoomanim', e => { if (!on) return; zooming = true; const sc = map.getZoomScale(e.zoom, map.getZoom()), off = map._latLngToNewLayerPoint(map.containerPointToLatLng([0, 0]), e.zoom, e.center); L.DomUtil.setTransform(cv, off, sc); });
      map.on('zoomend', () => { zooming = false; redraw(); if (on) covVis(); });
      map.on('move resize viewreset', () => { if (!zooming) redraw(); }); map.on('moveend', () => on && gather());
    }
    async function gather() {
      const INDEX = getINDEX(), T = getT();
      if (!INDEX || building) return; building = true;
      if (idxFor !== INDEX) { srcs.clear(); idxFor = INDEX; }
      try {
        const kind = $('colour').value === 'img' ? 'hill' : $('colour').value, key = T ? T.x0 + ',' + T.y0 + ',' + T.x1 + ',' + T.y1 + ',' + kind + ',' + (kind === 'chg' ? CHG.opacity + ',' : '') + (T.CH ? CHG.view() && T.CH.vk : '') : '';
        if (!T) freeLoaded();
        else if (!loaded || loaded.key !== key) {
          freeLoaded();
          let tx; try { tx = makeTexture(kind); } catch (e) { console.warn('lidar map colour', kind, e); tx = makeTexture('hill'); }
          loaded = { key, cv: tx.image, ...cornersOf(T.x0, T.y0, T.x1, T.y1) };
          tx.dispose();
        }
        draw();
        const c = map.getCenter(), [E, N] = utm(c.lat, c.lng), vb = map.getBounds(), cs = [vb.getNorthWest(), vb.getNorthEast(), vb.getSouthWest(), vb.getSouthEast()].map(q => utm(q.lat, q.lng));
        const xs = cs.map(q => q[0]), ys = cs.map(q => q[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const list = tilesIn(x0, y0, x1, y1).filter(t => !srcs.has(t)).sort((a, b) => Math.hypot((a.x0 + a.x1) / 2 - E, (a.y0 + a.y1) / 2 - N) - Math.hypot((b.x0 + b.x1) / 2 - E, (b.y0 + b.y1) / 2 - N)).slice(0, PHONE ? 60 : 160);
        for (let i = 0; i < list.length && on; i++) { try { const r = await MAP2D.ovRaster(list[i]); if (on && getINDEX() === INDEX) { putSrc(list[i], r); redraw(); } } catch (e) { console.warn('lidar map tile', list[i].name, e); } if (i % 2) await tick(); }
        draw();
      } finally { building = false; if (dirty && on) { dirty = false; gather(); } }
    }
    function draw() {
      if (!on || !cv) return; const sz = map.getSize(), dpr = Math.min(2, devicePixelRatio || 1);
      L.DomUtil.setPosition(cv, map.containerPointToLayerPoint([0, 0]));
      if (cv.width !== Math.round(sz.x * dpr) || cv.height !== Math.round(sz.y * dpr)) { cv.width = Math.round(sz.x * dpr); cv.height = Math.round(sz.y * dpr); cv.style.width = sz.x + 'px'; cv.style.height = sz.y + 'px'; }
      gctx.setTransform(1, 0, 0, 1, 0, 0); gctx.clearRect(0, 0, cv.width, cv.height); gctx.imageSmoothingEnabled = true;
      const wantSlope = $('colour').value === 'slope' && typeof MAP2D.ovSlope === 'function';
      for (const s of srcs.values()) {
        const tileCv = wantSlope ? MAP2D.ovSlope(s.r) : s.r.cv;
        blit(s, tileCv, sz, dpr);
      }
      if (loaded) blit(loaded, loaded.cv, sz, dpr);
      gctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    function blit(s, tileCv, sz, dpr) {
      if (!tileCv || !tileCv.width || !tileCv.height) return;
      const pt = latlng => { const q = map.latLngToContainerPoint(latlng); return { x: q.x * dpr, y: q.y * dpr }; };
      const a = pt(s.nw), b = pt(s.ne), c = pt(s.sw), d = pt(s.se);
      const W = sz.x * dpr, H = sz.y * dpr;
      if (Math.max(a.x, b.x, c.x, d.x) < 0 || Math.min(a.x, b.x, c.x, d.x) > W || Math.max(a.y, b.y, c.y, d.y) < 0 || Math.min(a.y, b.y, c.y, d.y) > H) return;
      const w = tileCv.width, h = tileCv.height;
      gctx.setTransform((b.x - a.x) / w, (b.y - a.y) / w, (c.x - a.x) / h, (c.y - a.y) / h, a.x, a.y); gctx.drawImage(tileCv, 0, 0);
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
        cancelAnimationFrame(mt);
        PROF2D.cancel(); BOX2D.cancel();
        freeLoaded();
        shrinkT = setTimeout(() => { if (!on && cv) { cv.width = 0; cv.height = 0; } }, 300);
      }
      if (v) { draw(); gather().catch(e => console.warn('lidar map', e)); setTimeout(redraw, 300); }
      if (instant) requestAnimationFrame(() => { if (cv) cv.style.transition = 'opacity .25s'; });
    }
    addEventListener('pagehide', () => { clearTimeout(shrinkT); freeLoaded(); srcs.clear(); if (cv) { cv.width = 0; cv.height = 0; } });
    return { setOn, setAlpha, analyzeView, photos, get alpha() { return alpha; }, get on() { return on; }, get n() { return srcs.size; }, get busy() { return building; }, refresh: () => { freeLoaded(); if (!on) return; if (building) dirty = true; else gather(); } };
  })();

  // ---- PROF2D: 2D LiDAR cross-section profile (Elevation + Before/After Change) ----
  PROF2D = (() => {
    let armed = false, ptA = null, prevLine = null, tracker = null, box = null, pts = [], stopDrag = null;
    const grp = L.layerGroup();

    function clearMap() {
      grp.clearLayers();
      if (map.hasLayer(grp)) map.removeLayer(grp);
      prevLine = null; tracker = null; ptA = null;
    }
    function closeBox() {
      if (stopDrag) { stopDrag(); stopDrag = null; }
      if (box) { box.remove(); box = null; }
    }
    function setCursor(c) { if (map.getContainer) map.getContainer().style.cursor = c; }
    function cancel() {
      armed = false; setCursor('');
      clearMap(); closeBox(); pts = [];
    }
    function toggle(force) {
      const next = force !== undefined ? !!force : !armed;
      if (next) {
        if (!getT()) { toast('Load an area first (click a spot or drag a Box) to plot a profile', 2600); return; }
        BOX2D.cancel();
        if (CHG && CHG.armed) CHG.arm(false);
        PIN.hide();
        clearMap(); closeBox();
        armed = true; setCursor('crosshair');
        toast('Click start (A) and end (B) points on the 2D LiDAR map for a cross-section profile', 2600);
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

    function onMapClick(latlng) {
      if (!armed) return;
      const [E, N] = utm(latlng.lat, latlng.lng);
      if (!ptA) {
        if (!map.hasLayer(grp)) grp.addTo(map);
        ptA = { E, N, ll: latlng };
        L.circleMarker(latlng, { radius: 5.5, color: '#fff', weight: 2, fillColor: '#4fd1c5', fillOpacity: 1, interactive: false }).addTo(grp);
        return;
      }
      const len = Math.hypot(E - ptA.E, N - ptA.N);
      if (len < 1) return;
      armed = false; setCursor('');
      if (prevLine) { grp.removeLayer(prevLine); prevLine = null; }
      L.polyline([ptA.ll, latlng], { color: '#4fd1c5', weight: 2.5, interactive: false }).addTo(grp);
      L.circleMarker(latlng, { radius: 5.5, color: '#fff', weight: 2, fillColor: '#ff9f6b', fillOpacity: 1, interactive: false }).addTo(grp);
      tracker = L.circleMarker(ptA.ll, { radius: 6, color: '#fff', weight: 2, fillColor: '#ffd27a', fillOpacity: 1, interactive: false });
      buildProfile(ptA.E, ptA.N, E, N, len);
    }

    function buildProfile(E0, N0, E1, N1, len) {
      const T = getT();
      if (!T) { clearMap(); return; }
      const Nsamp = Math.max(40, Math.min(240, Math.round(len / Math.max(0.5, T.cell * 0.8))));
      const hasCH = !!(T && T.CH && $('colour').value === 'chg');
      const chView = hasCH ? CHG.view() : null;
      const medOff = hasCH && CHG.align ? T.CH.med : 0;
      const samples = [];
      let zmin = Infinity, zmax = -Infinity, maxGain = 0, maxLoss = 0, validN = 0;

      for (let i = 0; i <= Nsamp; i++) {
        const f = i / Nsamp, E = E0 + (E1 - E0) * f, N = N0 + (N1 - N0) * f, d = len * f;
        const zLoaded = heightAt(E, N);
        const gx = cellVal(T.GX, E, N), gy = cellVal(T.GY, E, N);
        const slope = isFinite(gx) && isFinite(gy) ? Math.atan(Math.hypot(gx, gy)) * 57.29578 : NaN;
        let zNew = zLoaded, zOld = NaN, dz = NaN;
        if (isFinite(zLoaded)) {
          validN++;
          if (hasCH) {
            const c = Math.floor((E - T.x0) / T.cell), r = Math.floor((T.y1 - N) / T.cell);
            if (c >= 0 && r >= 0 && c < T.nx && r < T.ny) {
              const idx = r * T.nx + c, dRaw = T.CH.D[idx];
              const dShown = chView ? chView[idx] * CHG.sign : NaN;
              if (dRaw === dRaw) {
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
      if (validN < 2) { toast('Profile line does not cross the loaded LiDAR area', 2200); clearMap(); return; }
      pts = samples;
      renderChart(len, zmin, zmax, hasCH, maxGain, maxLoss);
    }

    function renderChart(len, zmin, zmax, hasCH, maxGain, maxLoss) {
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
      const meta = hasCH
        ? `Relief ${(zmax - zmin).toFixed(1)} m · <span style="color:#4fd1c5">${lblNew}</span> vs <span style="color:#b8c7d1">${lblOld}</span> · <span style="color:#ff8a7a">+${maxGain.toFixed(2)} m</span> / <span style="color:#8fb4ff">${maxLoss.toFixed(2)} m</span>`
        : `Relief ${(zmax - zmin).toFixed(1)} m · ${zmin.toFixed(1)}–${zmax.toFixed(1)} m`;

      const yTicks = [hi, (lo + hi) / 2, lo].map(z =>
        `<line x1="${pl}" y1="${sy(z).toFixed(1)}" x2="${W - pr}" y2="${sy(z).toFixed(1)}" stroke="rgba(255,255,255,.09)" stroke-width="1"/>` +
        `<text x="${pl - 5}" y="${(sy(z) + 3.5).toFixed(1)}" text-anchor="end" fill="#8f9ba2" font-size="10">${z.toFixed(1)}</text>`).join('');
      const xTicks = [0, len / 2, len].map(d =>
        `<text x="${sx(d).toFixed(1)}" y="${H - 5}" text-anchor="${d === 0 ? 'start' : d === len ? 'end' : 'middle'}" fill="#8f9ba2" font-size="10">${d < 1000 ? d.toFixed(0) + ' m' : (d / 1000).toFixed(2) + ' km'}</text>`).join('');

      box = document.createElement('div');
      box.id = 'profBox';
      box.innerHTML = `<div class="phd" title="Drag to move"><span style="color:#6f808a;letter-spacing:-1px">⋮⋮</span><b>Profile · ${len < 1000 ? len.toFixed(0) + ' m' : (len / 1000).toFixed(2) + ' km'}</b><span class="pmeta">${meta}</span><div class="pbtns"><button type="button" id="profNew">New line</button><button type="button" id="profX">✕</button></div></div>
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          ${yTicks}${xTicks}
          ${fillArea ? `<path d="${fillArea}" fill="rgba(79,209,197,.16)"/>` : ''}
          ${bands}
          ${pOld ? `<path d="${pOld}" fill="none" stroke="rgba(220,232,240,.65)" stroke-width="1.6" stroke-dasharray="4 3"/>` : ''}
          <path d="${pNew}" fill="none" stroke="#4fd1c5" stroke-width="2.2"/>
          ${dzSvg}
          <line id="profCur" x1="-10" y1="${pt}" x2="-10" y2="${H - pb}" stroke="rgba(255,210,122,.85)" stroke-width="1.2"/>
          <circle id="profDot" cx="-10" cy="-10" r="3.8" fill="#ffd27a" stroke="#0d1418" stroke-width="1.2"/>
        </svg>
        <div class="pread" id="profRead">Hover along the profile to inspect distance, elevation, slope${hasCH ? ', and Before/After Δz' : ''}.</div>`;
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
        };
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); stopDrag = null; };
        stopDrag = up;
        addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
      });

      box.querySelector('#profX').onclick = e => { e.currentTarget.blur(); cancel(); };
      box.querySelector('#profNew').onclick = e => { e.currentTarget.blur(); toggle(true); };
      const svg = box.querySelector('svg'), curL = box.querySelector('#profCur'), dot = box.querySelector('#profDot'), rd = box.querySelector('#profRead');

      svg.addEventListener('pointermove', e => {
        const r = svg.getBoundingClientRect(), fx = ((e.clientX - r.left) / r.width * W - pl) / pw;
        const idx = Math.max(0, Math.min(pts.length - 1, Math.round(fx * (pts.length - 1))));
        const p = pts[idx];
        const cx = sx(p.d);
        curL.setAttribute('x1', cx); curL.setAttribute('x2', cx);
        if (isFinite(p.zNew)) { dot.setAttribute('cx', cx); dot.setAttribute('cy', sy(p.zNew)); }
        if (tracker) { tracker.setLatLng(ll(p.E, p.N)); if (!grp.hasLayer(tracker)) tracker.addTo(grp); }
        const bits = [`<b>${p.d.toFixed(1)} m</b>`];
        if (isFinite(p.zNew)) bits.push(`${hasCH ? lblNew + ': ' : 'Elev '}${p.zNew.toFixed(2)} m`);
        if (hasCH && isFinite(p.zOld)) bits.push(`${lblOld}: ${p.zOld.toFixed(2)} m`);
        if (hasCH && isFinite(p.dz)) bits.push(`Δ <b style="color:${p.dz < 0 ? '#8fb4ff' : '#ff8a7a'}">${p.dz >= 0 ? '+' : '−'}${Math.abs(p.dz).toFixed(2)} m</b>`);
        if (isFinite(p.slope)) bits.push(`Slope ${p.slope.toFixed(1)}°`);
        rd.innerHTML = bits.join(' · ');
      });
      svg.addEventListener('pointerleave', () => {
        curL.setAttribute('x1', -10); curL.setAttribute('x2', -10); dot.setAttribute('cx', -10);
        if (tracker && grp.hasLayer(tracker)) grp.removeLayer(tracker);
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
      const ok = await loadArea(E, N, R, false, null, win);
      if (!ok) return;
      if (change) {
        $('colour').value = 'chg';
        if (!CHG.files.length) { toast('Choose a comparison LiDAR folder for Change Detection', 3200); CHG.pick('dir'); }
        else if (!wasChg) await applyColour('chg');
      }
      if (stay2d && LMAP.on) { LMAP.refresh(); drawMini(); PIN.hide(); }
    }

    const mc = map.getContainer();
    mc.addEventListener('mousedown', e => {
      if (!LMAP.on || !getINDEX() || e.button !== 0) return;
      if (!armed && !e.shiftKey) return;
      if (e.target.closest('.leaflet-tooltip,button,input,select,#mapHead,#profBox,#mapAct')) return;
      e.preventDefault(); e.stopPropagation();
      if (PROF2D.armed) PROF2D.toggle(false);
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

  return { LMAP, PROF2D, BOX2D };
}
