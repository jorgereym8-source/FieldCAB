'use strict';
const APP_VERSION = '1.0.2';
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const PALETTE = ['#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#bfef45', '#fabed4', '#469990', '#dcbeff', '#9a6324', '#fffac8', '#800000', '#aaffc3', '#808000', '#ffd8b1', '#000075', '#a9a9a9'];
const RAMP = ['#ffffb2', '#fecc5c', '#fd8d3c', '#f03b20', '#bd0026'];
const EMPTY = '(vacío)';

// ---------------- estado ----------------
let project = { fieldcab: 1, layers: [], basemap: 'grafcan', view: null };
let areas = [];
let sel = null;            // {lid, fid}
let editMode = false;
let selVertex = -1;
let draw = null;           // {lid, type, coords:[], tmp}
let gps = null;            // {lat, lng, acc}
let follow = false;
const undoStack = [];

const map = L.map('map', { zoomControl: false, preferCanvas: true, attributionControl: true, maxZoom: 22, tap: false });
const renderer = L.canvas({ tolerance: 10 });
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
let baseLayer = null;
const layerGroups = {};    // lid -> L.LayerGroup
const featLayers = {};     // fid -> [leaflet layers]
const editLayer = L.layerGroup().addTo(map);
const areaLayer = L.layerGroup();
let gpsMarker = null, gpsCircle = null;
let lastFeatClick = 0;

// ---------------- utilidades ----------------
function toast(msg, ms) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, ms || 2600);
}
const L_ = id => project.layers.find(l => l.id === id);
function F_(lid, fid) { const l = L_(lid); return l && l.features.find(f => f.id === fid); }
let saveT = null;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => Store.set('project', project).catch(e => toast('Error al guardar: ' + e.message)), 300);
}
function snapshot() {
  undoStack.push(JSON.stringify(project.layers));
  if (undoStack.length > 30) undoStack.shift();
  $('#btnUndo').hidden = false;
}
function undo() {
  if (!undoStack.length) return;
  project.layers = JSON.parse(undoStack.pop());
  $('#btnUndo').hidden = !undoStack.length;
  if (sel && !F_(sel.lid, sel.fid)) { sel = null; closeSheet(); }
  renderAll(); save();
  if (sel && $('#sheet').dataset.kind === 'feature') openFeature(sel.lid, sel.fid, true);
  toast('Deshecho');
}
function valKey(v) { return v == null || String(v).trim() === '' ? EMPTY : String(v).trim(); }
function stamp() { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; }
function safeName(s) { return String(s).replace(/\.(kml|kmz|zip|shp|geojson|json)$/i, '').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'capa'; }

