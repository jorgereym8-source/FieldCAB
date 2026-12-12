'use strict';
// Lectura de KML / KMZ / Shapefile / GeoJSON y escritura de KML
const Formats = (() => {
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

  function newLayer(name, fileName) {
    return {
      id: uid(), name, fileName: fileName || name, created: Date.now(),
      fields: [{ key: 'name', label: 'Nombre' }],
      features: [],
      style: { visible: true, mode: 'orig', color: '#ffb300', field: null, catColors: {}, labelField: null, filterField: null, hidden: {} },
    };
  }
  function ensureField(layer, key, label, extra) {
    let f = layer.fields.find(x => x.key === key);
    if (!f) { f = Object.assign({ key, label: label || key }, extra || {}); layer.fields.push(f); }
    return f;
  }

  // ---------- KML ----------
  const kids = (el, n) => el ? Array.from(el.children).filter(c => c.localName === n) : [];
  const kid = (el, n) => kids(el, n)[0] || null;
  const desc1 = (el, n) => el ? el.getElementsByTagNameNS('*', n)[0] || null : null;
  const txt = el => el ? el.textContent.trim() : '';

  function kmlColor(c) { // aabbggrr -> {css, a}
    c = (c || '').trim().replace('#', '');
    if (c.length !== 8) return null;
    return { css: '#' + c.slice(6, 8) + c.slice(4, 6) + c.slice(2, 4), a: parseInt(c.slice(0, 2), 16) };
  }
  function parseStyleEl(st) {
    if (!st) return {};
    const out = {};
    const icon = kid(st, 'IconStyle');
    if (icon) {
      const col = kmlColor(txt(kid(icon, 'color')));
      if (col && col.css !== '#ffffff') out.icon = col.css;
      const href = txt(desc1(icon, 'href'));
      const m = href.match(/[?&]color=([0-9a-fA-F]{6})/);
      if (!out.icon && m) out.icon = '#' + m[1].toLowerCase();
    }
    const line = kid(st, 'LineStyle');
    if (line) { const col = kmlColor(txt(kid(line, 'color'))); if (col) out.line = col.css; }
    const poly = kid(st, 'PolyStyle');
    if (poly) { const col = kmlColor(txt(kid(poly, 'color'))); if (col && col.a > 0x20 && col.css !== '#ffffff') out.poly = col.css; }
    return out;
  }

  function parseCoords(s) {
    return s.trim().split(/\s+/).filter(Boolean).map(t => {
      const a = t.split(',').map(Number);
      return a.length > 2 && !isNaN(a[2]) && a[2] !== 0 ? [a[0], a[1], a[2]] : [a[0], a[1]];
    }).filter(a => !isNaN(a[0]) && !isNaN(a[1]));
  }
  function openRing(r) {
    if (r.length > 1) { const a = r[0], b = r[r.length - 1]; if (a[0] === b[0] && a[1] === b[1]) r.pop(); }
    return r;
  }
  function parseGeom(el, parts) {
    for (const c of Array.from(el.children)) {
      const n = c.localName;
      if (n === 'Point') { const p = parseCoords(txt(desc1(c, 'coordinates'))); if (p[0]) parts.push({ type: 'Point', coords: p[0] }); }
      else if (n === 'LineString') { const p = parseCoords(txt(desc1(c, 'coordinates'))); if (p.length) parts.push({ type: 'LineString', coords: p }); }
      else if (n === 'LinearRing') { const p = openRing(parseCoords(txt(desc1(c, 'coordinates')))); if (p.length) parts.push({ type: 'Polygon', coords: [p] }); }
      else if (n === 'Polygon') {
        const rings = [];
        const ob = kid(c, 'outerBoundaryIs');
        if (ob) rings.push(openRing(parseCoords(txt(desc1(ob, 'coordinates')))));
        for (const ib of kids(c, 'innerBoundaryIs')) for (const lr of kids(ib, 'LinearRing')) rings.push(openRing(parseCoords(txt(desc1(lr, 'coordinates')))));
        if (rings.length && rings[0].length) parts.push({ type: 'Polygon', coords: rings });
      }
      else if (n === 'MultiGeometry') parseGeom(c, parts);
    }
  }

  function htmlToLines(html) {
    const s = String(html)
      .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '');
    const ta = document.createElement('textarea');
    ta.innerHTML = s;
    return ta.value.replace(/ /g, ' ').split(/\n/).map(x => x.trim()).filter(Boolean);
  }
  const KV = /^([^:]{1,40}?)\s*:\s*(.*)$/;
  function parseDescription(raw) {
    if (!raw) return null;
    const lines = htmlToLines(raw);
    const kv = lines.filter(l => KV.test(l) && !/^https?$/i.test(l.match(KV)[1]));
    if (kv.length >= 2 || (kv.length === 1 && lines.length === 1)) {
      return { lines: lines.map(l => { const m = l.match(KV); return m && !/^https?$/i.test(m[1]) ? { k: m[1].trim(), v: m[2].trim() } : { t: l }; }) };
    }
    return { raw };
  }

  function parseKML(text, fileName) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('El KML no es válido');
    const root = doc.documentElement;
    const docEl = desc1(root, 'Document') || root;
    const layer = newLayer(txt(kid(docEl, 'name')) || fileName.replace(/\.(kml|kmz)$/i, ''), fileName);

    // esquemas
    const schemaMap = {};
    for (const sc of Array.from(root.getElementsByTagNameNS('*', 'Schema'))) {
      const id = sc.getAttribute('id') || sc.getAttribute('name');
      const m = {};
      for (const sf of kids(sc, 'SimpleField')) m[sf.getAttribute('name')] = txt(kid(sf, 'displayName')) || sf.getAttribute('name');
      schemaMap[id] = m; schemaMap[sc.getAttribute('name')] = m;
    }
    // estilos
    const styles = {}, maps = {};
    for (const st of Array.from(root.getElementsByTagNameNS('*', 'Style'))) {
      let id = st.getAttribute('id');
      if (!id && st.parentElement && st.parentElement.localName === 'CascadingStyle') id = st.parentElement.getAttribute('kml:id') || st.parentElement.getAttribute('id');
      if (id) styles[id] = parseStyleEl(st);
    }
    for (const sm of Array.from(root.getElementsByTagNameNS('*', 'StyleMap'))) {
      const pair = kids(sm, 'Pair').find(p => txt(kid(p, 'key')) === 'normal');
      if (pair) maps[sm.getAttribute('id')] = txt(kid(pair, 'styleUrl')).replace(/^.*#/, '');
    }
    const resolve = url => {
      let id = (url || '').replace(/^.*#/, '');
      for (let i = 0; i < 3 && maps[id]; i++) id = maps[id];
      return styles[id] || {};
    };

    let anyFolder = false;
    const pms = Array.from(root.getElementsByTagNameNS('*', 'Placemark'));
    for (const pm of pms) {
      const parts = [];
      parseGeom(pm, parts);
      if (!parts.length) continue;
      const f = { id: uid(), props: {}, parts, desc: null, color: null };
      f.props.name = txt(kid(pm, 'name'));
      // carpeta
      const path = [];
      for (let p = pm.parentElement; p && p !== docEl && p !== root; p = p.parentElement) if (p.localName === 'Folder') path.unshift(txt(kid(p, 'name')));
      if (path.length) { anyFolder = true; f.props.carpeta = path.join(' / '); }
      // ExtendedData
      const ed = kid(pm, 'ExtendedData');
      if (ed) {
        for (const d of kids(ed, 'Data')) {
          const key = d.getAttribute('name'); if (!key) continue;
          ensureField(layer, key, txt(kid(d, 'displayName')) || key);
          f.props[key] = txt(kid(d, 'value'));
        }
        for (const sd of kids(ed, 'SchemaData')) {
          const sm = schemaMap[(sd.getAttribute('schemaUrl') || '').replace(/^.*#/, '')] || {};
          for (const s of kids(sd, 'SimpleData')) {
            const key = sm[s.getAttribute('name')] || s.getAttribute('name');
            ensureField(layer, key, key);
            f.props[key] = s.textContent.trim();
          }
        }
      }
      // descripción
      const dEl = kid(pm, 'description');
      f.desc = parseDescription(dEl ? dEl.textContent : '');
      if (f.desc && f.desc.lines) {
        for (const l of f.desc.lines) if (l.k) {
          const fd = ensureField(layer, l.k, l.k, { fromDesc: true });
          if (!(l.k in f.props) || f.props[l.k] === '') f.props[l.k] = l.v;
          fd.fromDesc = true;
        }
      }
      // color original
      const inline = parseStyleEl(kid(pm, 'Style'));
      const st = Object.assign({}, resolve(txt(kid(pm, 'styleUrl'))), inline);
      const t = parts[0].type;
      f.color = t === 'Point' ? (st.icon || st.line || null) : (st.line || st.poly || null);
      layer.features.push(f);
    }
    if (anyFolder) ensureField(layer, 'carpeta', 'Carpeta');
    // rellenar campos ausentes
    for (const f of layer.features) for (const fd of layer.fields) if (!(fd.key in f.props)) f.props[fd.key] = '';
    return layer;
  }

  // ---------- GeoJSON / Shapefile ----------
  function gjToParts(g, parts) {
    if (!g) return;
    const ring = r => openRing(r.map(c => c.length > 2 && c[2] ? [c[0], c[1], c[2]] : [c[0], c[1]]));
    const pt = c => c.length > 2 && c[2] ? [c[0], c[1], c[2]] : [c[0], c[1]];
    switch (g.type) {
      case 'Point': parts.push({ type: 'Point', coords: pt(g.coordinates) }); break;
      case 'MultiPoint': g.coordinates.forEach(c => parts.push({ type: 'Point', coords: pt(c) })); break;
      case 'LineString': parts.push({ type: 'LineString', coords: g.coordinates.map(pt) }); break;
      case 'MultiLineString': g.coordinates.forEach(l => parts.push({ type: 'LineString', coords: l.map(pt) })); break;
      case 'Polygon': parts.push({ type: 'Polygon', coords: g.coordinates.map(ring) }); break;
      case 'MultiPolygon': g.coordinates.forEach(p => parts.push({ type: 'Polygon', coords: p.map(ring) })); break;
      case 'GeometryCollection': g.geometries.forEach(x => gjToParts(x, parts)); break;
    }
  }
  function fromGeoJSON(fc, name, fileName) {
    const layer = newLayer(name, fileName);
    const feats = fc.type === 'FeatureCollection' ? fc.features : fc.type === 'Feature' ? [fc] : [];
    const nameKey = ['name', 'Name', 'NAME', 'nombre', 'Nombre', 'NOMBRE'];
    for (const ft of feats) {
      const parts = []; gjToParts(ft.geometry, parts);
      if (!parts.length) continue;
      const f = { id: uid(), props: { name: '' }, parts, desc: null, color: null };
      for (const [k, v] of Object.entries(ft.properties || {})) {
        if (v !== null && typeof v === 'object') continue;
        if (k === 'name') { f.props.name = v == null ? '' : String(v); continue; }
        ensureField(layer, k, k);
        f.props[k] = v == null ? '' : String(v);
      }
      if (!f.props.name) { const k = nameKey.find(k => f.props[k]); if (k) f.props.name = f.props[k]; }
      layer.features.push(f);
    }
    for (const f of layer.features) for (const fd of layer.fields) if (!(fd.key in f.props)) f.props[fd.key] = '';
    return layer;
  }

  // ---------- lectura de archivos ----------
  const ext = n => (n.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
  async function readFiles(fileList) {
    const files = Array.from(fileList);
    const layers = [];
    const shpSets = {};
    for (const f of files) {
      const e = ext(f.name);
      if (['shp', 'dbf', 'prj', 'shx', 'cpg'].includes(e)) {
        const base = f.name.slice(0, -(e.length + 1));
        (shpSets[base] = shpSets[base] || []).push(f);
      }
    }
    for (const f of files) {
      const e = ext(f.name);
      if (e === 'kml') layers.push(parseKML(await f.text(), f.name));
      else if (e === 'kmz') layers.push(...await readKMZ(await f.arrayBuffer(), f.name));
      else if (e === 'zip') layers.push(...await readZip(await f.arrayBuffer(), f.name));
      else if (e === 'geojson' || e === 'json') {
        const j = JSON.parse(await f.text());
        if (j && j.fieldcab) throw new Error('Esto es una copia de seguridad: ábrela desde Más › Restaurar copia');
        layers.push(fromGeoJSON(j, f.name.replace(/\.[^.]+$/, ''), f.name));
      }
    }
    for (const [base, set] of Object.entries(shpSets)) {
      if (!set.some(f => ext(f.name) === 'shp')) continue;
      const zip = new JSZip();
      for (const f of set) zip.file(f.name, await f.arrayBuffer());
      const buf = await zip.generateAsync({ type: 'arraybuffer' });
      layers.push(...await readShpZip(buf, base));
      if (!set.some(f => ext(f.name) === 'prj')) layers[layers.length - 1].warn = 'Sin archivo .prj: se ha supuesto que las coordenadas son latitud/longitud.';
    }
    if (!layers.length) throw new Error('No reconozco ningún archivo. Usa KML, KMZ, Shape (.zip o .shp+.dbf+.prj) o GeoJSON.');
    return layers;
  }
  async function readKMZ(buf, name) {
    const zip = await JSZip.loadAsync(buf);
    const kmls = Object.values(zip.files).filter(f => !f.dir && /\.kml$/i.test(f.name));
    if (!kmls.length) throw new Error('El KMZ no contiene ningún KML');
    kmls.sort((a, b) => (b.name === 'doc.kml') - (a.name === 'doc.kml'));
    const l = parseKML(await kmls[0].async('string'), name);
    return [l];
  }
  async function readZip(buf, name) {
    const zip = await JSZip.loadAsync(buf);
    const names = Object.keys(zip.files);
    if (names.some(n => /\.kml$/i.test(n)) && !names.some(n => /\.shp$/i.test(n))) return readKMZ(buf, name);
    return readShpZip(buf, name.replace(/\.zip$/i, ''));
  }
  async function readShpZip(buf, name) {
    let res = await shp(buf);
    if (!Array.isArray(res)) res = [res];
    return res.map((fc, i) => fromGeoJSON(fc, (fc.fileName ? fc.fileName.split('/').pop() : name) || name + (i ? '_' + i : ''), name + '.zip'));
  }

  // ---------- escritura KML ----------
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const cdata = s => '<![CDATA[' + String(s).replace(/\]\]>/g, ']]]]><![CDATA[>') + ']]>';
  const toKmlColor = (css, a) => (a || 'ff') + css.slice(5, 7) + css.slice(3, 5) + css.slice(1, 3);
  const fmtC = c => c[0].toFixed(8).replace(/0+$/, '').replace(/\.$/, '') + ',' + c[1].toFixed(8).replace(/0+$/, '').replace(/\.$/, '') + ',' + (c[2] || 0);

  function geomKML(p) {
    if (p.type === 'Point') return `<Point><coordinates>${fmtC(p.coords)}</coordinates></Point>`;
    if (p.type === 'LineString') return `<LineString><tessellate>1</tessellate><coordinates>${p.coords.map(fmtC).join(' ')}</coordinates></LineString>`;
    const ring = r => { const rr = r.concat([r[0]]); return `<LinearRing><coordinates>${rr.map(fmtC).join(' ')}</coordinates></LinearRing>`; };
    return `<Polygon><tessellate>1</tessellate><outerBoundaryIs>${ring(p.coords[0])}</outerBoundaryIs>${p.coords.slice(1).map(r => `<innerBoundaryIs>${ring(r)}</innerBoundaryIs>`).join('')}</Polygon>`;
  }
  function descHTML(f) {
    if (!f.desc) return '';
    if (f.desc.raw != null) return f.desc.raw;
    return f.desc.lines.map(l => '<div>' + esc(l.k ? `${l.k}: ${f.props[l.k] == null ? '' : f.props[l.k]}` : l.t) + '<br></div>').join('');
  }
  // colorOf(f) -> '#rrggbb'
  function toKML(layer, colorOf) {
    const colors = new Set();
    const pmXml = f => {
      const col = colorOf(f); colors.add(col);
      const data = layer.fields.filter(fd => fd.key !== 'name').map(fd =>
        `<Data name="${esc(fd.key)}">${fd.label && fd.label !== fd.key ? `<displayName>${esc(fd.label)}</displayName>` : ''}<value>${esc(f.props[fd.key])}</value></Data>`).join('');
      const geom = f.parts.length === 1 ? geomKML(f.parts[0]) : `<MultiGeometry>${f.parts.map(geomKML).join('')}</MultiGeometry>`;
      const d = descHTML(f);
      return `<Placemark><name>${esc(f.props.name)}</name>${d ? `<description>${cdata(d)}</description>` : ''}<styleUrl>#c${col.slice(1)}</styleUrl>${data ? `<ExtendedData>${data}</ExtendedData>` : ''}${geom}</Placemark>`;
    };
    let body = '';
    const hasFolders = layer.fields.some(fd => fd.key === 'carpeta') && layer.features.some(f => f.props.carpeta);
    if (hasFolders) {
      const groups = new Map();
      for (const f of layer.features) { const k = f.props.carpeta || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
      for (const [k, fs] of groups) body += k ? `<Folder><name>${esc(k)}</name>${fs.map(pmXml).join('\n')}</Folder>\n` : fs.map(pmXml).join('\n');
    } else body = layer.features.map(pmXml).join('\n');
    const styles = Array.from(colors).map(c => `<Style id="c${c.slice(1)}"><IconStyle><color>${toKmlColor(c)}</color><scale>1</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle><LabelStyle><scale>0.8</scale></LabelStyle><LineStyle><color>${toKmlColor(c)}</color><width>3</width></LineStyle><PolyStyle><color>${toKmlColor(c, '66')}</color></PolyStyle></Style>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
<Document>
<name>${esc(layer.name)}</name>
${styles}
${body}
</Document>
</kml>
`;
  }

  return { parseKML, readFiles, toKML, newLayer, ensureField, uid };
})();
