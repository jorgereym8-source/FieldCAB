'use strict';
// Coordenadas: UTM 28N REGCAN95 (EPSG:4083) <-> WGS84
const UTM28 = '+proj=utm +zone=28 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
const Geo = {
  toUTM(lng, lat) { return proj4('WGS84', UTM28, [lng, lat]); },
  fromUTM(x, y) { return proj4(UTM28, 'WGS84', [x, y]); },
  fmtM(v) { return v.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); },
  fmtUTM(lng, lat) { const [x, y] = Geo.toUTM(lng, lat); return `X ${Geo.fmtM(x)} · Y ${Geo.fmtM(y)}`; },
  fmtLL(lng, lat) { return `${lat.toFixed(6)}, ${lng.toFixed(6)}`; },
  parseNum(s) {
    if (typeof s === 'number') return s;
    s = String(s).trim().replace(/\s/g, '');
    const d = s.lastIndexOf('.'), c = s.lastIndexOf(',');
    if (d >= 0 && c >= 0) {
      s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    } else if (c >= 0) {
      s = (s.match(/,/g).length === 1) ? s.replace(',', '.') : s.replace(/,/g, '');
    } else if (d >= 0 && s.match(/\./g).length > 1) {
      s = s.replace(/\./g, '');
    }
    return parseFloat(s);
  },
  // todos los vértices de una entidad como referencias [parte, anillo, índice]
  vertexRefs(f) {
    const out = [];
    f.parts.forEach((p, pi) => {
      if (p.type === 'Point') out.push({ pi, ri: -1, i: -1, c: p.coords });
      else if (p.type === 'LineString') p.coords.forEach((c, i) => out.push({ pi, ri: -1, i, c }));
      else p.coords.forEach((ring, ri) => ring.forEach((c, i) => out.push({ pi, ri, i, c })));
    });
    return out;
  },
  setVertex(f, ref, lng, lat) {
    const p = f.parts[ref.pi];
    let c;
    if (p.type === 'Point') c = p.coords;
    else if (p.type === 'LineString') c = p.coords[ref.i];
    else c = p.coords[ref.ri][ref.i];
    c[0] = lng; c[1] = lat; c.length = 2; // la altitud antigua deja de ser válida
  },
  bounds(features) {
    let b = null;
    for (const f of features) for (const v of Geo.vertexRefs(f)) {
      const ll = L.latLng(v.c[1], v.c[0]);
      b = b ? b.extend(ll) : L.latLngBounds(ll, ll);
    }
    return b;
  },
  center(f) {
    const p = f.parts[0];
    if (!p) return null;
    if (p.type === 'Point') return L.latLng(p.coords[1], p.coords[0]);
    const b = Geo.bounds([f]);
    return b ? b.getCenter() : null;
  },
  isNum(v) { return v !== '' && v != null && /^-?\d+([.,]\d+)?$/.test(String(v).trim()); },
};