async function saveFile(name, content, mime) {
  const blob = new Blob([content], { type: mime });
  const file = new File([blob], name, { type: mime });
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

// ---------------- estilo ----------------
function numericField(layer, key) {
  let any = false;
  for (const f of layer.features) { const v = f.props[key]; if (v == null || String(v).trim() === '') continue; if (!Geo.isNum(v)) return false; any = true; }
  return any;
}
function gradBreaks(layer, key) {
  const vals = layer.features.map(f => f.props[key]).filter(Geo.isNum).map(v => parseFloat(String(v).replace(',', '.')));
  if (!vals.length) return null;
  const min = Math.min(...vals), max = Math.max(...vals);
  const step = (max - min) / RAMP.length || 1;
  return RAMP.map((c, i) => ({ c, from: min + i * step, to: i === RAMP.length - 1 ? max : min + (i + 1) * step }));
}
function catColor(layer, v) {
  const st = layer.style;
  if (!st.catColors[v]) { const used = Object.keys(st.catColors).length; st.catColors[v] = PALETTE[used % PALETTE.length]; }
  return st.catColors[v];
}
function colorOf(layer, f, breaks) {
  const st = layer.style;
  if (st.mode === 'single') return st.color;
  if (st.mode === 'cat' && st.field) return catColor(layer, valKey(f.props[st.field]));
  if (st.mode === 'grad' && st.field) {
    const v = f.props[st.field];
    if (!Geo.isNum(v)) return '#9e9e9e';
    const n = parseFloat(String(v).replace(',', '.'));
    breaks = breaks || gradBreaks(layer, st.field);
    const b = breaks.find(b => n <= b.to) || breaks[breaks.length - 1];
    return b.c;
  }
  return f.color || st.color;
}
function isHidden(layer, f) {
  const st = layer.style;
  return !!(st.filterField && st.hidden[valKey(f.props[st.filterField])]);
}

// ---------------- render ----------------
// oculta etiquetas que se solapan
function declutter() {
  const tips = Array.from(document.querySelectorAll('.leaflet-tooltip.lbl'));
  const boxes = [];
  for (const t of tips) {
    t.style.visibility = '';
    const r = t.getBoundingClientRect();
    if (boxes.some(b => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top)) t.style.visibility = 'hidden';
    else boxes.push(r);
  }
}
let declT = null;
function scheduleDeclutter() { clearTimeout(declT); declT = setTimeout(declutter, 60); }
map.on('zoomend moveend', scheduleDeclutter);

// si un punto tiene atributos X/Y con su coordenada UTM, se actualizan al moverlo
const XY_RE = { x: /^(x|utm_?x|x_?utm|coord_?x|x_?coord|este|easting)$/i, y: /^(y|utm_?y|y_?utm|coord_?y|y_?coord|norte|northing)$/i };
const isSinglePoint = f => f.parts.length === 1 && f.parts[0].type === 'Point';
function moveVertex(f, ref, lng, lat) {
  const old = isSinglePoint(f) ? Geo.toUTM(f.parts[0].coords[0], f.parts[0].coords[1]) : null;
  Geo.setVertex(f, ref, lng, lat);
  syncXY(f, old);
}
function syncXY(f, old) {
  if (!old || !isSinglePoint(f)) return;
  const nw = Geo.toUTM(f.parts[0].coords[0], f.parts[0].coords[1]);
  for (const k of Object.keys(f.props)) {
    for (const [ax, i] of [['x', 0], ['y', 1]]) {
      if (!XY_RE[ax].test(k.trim()) || !Geo.isNum(f.props[k])) continue;
      const v = Geo.parseNum(f.props[k]);
      if (Math.abs(v - old[i]) < 10) f.props[k] = String(Math.round(nw[i]));
    }
  }
}

function renderAll() {
  for (const lid of Object.keys(layerGroups)) if (!L_(lid)) { map.removeLayer(layerGroups[lid]); delete layerGroups[lid]; }
  project.layers.forEach(renderLayer);
  renderEdit();
}
function renderLayer(layer) {
  let g = layerGroups[layer.id];
  if (!g) { g = layerGroups[layer.id] = L.layerGroup(); }
  g.clearLayers();
  if (!layer.style.visible) { map.removeLayer(g); return; }
  if (!map.hasLayer(g)) g.addTo(map);
  const breaks = layer.style.mode === 'grad' && layer.style.field ? gradBreaks(layer, layer.style.field) : null;
  const lf = layer.style.labelField;
  for (const f of layer.features) {
    featLayers[f.id] = [];
    if (isHidden(layer, f) && !(sel && sel.fid === f.id)) continue;
    const col = colorOf(layer, f, breaks);
    const isSel = sel && sel.fid === f.id;
    f.parts.forEach((p, i) => {
      let ly;
      if (p.type === 'Point') ly = L.circleMarker([p.coords[1], p.coords[0]], { renderer, radius: isSel ? 10 : 7, color: isSel ? '#ffeb3b' : '#fff', weight: isSel ? 4 : 2, fillColor: col, fillOpacity: 1 });
      else if (p.type === 'LineString') ly = L.polyline(p.coords.map(c => [c[1], c[0]]), { renderer, color: isSel ? '#ffeb3b' : col, weight: isSel ? 6 : 3 });
      else ly = L.polygon(p.coords.map(r => r.map(c => [c[1], c[0]])), { renderer, color: isSel ? '#ffeb3b' : col, weight: isSel ? 4 : 2, fillColor: col, fillOpacity: 0.3 });
      ly.on('click', e => { lastFeatClick = Date.now(); L.DomEvent.stop(e); onFeatureClick(layer.id, f.id); });
      if (lf && i === 0) {
        const v = f.props[lf];
        if (v != null && String(v).trim() !== '') ly.bindTooltip(esc(v), { permanent: true, direction: p.type === 'Point' ? 'top' : 'center', offset: p.type === 'Point' ? [0, -8] : [0, 0], className: 'lbl' });
      }
      ly.addTo(g);
      featLayers[f.id].push(ly);
    });
  }
  scheduleDeclutter();
}

// vértices editables de la entidad seleccionada
function renderEdit() {
  editLayer.clearLayers();
  if (!sel || !editMode) return;
  const layer = L_(sel.lid), f = F_(sel.lid, sel.fid);
  if (!f) return;
  const refs = Geo.vertexRefs(f);
  refs.forEach((r, idx) => {
    const m = L.marker([r.c[1], r.c[0]], {
      draggable: true, zIndexOffset: 1000,
      icon: L.divIcon({ className: 'vx-icon' + (idx === selVertex ? ' sel' : ''), iconSize: [22, 22] }),
    }).addTo(editLayer);
    let startUTM = null;
    m.on('dragstart', () => { snapshot(); startUTM = Geo.toUTM(r.c[0], r.c[1]); });
    m.on('drag', e => {
      const ll = e.target.getLatLng();
      Geo.setVertex(f, r, ll.lng, ll.lat);
      redrawFeatureGeom(layer, f);
      showCoordsOf(ll);
    });
    m.on('dragend', () => { syncXY(f, startUTM); selVertex = idx; save(); renderLayer(layer); renderEdit(); openFeature(sel.lid, sel.fid, true); });
    m.on('click', e => { L.DomEvent.stop(e); selVertex = idx; renderEdit(); openFeature(sel.lid, sel.fid, true); scrollToVertex(idx); });
  });
  // puntos medios para insertar vértices
  f.parts.forEach((p, pi) => {
    const rings = p.type === 'LineString' ? [p.coords] : p.type === 'Polygon' ? p.coords : [];
    rings.forEach((ring, ri) => {
      const n = p.type === 'Polygon' ? ring.length : ring.length - 1;
      for (let i = 0; i < n; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        const mm = L.marker([(a[1] + b[1]) / 2, (a[0] + b[0]) / 2], { icon: L.divIcon({ className: 'mid-icon', iconSize: [16, 16] }), draggable: true }).addTo(editLayer);
        const insert = ll => { snapshot(); ring.splice(i + 1, 0, [ll.lng, ll.lat]); save(); renderLayer(layer); renderEdit(); openFeature(sel.lid, sel.fid, true); };
        mm.on('click', e => { L.DomEvent.stop(e); insert(mm.getLatLng()); });
        mm.on('dragend', () => insert(mm.getLatLng()));
      }
    });
  });
}
function redrawFeatureGeom(layer, f) {
  const lys = featLayers[f.id] || [];
  f.parts.forEach((p, i) => {
    const ly = lys[i]; if (!ly) return;
    if (p.type === 'Point') ly.setLatLng([p.coords[1], p.coords[0]]);
    else if (p.type === 'LineString') ly.setLatLngs(p.coords.map(c => [c[1], c[0]]));
    else ly.setLatLngs(p.coords.map(r => r.map(c => [c[1], c[0]])));
  });
}

function onFeatureClick(lid, fid) {
  if (draw) return;
  if (sel && sel.fid === fid) { openFeature(lid, fid); return; }
  const prev = sel;
  sel = { lid, fid }; selVertex = -1; editMode = false;
  if (prev && prev.lid !== lid && L_(prev.lid)) renderLayer(L_(prev.lid));
  renderLayer(L_(lid)); renderEdit();
  openFeature(lid, fid);
  ensureVisible(F_(lid, fid));
}
function deselect() {
  if (!sel) return;
  const l = L_(sel.lid); sel = null; editMode = false; selVertex = -1;
  if (l) renderLayer(l); renderEdit();
}
map.on('click', e => {
  if (Date.now() - lastFeatClick < 400) return;
  if (draw) { addDrawVertex(e.latlng); return; }
  if (sel) { deselect(); if ($('#sheet').dataset.kind === 'feature') closeSheet(); }
});

// ---------------- coordenadas en pantalla ----------------
function showCoordsOf(ll, label) {
  $('#coordMain').textContent = (label ? label + ' ' : '') + Geo.fmtUTM(ll.lng, ll.lat);
  $('#coordSub').textContent = 'UTM 28N REGCAN95 · ' + Geo.fmtLL(ll.lng, ll.lat);
}
function updateCoordBox() {
  if (draw) { showCoordsOf(map.getCenter(), '✛'); return; }
  if (gps) {
    $('#coordMain').textContent = `📍 ${Geo.fmtUTM(gps.lng, gps.lat)}`;
    $('#coordSub').textContent = `±${Math.round(gps.acc)} m · ${Geo.fmtLL(gps.lng, gps.lat)}`;
  } else showCoordsOf(map.getCenter(), '✛');
}
map.on('move', () => { if (draw || !gps) updateCoordBox(); });
map.on('moveend', () => { project.view = { c: map.getCenter(), z: map.getZoom() }; save(); });

// ---------------- GPS ----------------
function startGPS() {
  if (!navigator.geolocation) { $('#coordMain').textContent = 'GPS no disponible'; return; }
  navigator.geolocation.watchPosition(p => {
    gps = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
    const ll = [gps.lat, gps.lng];
    if (!gpsMarker) {
      gpsCircle = L.circle(ll, { radius: gps.acc, color: '#1e88e5', weight: 1, fillOpacity: .12, interactive: false }).addTo(map);
      gpsMarker = L.marker(ll, { icon: L.divIcon({ className: 'gps-dot', iconSize: [18, 18] }), interactive: false, zIndexOffset: 2000 }).addTo(map);
    } else { gpsMarker.setLatLng(ll); gpsCircle.setLatLng(ll).setRadius(gps.acc); }
    if (follow) map.panTo(ll);
    updateCoordBox();
  }, err => {
    gps = null; updateCoordBox();
    if (err.code === 1) toast('Permite la ubicación a Safari para usar el GPS (Ajustes › Privacidad › Localización).', 5000);
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
}
$('#btnGps').onclick = () => {
  if (!gps) { toast('Todavía no hay posición GPS'); return; }
  follow = !follow;
  $('#btnGps').classList.toggle('on', follow);
  if (follow) map.setView([gps.lat, gps.lng], Math.max(map.getZoom(), 17));
};
map.on('dragstart', () => { if (follow) { follow = false; $('#btnGps').classList.remove('on'); } });
$('#btnUndo').onclick = undo;

// ---------------- hoja inferior ----------------
let sheetBackFn = null;
function openSheet(kind, title, html, opts) {
  opts = opts || {};
  const s = $('#sheet');
  s.dataset.kind = kind; s.hidden = false; s.classList.toggle('tall', !!opts.tall);
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  sheetBackFn = opts.back || null; $('#sheetBack').hidden = !sheetBackFn;
  document.body.classList.add('sheet-open');
  if (!opts.keepScroll) $('#sheetBody').scrollTop = 0;
  return $('#sheetBody');
}
function closeSheet() {
  $('#sheet').hidden = true; $('#sheet').dataset.kind = '';
  document.body.classList.remove('sheet-open');
  if (editMode) { editMode = false; renderEdit(); }
}
$('#sheetClose').onclick = () => { if ($('#sheet').dataset.kind === 'feature') deselect(); closeSheet(); };
$('#sheetBack').onclick = () => sheetBackFn && sheetBackFn();

// ---------------- entidad ----------------
function openFeature(lid, fid, keepScroll) {
  const layer = L_(lid), f = F_(lid, fid);
  if (!f) return closeSheet();
  const refs = Geo.vertexRefs(f);
  const gtype = f.parts.length > 1 ? 'Multiparte' : { Point: 'Punto', LineString: 'Línea', Polygon: 'Polígono' }[f.parts[0].type];
  let h = `<div class="row" style="margin-bottom:6px">
    <button class="btn ${editMode ? 'acc' : 'pri'}" id="fEdit">${editMode ? '✓ Terminar edición' : '✎ Mover vértices'}</button>
    <button class="btn" id="fZoom">Centrar</button>
    <button class="btn warn" id="fDel">Borrar</button></div>
    <div class="muted">${esc(layer.name)} · ${gtype} · ${refs.length} vért.${editMode ? ' · Arrastra los círculos; toca un ⊕ discontinuo para añadir vértice' : ''}</div>
    <h3>Atributos</h3>`;
  for (const fd of layer.fields) {
    h += `<div class="attr"><div class="k">${esc(fd.label)}${fd.fromDesc ? ' <small>(desc.)</small>' : ''}</div><input data-k="${esc(fd.key)}" value="${esc(f.props[fd.key])}" autocomplete="off"></div>`;
  }
  h += `<button class="btn sm" id="fAddField">+ Añadir campo</button>`;
  if (f.desc && f.desc.lines) {
    const t = f.desc.lines.filter(l => l.t).map(l => l.t).join('\n');
    h += `<label class="f">Texto libre de la descripción</label><textarea id="fDescTxt">${esc(t)}</textarea>`;
  } else {
    h += `<label class="f">Descripción</label><textarea id="fDescRaw">${esc(f.desc && f.desc.raw ? f.desc.raw : '')}</textarea>`;
  }
  h += `<h3>Coordenadas (UTM 28N REGCAN95)</h3>`;
  refs.forEach((r, i) => {
    const [x, y] = Geo.toUTM(r.c[0], r.c[1]);
    const canDel = r.ri >= 0 ? f.parts[r.pi].coords[r.ri].length > 3 : r.i >= 0 ? f.parts[r.pi].coords.length > 2 : false;
    h += `<div class="vtx${i === selVertex ? ' sel' : ''}" id="vtx${i}"><div class="n">${i + 1}</div>
      <input inputmode="decimal" data-v="${i}" data-a="x" value="${x.toFixed(1)}">
      <input inputmode="decimal" data-v="${i}" data-a="y" value="${y.toFixed(1)}">
      <div class="row" style="flex-wrap:nowrap;gap:4px"><button class="btn sm" data-gps="${i}" title="Poner en mi GPS">📍</button>${canDel ? `<button class="btn sm warn" data-del="${i}" title="Borrar vértice">✕</button>` : ''}</div>
      <div></div><div class="ll">${Geo.fmtLL(r.c[0], r.c[1])}${r.c[2] ? ' · alt ' + Math.round(r.c[2]) + ' m' : ''}${r.ri > 0 ? ' · hueco ' + r.ri : ''}</div></div>`;
  });
  if (f.parts[0].type !== 'Point') h += `<div class="muted">Para añadir vértices: “Mover vértices” y toca los círculos discontinuos entre vértices.</div>`;
  const body = openSheet('feature', f.props.name || '(sin nombre)', h, { keepScroll });
  if (keepScroll) body.scrollTop = openFeature._scroll || 0;
  body.onscroll = () => openFeature._scroll = body.scrollTop;

  body.querySelectorAll('input[data-k]').forEach(inp => inp.onchange = () => {
    snapshot();
    f.props[inp.dataset.k] = inp.value.trim();
    if (inp.dataset.k === 'name') $('#sheetTitle').textContent = inp.value || '(sin nombre)';
    save(); renderLayer(layer);
  });
  const dt = body.querySelector('#fDescTxt');
  if (dt) dt.onchange = () => {
    snapshot();
    const kv = f.desc.lines.filter(l => l.k);
    f.desc.lines = dt.value.split('\n').map(s => s.trim()).filter(Boolean).map(t => ({ t })).concat(kv);
    save();
  };
  const dr = body.querySelector('#fDescRaw');
  if (dr) dr.onchange = () => { snapshot(); f.desc = dr.value.trim() ? { raw: dr.value } : null; save(); };
  body.querySelectorAll('input[data-v]').forEach(inp => inp.onchange = () => {
    const i = +inp.dataset.v, r = refs[i];
    const row = body.querySelector('#vtx' + i);
    const x = Geo.parseNum(row.querySelector('[data-a=x]').value), y = Geo.parseNum(row.querySelector('[data-a=y]').value);
    if (!isFinite(x) || !isFinite(y) || x < 100000 || x > 900000 || y < 2900000 || y > 3400000) { toast('Coordenada UTM no válida'); openFeature(lid, fid, true); return; }
    snapshot();
    const [lng, lat] = Geo.fromUTM(x, y);
    moveVertex(f, r, lng, lat); selVertex = i;
    save(); renderLayer(layer); renderEdit(); openFeature(lid, fid, true);
  });
  body.querySelectorAll('[data-gps]').forEach(b => b.onclick = () => {
    if (!gps) { toast('Sin posición GPS todavía'); return; }
    if (gps.acc > 15 && !confirm(`La precisión del GPS es de ±${Math.round(gps.acc)} m. ¿Usarla igualmente?`)) return;
    snapshot();
    moveVertex(f, refs[+b.dataset.gps], gps.lng, gps.lat); selVertex = +b.dataset.gps;
    save(); renderLayer(layer); renderEdit(); openFeature(lid, fid, true);
    toast('Vértice ' + (selVertex + 1) + ' movido a tu posición');
  });
  body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
    const r = refs[+b.dataset.del];
    snapshot();
    const p = f.parts[r.pi];
    (r.ri >= 0 ? p.coords[r.ri] : p.coords).splice(r.i, 1);
    selVertex = -1; save(); renderLayer(layer); renderEdit(); openFeature(lid, fid, true);
  });
  body.querySelector('#fEdit').onclick = () => {
    editMode = !editMode; selVertex = -1; renderEdit(); openFeature(lid, fid, true);
    if (editMode) { const b = Geo.bounds([f]); if (b && !map.getBounds().contains(b)) map.fitBounds(b, { padding: [40, 40], maxZoom: 19 }); }
  };
  body.querySelector('#fZoom').onclick = () => zoomToFeature(f);
  body.querySelector('#fDel').onclick = () => {
    if (!confirm('¿Borrar este elemento?')) return;
    snapshot();
    layer.features = layer.features.filter(x => x.id !== f.id);
    sel = null; editMode = false; save(); renderLayer(layer); renderEdit(); closeSheet(); toast('Elemento borrado (puedes deshacer con ↶)');
  };
  body.querySelector('#fAddField').onclick = () => {
    const n = prompt('Nombre del nuevo campo (se añade a toda la capa):');
    if (!n || !n.trim()) return;
    if (layer.fields.some(x => x.key === n.trim())) { toast('Ese campo ya existe'); return; }
    snapshot();
    Formats.ensureField(layer, n.trim(), n.trim());
    layer.features.forEach(x => { if (!(n.trim() in x.props)) x.props[n.trim()] = ''; });
    save(); openFeature(lid, fid, true);
  };
}
function zoomToFeature(f) {
  const b = Geo.bounds([f]);
  if (!b) return;
  if (f.parts.length === 1 && f.parts[0].type === 'Point') map.setView(b.getCenter(), Math.max(map.getZoom(), 18), { animate: false });
  else map.fitBounds(b, { padding: [40, 40], maxZoom: 19, animate: false });
  ensureVisible(f);
}
// mueve el mapa para que la entidad quede visible por encima de la hoja inferior
function ensureVisible(f) {
  const c = Geo.center(f); if (!c) return;
  const H = map.getSize().y;
  const sh = $('#sheet').hidden ? 0 : $('#sheet').offsetHeight;
  const top = 90, bottom = H - sh - 20;
  const pt = map.latLngToContainerPoint(c);
  if (pt.y >= top && pt.y <= bottom && pt.x > 20 && pt.x < map.getSize().x - 20) return;
  const target = L.point(map.getSize().x / 2, (top + Math.max(bottom, top + 40)) / 2);
  map.panBy(pt.subtract(target), { animate: true });
}
function scrollToVertex(i) { const el = document.getElementById('vtx' + i); if (el) el.scrollIntoView({ block: 'center' }); }

// ---------------- capas ----------------
function openLayers() {
  let h = `<div class="row"><button class="btn pri grow" id="lAdd">Añadir archivo (KML, KMZ, Shape…)</button><button class="btn" id="lNew">Capa vacía</button></div><h3>Capas del proyecto</h3>`;
  if (!project.layers.length) h += `<div class="muted">Aún no hay capas. Añade un KML o crea una capa vacía.</div>`;
  project.layers.slice().reverse().forEach(l => {
    const nh = l.features.filter(f => isHidden(l, f)).length;
    h += `<div class="card"><div class="lay"><input type="checkbox" class="chk" data-vis="${l.id}" ${l.style.visible ? 'checked' : ''}>
      <div class="name">${esc(l.name)}</div><span class="muted">${l.features.length}${nh ? ` (${nh} ocultos)` : ''}</span></div>
      <div class="row" style="margin-top:8px">
        <button class="btn sm" data-style="${l.id}">Estilo y filtros</button>
        <button class="btn sm" data-list="${l.id}">Elementos</button>
        <button class="btn sm" data-zoom="${l.id}">Ver</button>
        <button class="btn sm" data-exp="${l.id}">Exportar KML</button>
        <button class="btn sm" data-ren="${l.id}">Renombrar</button>
        <button class="btn sm warn" data-rm="${l.id}">Quitar</button>
      </div>${l.warn ? `<div class="muted" style="color:#b71c1c">${esc(l.warn)}</div>` : ''}</div>`;
  });
  const b = openSheet('layers', 'Capas', h);
  b.querySelector('#lAdd').onclick = () => $('#fileInput').click();
  b.querySelector('#lNew').onclick = () => {
    const n = prompt('Nombre de la nueva capa:', 'Nueva capa');
    if (!n) return;
    snapshot();
    const l = Formats.newLayer(n.trim(), n.trim() + '.kml'); l.style.mode = 'single'; l.style.color = PALETTE[project.layers.length % PALETTE.length];
    project.layers.push(l); save(); renderAll(); openLayers();
  };
  b.querySelectorAll('[data-vis]').forEach(c => c.onchange = () => { const l = L_(c.dataset.vis); l.style.visible = c.checked; save(); renderLayer(l); });
  b.querySelectorAll('[data-style]').forEach(x => x.onclick = () => openStyle(x.dataset.style));
  b.querySelectorAll('[data-list]').forEach(x => x.onclick = () => openList(x.dataset.list));
  b.querySelectorAll('[data-zoom]').forEach(x => x.onclick = () => { const bb = Geo.bounds(L_(x.dataset.zoom).features); if (bb) map.fitBounds(bb, { padding: [30, 30], maxZoom: 18 }); else toast('La capa está vacía'); });
  b.querySelectorAll('[data-exp]').forEach(x => x.onclick = () => exportLayer(L_(x.dataset.exp)));
  b.querySelectorAll('[data-ren]').forEach(x => x.onclick = () => { const l = L_(x.dataset.ren); const n = prompt('Nuevo nombre:', l.name); if (n && n.trim()) { l.name = n.trim(); save(); openLayers(); } });
  b.querySelectorAll('[data-rm]').forEach(x => x.onclick = () => {
    const l = L_(x.dataset.rm);
    if (!confirm(`¿Quitar la capa "${l.name}" del proyecto? Exporta antes si tiene cambios.`)) return;
    snapshot();
    project.layers = project.layers.filter(y => y !== l);
    if (sel && sel.lid === l.id) { sel = null; editMode = false; }
    save(); renderAll(); openLayers();
  });
}

function openStyle(lid) {
  const l = L_(lid), st = l.style;
  const fieldOpts = (cur, none) => `<option value="">${none}</option>` + l.fields.map(fd => `<option value="${esc(fd.key)}" ${cur === fd.key ? 'selected' : ''}>${esc(fd.label)}</option>`).join('');
  let h = `<label class="f">Colorear</label>
    <div class="seg" id="sMode">${[['orig', 'Original'], ['single', 'Único'], ['cat', 'Categorías'], ['grad', 'Rangos']].map(([k, t]) => `<button data-m="${k}" class="${st.mode === k ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  if (st.mode === 'single' || st.mode === 'orig') h += `<label class="f">${st.mode === 'orig' ? 'Color si el archivo no trae color' : 'Color'}</label><input type="color" id="sColor" value="${st.color}" style="width:60px;height:36px">`;
  if (st.mode === 'cat' || st.mode === 'grad') h += `<label class="f">Atributo para colorear</label><select id="sField">${fieldOpts(st.field, '— elige —')}</select>`;
  h += `<label class="f">Etiqueta en el mapa</label><select id="sLabel">${fieldOpts(st.labelField, 'Sin etiqueta')}</select>`;
  h += `<label class="f">Ocultar elementos según el atributo</label><select id="sFilter">${fieldOpts(st.filterField, 'No ocultar nada')}</select>`;

  // leyenda / filtro
  if (st.mode === 'grad' && st.field) {
    if (!numericField(l, st.field)) h += `<div class="muted" style="color:#b71c1c">Este atributo no es numérico en todos los elementos; los no numéricos salen en gris.</div>`;
    const br = gradBreaks(l, st.field);
    if (br) { h += `<h3>Leyenda</h3>`; br.forEach(b => h += `<div class="legend"><span class="sw" style="background:${b.c}"></span><span class="v">${+b.from.toFixed(2)} – ${+b.to.toFixed(2)}</span></div>`); }
  }
  const showVals = st.filterField || (st.mode === 'cat' && st.field);
  if (showVals) {
    const key = st.filterField || st.field;
    const counts = {};
    l.features.forEach(f => { const v = valKey(f.props[key]); counts[v] = (counts[v] || 0) + 1; });
    const vals = Object.keys(counts).sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
    const fd = l.fields.find(x => x.key === key);
    h += `<h3>Valores de “${esc(fd ? fd.label : key)}”</h3>`;
    if (st.filterField) h += `<div class="row" style="margin-bottom:6px"><button class="btn sm" id="sAll">Mostrar todos</button><button class="btn sm" id="sNone">Ocultar todos</button></div>`;
    for (const v of vals) {
      const colorPick = st.mode === 'cat' && st.field === key;
      h += `<div class="legend">${st.filterField === key ? `<input type="checkbox" class="chk" data-hv="${esc(v)}" ${st.hidden[v] ? '' : 'checked'}>` : ''}
        ${colorPick ? `<input type="color" data-cv="${esc(v)}" value="${catColor(l, v)}">` : ''}<span class="v">${esc(v)}</span><span class="c">${counts[v]}</span></div>`;
    }
    if (st.filterField && st.mode === 'cat' && st.field && st.field !== st.filterField) {
      h += `<h3>Colores de “${esc(st.field)}”</h3>`;
      const cvals = Array.from(new Set(l.features.map(f => valKey(f.props[st.field])))).sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
      for (const v of cvals) h += `<div class="legend"><input type="color" data-cv="${esc(v)}" value="${catColor(l, v)}"><span class="v">${esc(v)}</span></div>`;
    }
  }
  const b = openSheet('style', 'Estilo · ' + l.name, h, { back: openLayers, tall: true });
  const apply = (fn, reopen) => { fn(); save(); renderLayer(l); if (reopen !== false) openStyle(lid); };
  b.querySelectorAll('#sMode button').forEach(x => x.onclick = () => apply(() => {
    st.mode = x.dataset.m;
    if ((st.mode === 'cat' || st.mode === 'grad') && !st.field) {
      const cand = l.fields.find(fd => fd.key !== 'name' && (st.mode === 'grad' ? numericField(l, fd.key) : true));
      st.field = cand ? cand.key : null;
    }
  }));
  const sc = b.querySelector('#sColor'); if (sc) sc.onchange = () => apply(() => st.color = sc.value, false);
  const sf = b.querySelector('#sField'); if (sf) sf.onchange = () => apply(() => st.field = sf.value || null);
  b.querySelector('#sLabel').onchange = e => apply(() => st.labelField = e.target.value || null, false);
  b.querySelector('#sFilter').onchange = e => apply(() => { st.filterField = e.target.value || null; st.hidden = {}; });
  b.querySelectorAll('[data-hv]').forEach(c => c.onchange = () => apply(() => { if (c.checked) delete st.hidden[c.dataset.hv]; else st.hidden[c.dataset.hv] = true; }, false));
  b.querySelectorAll('[data-cv]').forEach(c => c.onchange = () => apply(() => st.catColors[c.dataset.cv] = c.value, false));
  const sa = b.querySelector('#sAll'); if (sa) sa.onclick = () => apply(() => st.hidden = {});
  const sn = b.querySelector('#sNone'); if (sn) sn.onclick = () => apply(() => { b.querySelectorAll('[data-hv]').forEach(c => st.hidden[c.dataset.hv] = true); });
}

function openList(lid, q) {
  const l = L_(lid);
  q = q || '';
  const ql = q.toLowerCase();
  const items = l.features.filter(f => !ql || Object.values(f.props).some(v => String(v).toLowerCase().includes(ql)));
  let h = `<input id="qList" placeholder="Buscar en cualquier atributo…" value="${esc(q)}" autocomplete="off"><div class="muted" style="margin:6px 0">${items.length} de ${l.features.length}</div>`;
  items.slice(0, 300).forEach(f => {
    const hid = isHidden(l, f);
    const lab = l.style.labelField && l.style.labelField !== 'name' ? f.props[l.style.labelField] : '';
    h += `<div class="list-item" data-f="${f.id}"><span class="sw" style="background:${colorOf(l, f)}"></span><span class="t">${esc(f.props.name || '(sin nombre)')}${lab ? ` <span class="muted">· ${esc(lab)}</span>` : ''}${hid ? ' <span class="muted">(oculto)</span>' : ''}</span>›</div>`;
  });
  if (items.length > 300) h += `<div class="muted">Mostrando 300. Afina la búsqueda.</div>`;
  const b = openSheet('list', l.name, h, { back: openLayers, tall: true });
  const qi = b.querySelector('#qList');
  qi.oninput = () => { clearTimeout(openList._t); openList._t = setTimeout(() => { openList(lid, qi.value); const n = $('#qList'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  b.querySelectorAll('[data-f]').forEach(x => x.onclick = () => { const f = F_(lid, x.dataset.f); onFeatureClick(lid, f.id); zoomToFeature(f); });
}

// ---------------- importar ----------------
$('#fileInput').onchange = async e => {
  const files = e.target.files; if (!files.length) return;
  toast('Leyendo…', 10000);
  try {
    const layers = await Formats.readFiles(files);
    snapshot();
    for (const l of layers) {
      // si nada trae color, colorear con un color de la paleta
      if (!l.features.some(f => f.color)) { l.style.mode = 'single'; }
      l.style.color = PALETTE[(project.layers.length) % PALETTE.length];
      l.style.labelField = l.features.some(f => f.props.name) ? 'name' : null;
      project.layers.push(l);
    }
    save(); renderAll();
    const all = layers.flatMap(l => l.features);
    const bb = Geo.bounds(all); if (bb) map.fitBounds(bb, { padding: [30, 30], maxZoom: 18 });
    toast(layers.map(l => `${l.name}: ${l.features.length} elementos`).join(' · '), 4000);
    if ($('#sheet').dataset.kind === 'layers') openLayers();
  } catch (err) { console.error(err); toast('No se pudo abrir: ' + err.message, 6000); }
  e.target.value = '';
};

// ---------------- exportar ----------------
function exportLayer(l) {
  const kml = Formats.toKML(l, f => colorOf(l, f));
  saveFile(`${safeName(l.name)}_${stamp()}.kml`, kml, 'application/vnd.google-earth.kml+xml');
}
function openExport() {
  let h = `<div class="muted">Se exporta en KML con los cambios hechos en campo, los atributos y los colores que ves en el mapa. Se exportan todos los elementos, también los ocultos.</div><h3>Capas</h3>`;
  project.layers.forEach(l => h += `<div class="list-item"><span class="t">${esc(l.name)} <span class="muted">(${l.features.length})</span></span><button class="btn sm pri" data-exp="${l.id}">KML</button></div>`);
  if (!project.layers.length) h += `<div class="muted">No hay capas.</div>`;
  h += `<h3>Proyecto completo</h3><div class="muted">Copia con todas las capas, estilos y filtros. Sirve para pasar el proyecto a otro móvil o recuperarlo si Safari borra los datos.</div>
    <div class="row" style="margin-top:8px"><button class="btn pri" id="eBackup">Guardar copia del proyecto</button></div>`;
  const b = openSheet('export', 'Exportar', h);
  b.querySelectorAll('[data-exp]').forEach(x => x.onclick = () => exportLayer(L_(x.dataset.exp)));
  b.querySelector('#eBackup').onclick = backup;
}
function backup() {
  saveFile(`FieldCAB_proyecto_${stamp()}.json`, JSON.stringify(project), 'application/json');
  project.lastBackup = Date.now(); save();
}
$('#backupInput').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!j.fieldcab || !Array.isArray(j.layers)) throw new Error('No es una copia de FieldCAB');
    if (!confirm(`¿Sustituir el proyecto actual por la copia (${j.layers.length} capas)?`)) return;
    snapshot();
    project = j; sel = null; editMode = false;
    save(); renderAll(); setBasemap(project.basemap || 'grafcan'); closeSheet(); toast('Proyecto restaurado');
  } catch (err) { toast('No se pudo restaurar: ' + err.message, 5000); }
  e.target.value = '';
};

// ---------------- nuevo elemento ----------------
function openNew() {
  if (!project.layers.length) {
    const l = Formats.newLayer('Nuevos puntos', 'Nuevos puntos.kml'); l.style.mode = 'single'; l.style.color = '#ff1744';
    project.layers.push(l); save(); renderAll();
  }
  const last = project.lastLayer && L_(project.lastLayer) ? project.lastLayer : project.layers[project.layers.length - 1].id;
  let h = `<label class="f">Capa</label><select id="nLayer">${project.layers.map(l => `<option value="${l.id}" ${l.id === last ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
    <h3>Tipo</h3><div class="row">
      <button class="btn pri grow" data-t="Point">● Punto</button>
      <button class="btn pri grow" data-t="LineString">〰 Línea</button>
      <button class="btn pri grow" data-t="Polygon">⬠ Polígono</button></div>
    <div class="muted" style="margin-top:10px">Pon los vértices con la cruz roja del centro del mapa, con tu GPS o tocando el mapa.</div>`;
  const b = openSheet('new', 'Nuevo elemento', h);
  b.querySelectorAll('[data-t]').forEach(x => x.onclick = () => {
    project.lastLayer = b.querySelector('#nLayer').value;
    startDraw(project.lastLayer, x.dataset.t);
  });
}
function startDraw(lid, type) {
  closeSheet(); deselect();
  draw = { lid, type, coords: [], tmp: L.layerGroup().addTo(map) };
  document.body.classList.add('drawing');
  $('#crosshair').hidden = false; $('#drawbar').hidden = false;
  renderDrawBar(); updateCoordBox();
}
function renderDrawBar() {
  const t = draw.type, n = draw.coords.length;
  const min = t === 'Point' ? 1 : t === 'LineString' ? 2 : 3;
  $('#drawInfo').textContent = t === 'Point' ? 'Nuevo punto: colócalo en la cruz o en tu GPS.' :
    `${t === 'Polygon' ? 'Polígono' : 'Línea'}: ${n} vértice(s). Mínimo ${min}.`;
  let h = `<button class="btn pri" id="dC">+ Cruz</button><button class="btn pri" id="dG">+ GPS</button>`;
  if (t !== 'Point') h += `<button class="btn" id="dU" ${n ? '' : 'disabled'}>↶</button><button class="btn acc" id="dF" ${n >= min ? '' : 'disabled'}>Terminar</button>`;
  h += `<button class="btn warn" id="dX" title="Cancelar">✕</button>`;
  $('#drawBtns').innerHTML = h;
  $('#dC').onclick = () => addDrawVertex(map.getCenter());
  $('#dG').onclick = () => {
    if (!gps) { toast('Sin posición GPS todavía'); return; }
    if (gps.acc > 15 && !confirm(`La precisión del GPS es de ±${Math.round(gps.acc)} m. ¿Usarla igualmente?`)) return;
    addDrawVertex(L.latLng(gps.lat, gps.lng));
  };
  if ($('#dU')) $('#dU').onclick = () => { draw.coords.pop(); drawPreview(); renderDrawBar(); };
  if ($('#dF')) $('#dF').onclick = finishDraw;
  $('#dX').onclick = () => { if (!draw.coords.length || confirm('¿Descartar este elemento?')) endDraw(); };
}
function addDrawVertex(ll) {
  draw.coords.push([ll.lng, ll.lat]);
  if (draw.type === 'Point') { finishDraw(); return; }
  drawPreview(); renderDrawBar();
}
function drawPreview() {
  draw.tmp.clearLayers();
  const lls = draw.coords.map(c => [c[1], c[0]]);
  if (lls.length > 1) (draw.type === 'Polygon' ? L.polygon(lls, { color: '#ff1744', weight: 3, dashArray: '6 6', fillOpacity: .15, interactive: false }) : L.polyline(lls, { color: '#ff1744', weight: 3, dashArray: '6 6', interactive: false })).addTo(draw.tmp);
  lls.forEach(ll => L.circleMarker(ll, { radius: 6, color: '#fff', weight: 2, fillColor: '#ff1744', fillOpacity: 1, interactive: false }).addTo(draw.tmp));
}
function finishDraw() {
  const l = L_(draw.lid);
  snapshot();
  const parts = [draw.type === 'Point' ? { type: 'Point', coords: draw.coords[0] } : draw.type === 'LineString' ? { type: 'LineString', coords: draw.coords } : { type: 'Polygon', coords: [draw.coords] }];
  const f = { id: Formats.uid(), props: {}, parts, desc: null, color: null };
  l.fields.forEach(fd => f.props[fd.key] = '');
  f.props.name = String(l.features.length + 1);
  if (l.style.mode === 'orig' && !l.features.length) l.style.mode = 'single';
  l.features.push(f);
  const lid = l.id;
  endDraw();
  save();
  sel = { lid, fid: f.id }; renderLayer(l);
  openFeature(lid, f.id);
  ensureVisible(f);
  toast('Creado. Rellena los atributos.');
}
function endDraw() {
  if (draw) map.removeLayer(draw.tmp);
  draw = null;
  document.body.classList.remove('drawing');
  $('#crosshair').hidden = true; $('#drawbar').hidden = true;
  updateCoordBox();
}

// ---------------- mapas sin conexión ----------------
function setBasemap(key) {
  if (!Tiles.BASEMAPS[key]) key = 'grafcan';
  project.basemap = key;
  if (baseLayer) map.removeLayer(baseLayer);
  baseLayer = Tiles.makeLayer(key).addTo(map);
  baseLayer.bringToBack();
  let errs = 0;
  baseLayer.on('tileerror', () => {
    errs++;
    if (errs === 8) toast(navigator.onLine ? 'El mapa de fondo no carga. Prueba otro en Mapas.' : 'Sin conexión: esta zona no está descargada.', 4000);
  });
  save();
}
let dl = null;
function openOffline() {
  const bm = project.basemap;
  const z = Math.round(map.getZoom());
  let h = `<label class="f">Mapa de fondo</label><select id="oBase">${Object.entries(Tiles.BASEMAPS).map(([k, b]) => `<option value="${k}" ${k === bm ? 'selected' : ''}>${b.name}</option>`).join('')}</select>
    <h3>Descargar para usar sin cobertura</h3>
    <div class="muted">Se descarga el fondo elegido arriba. Hazlo con buena conexión (wifi) antes de salir.</div>
    <div class="card" style="margin-top:8px"><b>Zona que ves ahora en pantalla</b>
      <label class="f">Detalle hasta el zoom</label>
      <select id="oZmax">${[16, 17, 18, 19, 20].map(v => `<option value="${v}" ${v === 19 ? 'selected' : ''}>${v}${v === 19 ? ' (≈30 cm, recomendado)' : v === 20 ? ' (máximo, pesa 4 veces más)' : ''}</option>`).join('')}</select>
      <div class="muted" id="oEst" style="margin:6px 0"></div>
      <button class="btn pri" id="oGo">Descargar esta zona</button></div>
    <div class="card"><b>Tenerife entera, vista general</b><div class="muted">Zoom 9 a 14 (≈10 m/píxel). Útil para moverse por la isla; para trabajar descarga además tus zonas con más detalle.</div>
      <div class="muted" id="oEstT" style="margin:6px 0"></div>
      <button class="btn" id="oTen">Descargar Tenerife</button></div>
    <div id="oProg" hidden><div class="progress"><div></div></div><div class="muted" id="oProgT"></div><button class="btn warn sm" id="oStop">Detener</button></div>
    <h3>Zonas descargadas</h3>
    <label class="row" style="margin-bottom:6px"><input type="checkbox" class="chk" id="oShow" ${map.hasLayer(areaLayer) ? 'checked' : ''}> Ver recuadros en el mapa</label>`;
  if (!areas.length) h += `<div class="muted">Ninguna todavía.</div>`;
  areas.forEach((a, i) => h += `<div class="list-item"><span class="t">${esc(a.name)}<br><span class="muted">${Tiles.BASEMAPS[a.basemap] ? Tiles.BASEMAPS[a.basemap].name : a.basemap} · zoom ${a.z0}–${a.z1} · ${a.n} teselas · ${new Date(a.date).toLocaleDateString('es-ES')}${a.err ? ` · ${a.err} fallidas` : ''}</span></span>
    <button class="btn sm" data-av="${i}">Ver</button><button class="btn sm warn" data-ad="${i}">Borrar</button></div>`);
  h += `<div class="muted" id="oQuota" style="margin-top:10px"></div>`;
  const b = openSheet('offline', 'Mapas sin conexión', h, { tall: true });
  const est = () => {
    const zmax = +b.querySelector('#oZmax').value, z0 = Math.min(Math.max(z - 2, 10), zmax);
    const n = Tiles.count(map.getBounds(), z0, zmax);
    b.querySelector('#oEst').textContent = `Zoom ${z0}–${zmax}: ${n.toLocaleString('es-ES')} teselas, unos ${Math.max(1, Math.round(n * 25 / 1024))} MB${n > 40000 ? '. Demasiado grande: acerca el mapa a tu zona.' : ''}`;
    b.querySelector('#oGo').disabled = n > 40000;
    return { z0, zmax, n };
  };
  est();
  const nT = Tiles.count(Tiles.TENERIFE, 9, 14);
  b.querySelector('#oEstT').textContent = `${nT.toLocaleString('es-ES')} teselas, unos ${Math.round(nT * 25 / 1024)} MB`;
  b.querySelector('#oZmax').onchange = est;
  b.querySelector('#oBase').onchange = e => setBasemap(e.target.value);
  b.querySelector('#oGo').onclick = () => { const e = est(); runDownload(map.getBounds(), e.z0, e.zmax, 'Zona ' + new Date().toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })); };
  b.querySelector('#oTen').onclick = () => runDownload(Tiles.TENERIFE, 9, 14, 'Tenerife (general)');
  b.querySelector('#oShow').onchange = e => { if (e.target.checked) { drawAreas(); areaLayer.addTo(map); } else map.removeLayer(areaLayer); };
  b.querySelectorAll('[data-av]').forEach(x => x.onclick = () => { drawAreas(); areaLayer.addTo(map); map.fitBounds(areas[+x.dataset.av].bounds); });
  b.querySelectorAll('[data-ad]').forEach(x => x.onclick = async () => {
    const a = areas[+x.dataset.ad];
    if (!confirm(`¿Borrar la zona "${a.name}" del móvil?`)) return;
    toast('Borrando…', 20000);
    const others = areas.filter(o => o !== a);
    const n = await Tiles.removeArea(a, others);
    areas = others; await Store.set('areas', areas); drawAreas(); openOffline(); toast(`Borradas ${n} teselas`);
  });
  if (dl) showProgress(dl.st);
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(q => {
    const el = $('#oQuota'); if (el) el.textContent = `Espacio usado por la app: ${Math.round(q.usage / 1048576)} MB${q.quota ? ` de ${Math.round(q.quota / 1048576).toLocaleString('es-ES')} MB disponibles` : ''}.`;
  });
}
function drawAreas() {
  areaLayer.clearLayers();
  areas.forEach(a => L.rectangle(a.bounds, { color: '#ffb300', weight: 2, fill: false, dashArray: '4 4', interactive: false }).addTo(areaLayer));
}
function showProgress(st) {
  const p = $('#oProg'); if (!p) return;
  p.hidden = false;
  p.querySelector('.progress div').style.width = (st.total ? 100 * st.done / st.total : 0) + '%';
  $('#oProgT').textContent = `${st.done.toLocaleString('es-ES')} de ${st.total.toLocaleString('es-ES')} teselas${st.err ? ` · ${st.err} fallidas` : ''}`;
  $('#oStop').onclick = () => dl && dl.ctrl.abort();
}
async function runDownload(bounds, z0, z1, name) {
  if (dl) { toast('Ya hay una descarga en marcha'); return; }
  if (!navigator.onLine) { toast('Necesitas conexión para descargar'); return; }
  if (navigator.storage && navigator.storage.persist) { try { await navigator.storage.persist(); } catch (e) { } }
  const ctrl = new AbortController();
  dl = { ctrl, st: { done: 0, total: Tiles.count(bounds, z0, z1), err: 0 } };
  showProgress(dl.st);
  const st = await Tiles.download(project.basemap, bounds, z0, z1, s => { dl.st = s; showProgress(s); }, ctrl.signal);
  dl = null;
  const b = L.latLngBounds(bounds);
  areas.push({ name: name + (ctrl.signal.aborted ? ' (incompleta)' : ''), basemap: project.basemap, bounds: [[b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]], z0, z1, n: st.done, err: st.err, date: Date.now() });
  await Store.set('areas', areas);
  drawAreas();
  if (st.err && st.err === st.done) toast('No se pudo descargar ninguna tesela de este fondo. Prueba otro fondo. (' + st.lastErr + ')', 7000);
  else toast(`Descarga terminada: ${st.ok + st.cached} teselas${st.err ? `, ${st.err} fallidas` : ''}`, 4000);
  if ($('#sheet').dataset.kind === 'offline') openOffline();
}

// ---------------- menú ----------------
function openMenu() {
  const lb = project.lastBackup ? new Date(project.lastBackup).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' }) : 'nunca';
  let h = `<h3>Ir a una coordenada</h3>
    <div class="row" style="flex-wrap:nowrap"><input id="gX" inputmode="decimal" placeholder="X (UTM)"><input id="gY" inputmode="decimal" placeholder="Y (UTM)"><button class="btn pri" id="gGo">Ir</button></div>
    <div class="muted">También acepta latitud, longitud (p. ej. 28.2838, -16.5539).</div>
    <h3>Proyecto</h3>
    <div class="row"><button class="btn" id="mBackup">Guardar copia</button><button class="btn" id="mRestore">Restaurar copia</button></div>
    <div class="muted" style="margin-top:4px">Última copia: ${lb}</div>
    <div class="row" style="margin-top:10px"><button class="btn" id="mUndo" ${undoStack.length ? '' : 'disabled'}>↶ Deshacer último cambio</button></div>
    <h3>Ayuda rápida</h3>
    <div class="muted" style="line-height:1.5">
    • <b>Capas</b>: añade KML/KMZ, Shape (.zip, o .shp + .dbf + .prj a la vez) o GeoJSON. En “Estilo y filtros” eliges color, etiqueta y qué valores ocultar.<br>
    • <b>Toca un elemento</b> para ver y cambiar atributos y coordenadas. Con “Mover vértices” los arrastras; con 📍 pones un vértice en tu GPS.<br>
    • <b>Nuevo</b>: puntos, líneas o polígonos con la cruz del centro, tu GPS o tocando el mapa.<br>
    • <b>Mapas</b>: descarga la ortofoto de tus zonas antes de salir.<br>
    • <b>Exportar</b>: KML actualizado para QGIS o Google Earth.<br>
    • Los datos se guardan solo en este móvil. Guarda una copia al acabar cada salida.</div>
    <h3>Acerca de</h3><div class="muted">FieldCAB ${APP_VERSION} · Coordenadas UTM 28N REGCAN95 (EPSG:4083)</div>
    <div class="row" style="margin-top:10px"><button class="btn warn sm" id="mReset">Borrar todo el proyecto</button></div>`;
  const b = openSheet('menu', 'Más', h, { tall: true });
  b.querySelector('#gGo').onclick = () => {
    const a = Geo.parseNum(b.querySelector('#gX').value), c = Geo.parseNum(b.querySelector('#gY').value);
    if (!isFinite(a) || !isFinite(c)) { toast('Escribe las dos coordenadas'); return; }
    let ll;
    if (Math.abs(a) <= 90 && Math.abs(c) <= 180) ll = L.latLng(a, c);
    else { const [lng, lat] = Geo.fromUTM(a, c); ll = L.latLng(lat, lng); }
    closeSheet(); map.setView(ll, Math.max(map.getZoom(), 17));
    const m = L.circleMarker(ll, { radius: 12, color: '#ff1744', weight: 3, fill: false }).addTo(map);
    setTimeout(() => map.removeLayer(m), 15000);
  };
  b.querySelector('#mBackup').onclick = backup;
  b.querySelector('#mRestore').onclick = () => $('#backupInput').click();
  b.querySelector('#mUndo').onclick = () => { undo(); openMenu(); };
  b.querySelector('#mReset').onclick = () => {
    if (!confirm('¿Borrar TODAS las capas del proyecto? Los mapas descargados se mantienen.')) return;
    snapshot(); project.layers = []; sel = null; save(); renderAll(); closeSheet();
  };
}

// ---------------- barra ----------------
document.querySelectorAll('#toolbar button').forEach(b => b.onclick = () => {
  if (draw) { toast('Termina o cancela el dibujo primero'); return; }
  const act = b.dataset.act;
  if (!$('#sheet').hidden && $('#sheet').dataset.kind === act) { closeSheet(); return; }
  if ($('#sheet').dataset.kind === 'feature') deselect();
  ({ layers: openLayers, new: openNew, offline: openOffline, export: openExport, menu: openMenu })[act]();
});

// ---------------- arranque ----------------
(async function init() {
  try {
    const p = await Store.get('project');
    if (p && p.layers) project = Object.assign(project, p);
    areas = (await Store.get('areas')) || [];
  } catch (e) { toast('No se pudo leer el almacenamiento local'); }
  setBasemap(project.basemap);
  if (project.view && project.view.c) map.setView(project.view.c, project.view.z);
  else map.fitBounds(Tiles.TENERIFE);
  renderAll();
  updateCoordBox();
  startGPS();
  if (project.layers.length && project.lastBackup && Date.now() - project.lastBackup > 7 * 864e5) toast('Hace más de una semana que no guardas una copia del proyecto (Exportar).', 5000);
})();
// iPhone como app de inicio: Safari a veces da una altura menor que la pantalla y deja una franja negra abajo
function fixHeight() {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  let h = window.innerHeight;
  if (standalone && screen.height && screen.width) {
    const full = matchMedia('(orientation: landscape)').matches ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    if (full > h && full - h < 160) h = full;
  }
  document.documentElement.style.setProperty('--app-h', h + 'px');
  map.invalidateSize();
}
fixHeight();
window.addEventListener('resize', () => setTimeout(fixHeight, 100));
window.addEventListener('orientationchange', () => setTimeout(fixHeight, 300));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
