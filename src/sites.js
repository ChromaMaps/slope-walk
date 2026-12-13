// ======================================================================
//  Universal CSV / KML / KMZ Site Importer, Editor & Exporter
// ======================================================================
export function createSitesTool(ctx) {
  const {
    $, map, L, proj4, defineEPSG, kv, esc, busy, tick, toast,
    getSITES, setSITES, getSelected, setSelected,
    getWORK_EPSG, getT, getINDEX, getMode, getOrbit, getCamera, getTruck, getHeli,
    getLMAP, heightAt, ll, utm,
    projectSites, markCoverage, renderSites, buildOverlay, drawMini, miniFit, sitesChanged, goSite,
    toggleBig, parseKml, JSZip,
  } = ctx;

  const COLORS = [
    ['', 'Default', '#3aa0e0'],
    ['#3aa0e0', 'Blue', '#3aa0e0'],
    ['#4fd1c5', 'Teal', '#4fd1c5'],
    ['#f2c300', 'Yellow', '#f2c300'],
    ['#f57c00', 'Orange', '#f57c00'],
    ['#e53935', 'Red', '#e53935'],
    ['#2e9e4f', 'Green', '#2e9e4f'],
    ['#ab47bc', 'Purple', '#ab47bc'],
  ];

  let sourceName = 'sites';
  let appendNext = false;
  let cur = null;
  let placing = false;
  let movingSite = null;
  let moveMk = null;
  let ignoreClickUntil = 0;

  // ---- Persistence ----
  function serializeSites() {
    return getSITES().map(s => ({
      name: s.name || '(unnamed)',
      id: s.id || '',
      desc: s.desc || '',
      data: s.data || {},
      folder: s.folder || '',
      color: s.color || '',
      kind: s.kind || 'point',
      geoms: (s.geoms || []).map(g => ({ type: g.type, lonlat: g.lonlat })),
    }));
  }

  function saveSites() {
    const list = getSITES();
    if (!list.length) {
      kv.del('sites_v1').catch(() => {});
      kv.del('kmz').catch(() => {});
      return;
    }
    kv.set('sites_v1', { name: sourceName || 'sites', items: serializeSites() }).catch(() => {});
  }

  function syncStat(fname) {
    if (fname) sourceName = fname;
    const list = getSITES();
    const nPts = list.filter(s => s.kind === 'point').length;
    const nOther = list.length - nPts;
    const st = $('kmzStat');
    if (st) {
      st.innerHTML = list.length
        ? `<b>${list.length}</b> ${list.length === 1 ? 'feature' : 'features'} · ${nPts} ${nPts === 1 ? 'point' : 'points'}${nOther ? ` · ${nOther} line/poly` : ''} · ${esc(sourceName || 'sites')}`
        : 'No sites loaded';
    }
    const show = list.length > 0;
    for (const id of ['clearKmz', 'sitesExpRow']) {
      const el = $(id);
      if (el) el.classList.toggle('hidden', !show);
    }
  }

  function commitAll(refit = false) {
    const list = getSITES();
    list.forEach((s, idx) => { s.i = idx; });
    projectSites();
    markCoverage();
    syncStat();
    renderSites();
    buildOverlay();
    if (refit) miniFit();
    else drawMini();
    sitesChanged();
    saveSites();
  }

  async function restoreSaved() {
    try {
      const saved = await kv.get('sites_v1');
      if (saved && Array.isArray(saved.items) && saved.items.length) {
        const list = saved.items.map((o, i) => ({
          i, name: o.name || '(unnamed)', id: o.id || '', desc: o.desc || '',
          data: o.data || {}, folder: o.folder || '', color: o.color || '',
          kind: o.kind || (o.geoms && o.geoms[0] ? o.geoms[0].type : 'point'),
          geoms: o.geoms || [],
        })).filter(s => s.geoms.length && s.geoms[0].lonlat && s.geoms[0].lonlat.length);
        if (list.length) {
          sourceName = saved.name || 'sites';
          setSITES(list);
          setSelected(null);
          projectSites();
          markCoverage();
          syncStat(sourceName);
          renderSites();
          buildOverlay();
          miniFit();
          sitesChanged();
          return true;
        }
      }
      const k = await kv.get('kmz');
      if (k && k.text) {
        parseKml(k.text, k.name);
        syncStat(k.name);
        return true;
      }
    } catch (e) { console.warn('sites restore', e); }
    return false;
  }

  // ---- RFC-4180 CSV / TSV parser ----
  function detectDelimiter(text) {
    const lines = text.split(/\r\n|\n|\r/).filter(l => l.trim()).slice(0, 6);
    const cands = [',', '\t', ';'];
    let best = ',', bestScore = -1;
    for (const d of cands) {
      const counts = lines.map(l => {
        let c = 0, q = false;
        for (let i = 0; i < l.length; i++) {
          const ch = l[i];
          if (ch === '"') q = !q;
          else if (ch === d && !q) c++;
        }
        return c;
      });
      const min = Math.min(...counts), avg = counts.reduce((a, b) => a + b, 0) / Math.max(1, counts.length);
      const score = min > 0 ? avg * 2 + min : avg * 0.4;
      if (score > bestScore && avg > 0) { bestScore = score; best = d; }
    }
    return best;
  }

  function parseDelimited(raw) {
    const text = String(raw || '').replace(/^\uFEFF/, '');
    const delim = detectDelimiter(text);
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; }
          else q = false;
        } else cell += ch;
      } else {
        if (ch === '"') q = true;
        else if (ch === delim) { row.push(cell.trim()); cell = ''; }
        else if (ch === '\r' || ch === '\n') {
          if (ch === '\r' && text[i + 1] === '\n') i++;
          row.push(cell.trim());
          if (row.some(v => v !== '')) rows.push(row);
          row = []; cell = '';
        } else cell += ch;
      }
    }
    row.push(cell.trim());
    if (row.some(v => v !== '')) rows.push(row);
    return rows;
  }

  const numOf = v => {
    if (v == null || v === '') return NaN;
    const s = String(v).trim().replace(/[°'"]/g, '').replace(/,/g, '');
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  };

  function resolveEpsgVal(v, fallback) {
    if (v == null || v === '') return fallback;
    const s = String(v).trim().toUpperCase();
    const em = s.match(/(\d{4,5})/);
    if (em && +em[1] >= 2000) return +em[1];
    const zm = s.match(/^(\d{1,2})\s*([NS])?$/);
    if (zm) {
      const z = +zm[1], south = zm[2] === 'S';
      if (z >= 1 && z <= 60) return (south ? 32700 : 32600) + z;
    }
    return fallback;
  }

  function autoDetectCsv(rows) {
    if (rows.length < 2) return null;
    const r0 = rows[0];
    // Does row 0 look like headers (mostly non-numeric)?
    const numCount0 = r0.filter(v => Number.isFinite(numOf(v))).length;
    const hasHeader = numCount0 < Math.ceil(r0.length * 0.65);
    const headers = hasHeader ? r0.map((h, i) => h || `Column ${i + 1}`) : r0.map((_, i) => `Column ${i + 1}`);
    const dataRows = hasHeader ? rows.slice(1) : rows;
    const sample = dataRows.slice(0, 30);

    const norm = h => String(h || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const findCol = pats => {
      for (const re of pats) {
        const idx = headers.findIndex(h => re.test(norm(h)));
        if (idx >= 0) return idx;
      }
      return -1;
    };

    const nameIdx = findCol([
      /^(site\s*name|name|site|label|title)$/,
      /^(site\s*id|id|point\s*id|station|hole|bh|borehole|instrument|well|code)$/,
      /(name|site|label|title|station|id)/,
    ]);
    const latIdx = findCol([/^(lat|latitude|lat\s*dd|wgs84\s*lat|y\s*wgs84)$/, /(^|\s)lat(itude)?(\s|$)/]);
    const lonIdx = findCol([/^(lon|lng|long|longitude|lon\s*dd|wgs84\s*lon|x\s*wgs84)$/, /(^|\s)(lon|lng|long|longitude)(\s|$)/]);
    const eIdx = findCol([/^(easting|east|utm\s*e|e|x|x\s*utm|x\s*coord)$/, /(^|\s)(easting|utm\s*e)(\s|$)/]);
    const nIdx = findCol([/^(northing|north|utm\s*n|n|y|y\s*utm|y\s*coord)$/, /(^|\s)(northing|utm\s*n)(\s|$)/]);
    const epsgIdx = findCol([/^(epsg|crs|srid|utm\s*zone|zone)$/]);
    const folderIdx = findCol([/^(folder|category|type|group|class|layer)$/]);
    const descIdx = findCol([/^(description|desc|notes|note|comment|comments|remarks)$/]);
    const colIdx = findCol([/^(color|colour)$/]);

    const colRange = idx => {
      if (idx < 0) return null;
      const vals = sample.map(r => numOf(r[idx])).filter(Number.isFinite);
      if (!vals.length) return null;
      return { n: vals.length, min: Math.min(...vals), max: Math.max(...vals) };
    };

    let crsMode = 'll', xCol = lonIdx, yCol = latIdx, confident = false;
    const latR = colRange(latIdx), lonR = colRange(lonIdx);
    const eR = colRange(eIdx), nR = colRange(nIdx);

    if (latR && lonR && latR.min >= -90 && latR.max <= 90 && lonR.min >= -180 && lonR.max <= 180) {
      crsMode = 'll'; xCol = lonIdx; yCol = latIdx;
      confident = hasHeader && nameIdx >= 0;
    } else if (eR && nR && Math.abs(eR.max) > 180 && Math.abs(nR.max) > 90) {
      crsMode = 'utm'; xCol = eIdx; yCol = nIdx;
      confident = hasHeader && nameIdx >= 0;
    } else if (eR && nR && nR.min >= -90 && nR.max <= 90 && eR.min >= -180 && eR.max <= 180) {
      // X/Y columns actually hold Lon/Lat!
      crsMode = 'll'; xCol = eIdx; yCol = nIdx;
      confident = false;
    } else if (eR && nR) {
      crsMode = 'utm'; xCol = eIdx; yCol = nIdx;
      confident = false;
    }

    return {
      headers, dataRows, hasHeader, confident,
      crsMode, xCol, yCol,
      nameCol: nameIdx >= 0 ? nameIdx : 0,
      epsgCol: epsgIdx,
      folderCol: folderIdx,
      descCol: descIdx,
      colorCol: colIdx,
    };
  }

  function buildSitesFromCsv(parsed, cfg) {
    const { headers, dataRows } = parsed;
    const { crsMode, xCol, yCol, nameCol, folderCol, descCol, colorCol, epsgCol, utmEpsg } = cfg;
    const fallbackEpsg = utmEpsg || getWORK_EPSG();
    const projCache = new Map();
    const toWgs = code => {
      if (projCache.has(code)) return projCache.get(code);
      defineEPSG(code);
      let fn = null;
      try { fn = proj4('EPSG:' + code, 'EPSG:4326'); } catch (e) { fn = null; }
      projCache.set(code, fn);
      return fn;
    };

    const out = [];
    let skipped = 0;
    const coreIdx = new Set([nameCol, xCol, yCol, folderCol, descCol, colorCol].filter(i => i >= 0));

    for (let r = 0; r < dataRows.length; r++) {
      const row = dataRows[r];
      const xv = numOf(row[xCol]), yv = numOf(row[yCol]);
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) { skipped++; continue; }
      let lon, lat;
      if (crsMode === 'll') {
        lon = xv; lat = yv;
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180) { skipped++; continue; }
      } else {
        const code = epsgCol >= 0 ? resolveEpsgVal(row[epsgCol], fallbackEpsg) : fallbackEpsg;
        const fn = toWgs(code);
        if (!fn) { skipped++; continue; }
        [lon, lat] = fn.forward([xv, yv]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) { skipped++; continue; }
      }
      const name = (nameCol >= 0 && row[nameCol]) ? String(row[nameCol]).trim() : `Site ${out.length + 1}`;
      const folder = folderCol >= 0 ? String(row[folderCol] || '').trim() : '';
      const desc = descCol >= 0 ? String(row[descCol] || '').trim() : '';
      let color = colorCol >= 0 ? String(row[colorCol] || '').trim() : '';
      if (color && !/^#[0-9a-f]{6}$/i.test(color)) color = '';
      const data = {};
      for (let c = 0; c < headers.length; c++) {
        if (coreIdx.has(c)) continue;
        const val = row[c];
        if (val != null && val !== '') data[headers[c]] = val;
      }
      out.push({
        i: out.length, name, id: '', desc, data, folder, color,
        kind: 'point', geoms: [{ type: 'point', lonlat: [[lon, lat]] }],
      });
    }
    return { out, skipped };
  }

  function applyImportedSites(out, fname, append, skipped = 0) {
    if (!out.length) {
      toast('No valid coordinates found in that file — check column mapping.', 4000);
      return false;
    }
    if (append && getSITES().length) {
      const merged = [...getSITES(), ...out];
      setSITES(merged);
      sourceName = sourceName ? `${sourceName} + ${fname}` : fname;
    } else {
      setSITES(out);
      setSelected(null);
      sourceName = fname;
    }
    commitAll(true);
    toast(`${append ? 'Added' : 'Loaded'} ${out.length} site${out.length === 1 ? '' : 's'} from ${fname}${skipped ? ` (${skipped} row${skipped === 1 ? '' : 's'} skipped)` : ''}`, 3200);
    return true;
  }

  // ---- CSV Column Mapper Modal (for unusual / headerless CSVs or manual override) ----
  let mapDlg = null;
  function openCsvMapper(parsed, fname, defaultAppend) {
    if (mapDlg) mapDlg.remove();
    const { headers, dataRows } = parsed;
    const opts = (sel, allowNone) =>
      (allowNone ? `<option value="-1"${sel < 0 ? ' selected' : ''}>(none)</option>` : '') +
      headers.map((h, i) => `<option value="${i}"${i === sel ? ' selected' : ''}>${esc(h)}</option>`).join('');

    const workEpsg = getWORK_EPSG();
    const utmZones = [];
    for (let z = 7; z <= 22; z++) utmZones.push([26900 + z, `NAD83 UTM ${z}N (EPSG:${26900 + z})`]);
    if (!utmZones.some(([c]) => c === workEpsg)) utmZones.unshift([workEpsg, `Current CRS (EPSG:${workEpsg})`]);

    mapDlg = document.createElement('div');
    mapDlg.id = 'csvMapDlg';
    mapDlg.innerHTML = `<div class="card">
      <div class="hd"><b>Import CSV · ${esc(fname)}</b><button type="button" id="cmX" title="Cancel (Esc)">✕</button></div>
      <div class="stat">${dataRows.length} rows detected · match your Name and coordinate columns below.</div>
      <div class="cmGrid">
        <label>Name column</label><select id="cmName">${opts(parsed.nameCol, false)}</select>
        <label>Coordinates</label><select id="cmCrs"><option value="ll"${parsed.crsMode === 'll' ? ' selected' : ''}>Latitude / Longitude (WGS84)</option><option value="utm"${parsed.crsMode === 'utm' ? ' selected' : ''}>UTM Easting / Northing</option></select>
        <label id="cmXLbl">${parsed.crsMode === 'll' ? 'Longitude (X)' : 'Easting (X)'}</label><select id="cmXCol">${opts(parsed.xCol >= 0 ? parsed.xCol : 0, false)}</select>
        <label id="cmYLbl">${parsed.crsMode === 'll' ? 'Latitude (Y)' : 'Northing (Y)'}</label><select id="cmYCol">${opts(parsed.yCol >= 0 ? parsed.yCol : Math.min(1, headers.length - 1), false)}</select>
        <label class="cmUtm">UTM Zone / CRS</label><select id="cmEpsg" class="cmUtm">${utmZones.map(([c, l]) => `<option value="${c}"${c === workEpsg ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <label>Category / Folder</label><select id="cmFold">${opts(parsed.folderCol, true)}</select>
        <label>Notes / Description</label><select id="cmDesc">${opts(parsed.descCol, true)}</select>
      </div>
      <div class="cmPrev"><table><thead><tr>${headers.slice(0, 6).map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
        dataRows.slice(0, 3).map(r => `<tr>${headers.slice(0, 6).map((_, i) => `<td>${esc((r[i] || '').slice(0, 28))}</td>`).join('')}</tr>`).join('')
      }</tbody></table></div>
      <div class="ft">
        <label class="cmApp"><input type="checkbox" id="cmAppend"${defaultAppend ? ' checked' : ''}> Add to existing sites</label>
        <div class="row" style="gap:6px"><button type="button" id="cmCancel">Cancel</button><button type="button" id="cmGo" class="pri">Import ${dataRows.length} rows</button></div>
      </div>
    </div>`;
    document.body.appendChild(mapDlg);

    const syncCrs = () => {
      const isUtm = mapDlg.querySelector('#cmCrs').value === 'utm';
      mapDlg.querySelector('#cmXLbl').textContent = isUtm ? 'Easting (X)' : 'Longitude (X)';
      mapDlg.querySelector('#cmYLbl').textContent = isUtm ? 'Northing (Y)' : 'Latitude (Y)';
      mapDlg.querySelectorAll('.cmUtm').forEach(el => el.classList.toggle('hidden', !isUtm));
    };
    syncCrs();
    mapDlg.querySelector('#cmCrs').onchange = syncCrs;
    const close = () => { if (mapDlg) { mapDlg.remove(); mapDlg = null; } };
    mapDlg.querySelector('#cmX').onclick = close;
    mapDlg.querySelector('#cmCancel').onclick = close;
    mapDlg.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') close(); });
    mapDlg.addEventListener('keyup', e => e.stopPropagation());
    mapDlg.querySelector('#cmGo').onclick = () => {
      const cfg = {
        crsMode: mapDlg.querySelector('#cmCrs').value,
        nameCol: +mapDlg.querySelector('#cmName').value,
        xCol: +mapDlg.querySelector('#cmXCol').value,
        yCol: +mapDlg.querySelector('#cmYCol').value,
        folderCol: +mapDlg.querySelector('#cmFold').value,
        descCol: +mapDlg.querySelector('#cmDesc').value,
        colorCol: parsed.colorCol,
        epsgCol: parsed.epsgCol,
        utmEpsg: +mapDlg.querySelector('#cmEpsg').value,
      };
      const append = mapDlg.querySelector('#cmAppend').checked;
      const { out, skipped } = buildSitesFromCsv(parsed, cfg);
      if (applyImportedSites(out, fname, append, skipped)) close();
    };
  }

  // ---- Unified file entry point (.csv, .tsv, .txt, .kml, .kmz) ----
  async function loadFile(file, opts = {}) {
    const append = opts.append ?? appendNext;
    appendNext = false;
    try {
      busy('Reading ' + file.name + '…'); await tick();
      if (/\.(csv|tsv|txt)$/i.test(file.name)) {
        const text = await file.text();
        busy(null);
        const rows = parseDelimited(text);
        if (rows.length < 2) { toast('CSV needs at least a header row and 1 data row.', 3500); return; }
        const parsed = autoDetectCsv(rows);
        if (!parsed) { toast('Could not parse columns in ' + file.name, 3500); return; }
        if (parsed.confident && !opts.forceMap) {
          const { out, skipped } = buildSitesFromCsv(parsed, { ...parsed, utmEpsg: getWORK_EPSG() });
          if (out.length) { applyImportedSites(out, file.name, append, skipped); return; }
        }
        openCsvMapper(parsed, file.name, append);
        return;
      }

      // KML / KMZ
      let text;
      if (/\.kmz$/i.test(file.name)) {
        const zip = await JSZip.loadAsync(file);
        const kmls = Object.keys(zip.files).filter(n => /\.kml$/i.test(n));
        if (!kmls.length) throw new Error('No .kml inside the KMZ.');
        const main = kmls.find(n => /(^|\/)doc\.kml$/i.test(n)) || kmls[0];
        text = await zip.file(main).async('string');
      } else {
        text = await file.text();
      }
      const prev = append ? [...getSITES()] : [];
      parseKml(text, file.name);
      if (append && prev.length) {
        const merged = [...prev, ...getSITES()];
        setSITES(merged);
        sourceName = sourceName ? `${sourceName} + ${file.name}` : file.name;
        commitAll(true);
      } else {
        sourceName = file.name;
        syncStat(file.name);
        saveSites();
      }
    } catch (err) {
      console.error(err);
      toast('Could not read file: ' + err.message, 6000);
    } finally {
      busy(null);
    }
  }

  // ---- Site Editor Card ----
  const ed = document.createElement('div');
  ed.id = 'siteEdCard';
  ed.className = 'hidden';
  ed.innerHTML = `<div class="hd"><b id="seTitle">Edit site</b><span id="seKind" class="k"></span><button type="button" id="seX" title="Close (Esc)">✕</button></div>
    <div class="seGrid">
      <label>Name</label><input type="text" id="seName" placeholder="Site name">
      <label>Category</label><input type="text" id="seFold" placeholder="Folder / category (optional)">
      <label>Color</label><div class="seCols" id="seCols">${COLORS.map(([hex, lbl, sw]) => `<button type="button" data-c="${hex}" title="${lbl}"><i style="background:${sw}"></i></button>`).join('')}</div>
    </div>
    <div id="seCoords">
      <div class="seCoordRow">
        <label>Lat<input type="text" id="seLat" inputmode="decimal"></label>
        <label>Lon<input type="text" id="seLon" inputmode="decimal"></label>
      </div>
      <div class="seCoordRow">
        <label>Easting<input type="text" id="seE" inputmode="decimal"></label>
        <label>Northing<input type="text" id="seN" inputmode="decimal"></label>
        <button type="button" id="seMove" title="Click or drag on the 2D map to relocate">Move</button>
      </div>
    </div>
    <textarea id="seDesc" rows="2" placeholder="Notes / description"></textarea>
    <div id="seExtra" class="seExtra hidden"></div>
    <div class="ft">
      <button type="button" id="seDel" class="danger">Delete</button>
      <div style="display:flex;gap:6px"><button type="button" id="seGo">Go to</button><button type="button" id="seDone" class="pri">Done</button></div>
    </div>`;
  document.body.appendChild(ed);

  function stopMove() {
    if (moveMk) { map.removeLayer(moveMk); moveMk = null; }
    movingSite = null;
    const mb = ed.querySelector('#seMove');
    if (mb) mb.classList.remove('on');
    if (!placing) map.getContainer().style.cursor = '';
  }

  function stopPlace() {
    placing = false;
    const nb = $('addSiteBtn');
    if (nb) nb.classList.remove('on');
    if (!movingSite) map.getContainer().style.cursor = '';
  }

  function fillEditor() {
    if (!cur) return;
    ed.querySelector('#seTitle').textContent = cur.name || 'Edit site';
    ed.querySelector('#seKind').textContent = cur.kind === 'point' ? 'Point' : cur.kind === 'line' ? 'Line' : 'Polygon';
    if (document.activeElement !== ed.querySelector('#seName')) ed.querySelector('#seName').value = cur.name || '';
    if (document.activeElement !== ed.querySelector('#seFold')) ed.querySelector('#seFold').value = cur.folder || '';
    if (document.activeElement !== ed.querySelector('#seDesc')) ed.querySelector('#seDesc').value = cur.desc || '';
    ed.querySelectorAll('#seCols button').forEach(b => b.classList.toggle('on', (b.dataset.c || '') === (cur.color || '')));
    const isPt = cur.kind === 'point' && cur.geoms[0] && cur.geoms[0].lonlat[0];
    ed.querySelector('#seCoords').classList.toggle('hidden', !isPt);
    if (isPt) {
      const [lon, lat] = cur.geoms[0].lonlat[0];
      if (document.activeElement !== ed.querySelector('#seLat')) ed.querySelector('#seLat').value = lat.toFixed(6);
      if (document.activeElement !== ed.querySelector('#seLon')) ed.querySelector('#seLon').value = lon.toFixed(6);
      if (document.activeElement !== ed.querySelector('#seE')) ed.querySelector('#seE').value = isFinite(cur.E) ? cur.E.toFixed(1) : '';
      if (document.activeElement !== ed.querySelector('#seN')) ed.querySelector('#seN').value = isFinite(cur.N) ? cur.N.toFixed(1) : '';
    }
    const ex = ed.querySelector('#seExtra');
    const keys = cur.data ? Object.keys(cur.data).filter(k => cur.data[k] !== '') : [];
    if (keys.length) {
      ex.classList.remove('hidden');
      ex.innerHTML = `<div class="k">Attributes (${keys.length})</div>` +
        keys.slice(0, 8).map(k => `<div><b>${esc(k)}:</b> ${esc(String(cur.data[k]))}</div>`).join('') +
        (keys.length > 8 ? `<div class="k">+${keys.length - 8} more (preserved on export)</div>` : '');
    } else {
      ex.classList.add('hidden');
      ex.innerHTML = '';
    }
  }

  function openEditor(s) {
    if (!s) return;
    stopPlace(); stopMove();
    cur = s;
    setSelected(s);
    ed.classList.remove('hidden');
    fillEditor();
    renderSites();
    drawMini();
  }

  function closeEditor() {
    if (!cur) return;
    stopMove();
    cur = null;
    ed.classList.add('hidden');
  }

  function updatePointLonLat(s, lon, lat) {
    if (!s || s.kind !== 'point' || !Number.isFinite(lon) || !Number.isFinite(lat)) return;
    s.geoms[0].lonlat[0] = [lon, lat];
    commitAll(false);
    if (cur === s) fillEditor();
  }

  function startMoveOnMap() {
    if (!cur || cur.kind !== 'point') return;
    if (movingSite === cur) { stopMove(); return; }
    stopPlace();
    if (!document.body.classList.contains('bigmap')) toggleBig(true);
    movingSite = cur;
    ed.querySelector('#seMove').classList.add('on');
    const [lon, lat] = cur.geoms[0].lonlat[0];
    map.getContainer().style.cursor = 'crosshair';
    moveMk = L.marker([lat, lon], {
      draggable: true,
      icon: L.divIcon({ className: 'seMovePin', iconSize: [22, 22], iconAnchor: [11, 11], html: '<i></i>' }),
    }).addTo(map);
    moveMk.on('drag', ev => {
      const ll0 = ev.target.getLatLng();
      updatePointLonLat(cur, ll0.lng, ll0.lat);
    });
    moveMk.on('dragend', () => { toast('Site moved', 1400); });
    toast('Drag the pulsing target or click anywhere on the map to move this site', 2800);
  }

  ed.querySelector('#seName').addEventListener('input', e => {
    if (!cur) return;
    cur.name = e.target.value.trim() || '(unnamed)';
    ed.querySelector('#seTitle').textContent = cur.name;
    renderSites(); buildOverlay(); drawMini(); saveSites();
  });
  ed.querySelector('#seFold').addEventListener('input', e => {
    if (!cur) return;
    cur.folder = e.target.value.trim();
    renderSites(); saveSites();
  });
  ed.querySelector('#seDesc').addEventListener('input', e => {
    if (!cur) return;
    cur.desc = e.target.value;
    saveSites();
  });
  ed.querySelector('#seCols').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !cur) return; b.blur();
    cur.color = b.dataset.c || '';
    fillEditor(); renderSites(); buildOverlay(); drawMini(); saveSites();
  });
  const applyLLInputs = () => {
    if (!cur || cur.kind !== 'point') return;
    const lat = numOf(ed.querySelector('#seLat').value), lon = numOf(ed.querySelector('#seLon').value);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      updatePointLonLat(cur, lon, lat);
      if (moveMk) moveMk.setLatLng([lat, lon]);
    }
  };
  const applyENInputs = () => {
    if (!cur || cur.kind !== 'point') return;
    const E = numOf(ed.querySelector('#seE').value), N = numOf(ed.querySelector('#seN').value);
    if (Number.isFinite(E) && Number.isFinite(N)) {
      const [lat, lon] = ll(E, N);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        updatePointLonLat(cur, lon, lat);
        if (moveMk) moveMk.setLatLng([lat, lon]);
      }
    }
  };
  ed.querySelector('#seLat').addEventListener('change', applyLLInputs);
  ed.querySelector('#seLon').addEventListener('change', applyLLInputs);
  ed.querySelector('#seE').addEventListener('change', applyENInputs);
  ed.querySelector('#seN').addEventListener('change', applyENInputs);
  ed.querySelector('#seMove').onclick = e => { e.currentTarget.blur(); startMoveOnMap(); };
  ed.querySelector('#seX').onclick = closeEditor;
  ed.querySelector('#seDone').onclick = closeEditor;
  ed.querySelector('#seGo').onclick = e => {
    e.currentTarget.blur();
    if (!cur) return;
    const s = cur;
    if (document.body.classList.contains('bigmap') && isFinite(s.E) && isFinite(s.N)) {
      map.setView(ll(s.E, s.N), Math.max(map.getZoom(), 15), { animate: true });
    } else {
      goSite(s);
    }
  };
  ed.querySelector('#seDel').onclick = e => {
    e.currentTarget.blur();
    if (!cur) return;
    const s = cur, list = getSITES(), idx = list.indexOf(s);
    closeEditor();
    if (idx >= 0) {
      list.splice(idx, 1);
      if (getSelected() === s) setSelected(null);
      commitAll(false);
      toast(`Deleted "${s.name}"`, 1600);
    }
  };
  ed.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') closeEditor(); });
  ed.addEventListener('keyup', e => e.stopPropagation());

  // ---- Add New Site ----
  function addPointAt(lon, lat) {
    const list = getSITES();
    const s = {
      i: list.length,
      name: `Site ${list.length + 1}`,
      id: '', desc: '', data: {}, folder: '', color: '#4fd1c5',
      kind: 'point', geoms: [{ type: 'point', lonlat: [[lon, lat]] }],
    };
    list.push(s);
    if (!sourceName || sourceName === 'sites') sourceName = 'custom_sites';
    commitAll(false);
    openEditor(s);
    setTimeout(() => { const ni = ed.querySelector('#seName'); if (ni) { ni.focus(); ni.select(); } }, 30);
    return s;
  }

  function startNewSite() {
    if (placing) { stopPlace(); return; }
    stopMove();
    const T = getT();
    // In 3D with terrain loaded and map closed: drop right at current 3D view/vehicle
    if (!document.body.classList.contains('bigmap') && T) {
      const mode = getMode(), truck = getTruck(), heli = getHeli(), orbit = getOrbit(), cam = getCamera();
      let x = 0, zz = 0;
      if (mode === 'drive' && truck) { x = truck.pos.x; zz = truck.pos.z; }
      else if (mode === 'heli' && heli) { x = heli.pos.x; zz = heli.pos.z; }
      else if (mode === 'orbit' && orbit) { x = orbit.target.x; zz = orbit.target.z; }
      else if (cam) { x = cam.position.x; zz = cam.position.z; }
      const [lat, lon] = ll(x + T.cx, T.cy - zz);
      addPointAt(lon, lat);
      toast('New site placed at 3D view — edit details & export anytime', 2200);
      return;
    }
    if (!document.body.classList.contains('bigmap')) toggleBig(true);
    placing = true;
    const nb = $('addSiteBtn');
    if (nb) nb.classList.add('on');
    map.getContainer().style.cursor = 'crosshair';
    toast('Click anywhere on the map to place a new site (Esc to cancel)', 2600);
  }

  function onMapClick(latlng) {
    if (movingSite && movingSite.kind === 'point') {
      updatePointLonLat(movingSite, latlng.lng, latlng.lat);
      if (moveMk) moveMk.setLatLng(latlng);
      ignoreClickUntil = performance.now() + 250;
      toast('Site relocated', 1400);
      return true;
    }
    if (placing) {
      stopPlace();
      ignoreClickUntil = performance.now() + 250;
      addPointAt(latlng.lng, latlng.lat);
      return true;
    }
    return false;
  }

  // ---- Exporters: CSV & KMZ ----
  const stamp = () => { const d = new Date(), z = v => String(v).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; };
  const baseSlug = () => (sourceName || 'sites').replace(/\.(csv|tsv|txt|kml|kmz)$/i, '').replace(/[^\w.\-]+/g, '_').slice(0, 48) || 'sites';
  function downloadBlob(blob, fname) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  const csvEsc = v => { const t = String(v ?? ''); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const xmlEsc = t => String(t ?? '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);

  function sampleElev(E, N) {
    if (!Number.isFinite(E) || !Number.isFinite(N)) return NaN;
    const z1 = heightAt ? heightAt(E, N) : NaN;
    if (Number.isFinite(z1)) return z1;
    const lmap = getLMAP ? getLMAP() : null;
    const sp = lmap && lmap.sampleAt ? lmap.sampleAt(E, N) : null;
    return sp && Number.isFinite(sp.z) ? sp.z : NaN;
  }

  function exportCsv() {
    const list = getSITES();
    if (!list.length) return toast('No sites to export', 1600);
    const core = ['Name', 'Folder', 'Kind', 'Description', 'Latitude', 'Longitude', 'Easting', 'Northing', 'EPSG', 'Elevation_m', 'Color'];
    const coreLow = new Set(core.map(k => k.toLowerCase()));
    const extraKeys = [];
    for (const s of list) {
      if (!s.data) continue;
      for (const k of Object.keys(s.data)) {
        if (!coreLow.has(k.toLowerCase()) && !extraKeys.includes(k)) extraKeys.push(k);
      }
    }
    const epsg = getWORK_EPSG();
    const rows = [[...core, ...extraKeys]];
    for (const s of list) {
      const [lat, lon] = Number.isFinite(s.E) && Number.isFinite(s.N)
        ? ll(s.E, s.N)
        : (s.geoms[0] && s.geoms[0].lonlat[0] ? [s.geoms[0].lonlat[0][1], s.geoms[0].lonlat[0][0]] : [NaN, NaN]);
      const z = sampleElev(s.E, s.N);
      rows.push([
        s.name || '', s.folder || '', s.kind || 'point', s.desc || '',
        Number.isFinite(lat) ? lat.toFixed(7) : '',
        Number.isFinite(lon) ? lon.toFixed(7) : '',
        Number.isFinite(s.E) ? s.E.toFixed(2) : '',
        Number.isFinite(s.N) ? s.N.toFixed(2) : '',
        epsg,
        Number.isFinite(z) ? z.toFixed(2) : '',
        s.color || '',
        ...extraKeys.map(k => (s.data && s.data[k] != null) ? s.data[k] : ''),
      ]);
    }
    const text = '\uFEFF' + rows.map(r => r.map(csvEsc).join(',')).join('\r\n') + '\r\n';
    const fname = `${baseSlug()}_${stamp()}.csv`;
    downloadBlob(new Blob([text], { type: 'text/csv;charset=utf-8' }), fname);
    toast(`Exported ${list.length} sites → ${fname}`, 2200);
  }

  async function exportKmz() {
    const list = getSITES();
    if (!list.length) return toast('No sites to export', 1600);
    const kmlColor = hex => {
      const c = (hex || '#3aa0e0').replace('#', '');
      if (c.length !== 6) return 'ffe0a03a';
      return 'ff' + c.slice(4, 6) + c.slice(2, 4) + c.slice(0, 2);
    };
    const palette = [...new Set(list.map(s => s.color || (s.kind === 'line' ? '#e8603c' : s.kind === 'poly' ? '#4fd1c5' : '#3aa0e0')))];
    const stylesXml = palette.map((c, i) =>
      `<Style id="s${i}">` +
      `<IconStyle><color>${kmlColor(c)}</color><scale>1.05</scale><Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-circle.png</href></Icon></IconStyle>` +
      `<LineStyle><color>${kmlColor(c)}</color><width>2.5</width></LineStyle>` +
      `<PolyStyle><color>44${kmlColor(c).slice(2)}</color></PolyStyle>` +
      `</Style>`
    ).join('\n');

    const epsg = getWORK_EPSG();
    const pmOf = s => {
      const col = s.color || (s.kind === 'line' ? '#e8603c' : s.kind === 'poly' ? '#4fd1c5' : '#3aa0e0');
      const si = palette.indexOf(col);
      const z = sampleElev(s.E, s.N);
      const ex = [];
      if (Number.isFinite(s.E)) ex.push(`<Data name="easting"><value>${s.E.toFixed(2)}</value></Data>`);
      if (Number.isFinite(s.N)) ex.push(`<Data name="northing"><value>${s.N.toFixed(2)}</value></Data>`);
      ex.push(`<Data name="epsg"><value>${epsg}</value></Data>`);
      if (Number.isFinite(z)) ex.push(`<Data name="elevation_m"><value>${z.toFixed(2)}</value></Data>`);
      if (s.color) ex.push(`<Data name="color"><value>${xmlEsc(s.color)}</value></Data>`);
      if (s.data) {
        for (const [k, v] of Object.entries(s.data)) {
          if (v != null && v !== '') ex.push(`<Data name="${xmlEsc(k)}"><value>${xmlEsc(v)}</value></Data>`);
        }
      }
      const geomXml = g => {
        const coords = g.lonlat.map(([lo, la]) => `${lo.toFixed(7)},${la.toFixed(7)},0`).join(' ');
        if (g.type === 'point') return `<Point><altitudeMode>clampToGround</altitudeMode><coordinates>${coords}</coordinates></Point>`;
        if (g.type === 'line') return `<LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString>`;
        const ring = g.lonlat.length && (g.lonlat[0][0] !== g.lonlat.at(-1)[0] || g.lonlat[0][1] !== g.lonlat.at(-1)[1])
          ? [...g.lonlat, g.lonlat[0]] : g.lonlat;
        const rCoords = ring.map(([lo, la]) => `${lo.toFixed(7)},${la.toFixed(7)},0`).join(' ');
        return `<Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>${rCoords}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
      };
      const bodyG = s.geoms.length === 1 ? geomXml(s.geoms[0]) : `<MultiGeometry>${s.geoms.map(geomXml).join('')}</MultiGeometry>`;
      return `<Placemark><name>${xmlEsc(s.name)}</name>${s.desc ? `<description>${xmlEsc(s.desc)}</description>` : ''}<styleUrl>#s${si}</styleUrl><ExtendedData>${ex.join('')}</ExtendedData>${bodyG}</Placemark>`;
    };

    // Group by folder
    const groups = new Map();
    for (const s of list) {
      const f = s.folder || '';
      if (!groups.has(f)) groups.set(f, []);
      groups.get(f).push(s);
    }
    const bodyXml = [...groups.entries()].map(([f, items]) =>
      f ? `<Folder><name>${xmlEsc(f)}</name>\n${items.map(pmOf).join('\n')}\n</Folder>` : items.map(pmOf).join('\n')
    ).join('\n');

    const kml = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document><name>${xmlEsc(sourceName || 'Slope Walk Sites')}</name>\n${stylesXml}\n${bodyXml}\n</Document>\n</kml>\n`;
    const zip = new JSZip();
    zip.file('doc.kml', kml);
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    const fname = `${baseSlug()}_${stamp()}.kmz`;
    downloadBlob(blob, fname);
    toast(`Exported ${list.length} sites → ${fname}`, 2200);
  }

  // ---- Wire up Sites panel buttons ----
  if ($('addSiteBtn')) $('addSiteBtn').onclick = e => { e.currentTarget.blur(); startNewSite(); };
  if ($('appendSiteBtn')) $('appendSiteBtn').onclick = e => { e.currentTarget.blur(); appendNext = true; $('kmzIn').click(); };
  if ($('expSiteCsv')) $('expSiteCsv').onclick = e => { e.currentTarget.blur(); exportCsv(); };
  if ($('expSiteKmz')) $('expSiteKmz').onclick = e => { e.currentTarget.blur(); exportKmz(); };

  addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.target.closest('input,textarea,select')) {
      if (placing) { stopPlace(); return; }
      if (movingSite) { stopMove(); return; }
      if (cur) closeEditor();
    }
  });

  return {
    loadFile,
    openEditor,
    closeEditor,
    exportCsv,
    exportKmz,
    restoreSaved,
    saveSites,
    syncStat,
    onMapClick,
    cancelModes: () => { stopPlace(); stopMove(); },
    consumeClick: () => performance.now() < ignoreClickUntil,
    get busy() { return placing || !!movingSite; },
    get editing() { return !!cur; },
  };
}
