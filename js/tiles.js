'use strict';
// Mapas de fondo y descarga de teselas para uso sin conexión
const Tiles = (() => {
  const CACHE = 'fieldcab-tiles';
  const R = 20037508.342789244;
  const BASEMAPS = {
    grafcan: {
      name: 'Ortofoto GRAFCAN (OrtoExpress)', type: 'wms', maxNative: 20,
      url: 'https://idecan1.grafcan.es/ServicioWMS/OrtoExpress', layers: 'ortoexpress', format: 'image/jpeg',
      attribution: 'Ortofoto © <a href="https://www.grafcan.es">GRAFCAN</a>',
    },
    pnoa: {
      name: 'Ortofoto PNOA (IGN)', type: 'xyz', maxNative: 20,
      url: 'https://tms-pnoa-ma.idee.es/1.0.0/pnoa-ma/{z}/{x}/{-y}.jpeg',
      attribution: 'PNOA © <a href="https://www.ign.es">IGN</a>',
    },
    esri: {
      name: 'Satélite Esri World Imagery', type: 'xyz', maxNative: 19,
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Imágenes © Esri',
    },
  };
  const TENERIFE = L.latLngBounds([27.98, -16.94], [28.61, -16.10]);

  function tileURL(key, z, x, y) {
    const b = BASEMAPS[key];
    if (b.type === 'wms') {
      const s = 2 * R / Math.pow(2, z);
      const minx = -R + x * s, maxy = R - y * s, maxx = minx + s, miny = maxy - s;
      const bbox = [minx, miny, maxx, maxy].map(v => v.toFixed(2)).join(',');
      return `${b.url}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&LAYERS=${b.layers}&STYLES=&FORMAT=${encodeURIComponent(b.format)}&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX=${bbox}`;
    }
    return b.url.replace('{z}', z).replace('{x}', x).replace('{y}', y).replace('{-y}', Math.pow(2, z) - 1 - y);
  }

  const Layer = L.TileLayer.extend({
    getTileUrl(c) { return tileURL(this.options.bmKey, c.z, c.x, c.y); },
  });
  function makeLayer(key) {
    const b = BASEMAPS[key];
    return new Layer('', { bmKey: key, maxNativeZoom: b.maxNative, maxZoom: 22, attribution: b.attribution, keepBuffer: 4 });
  }

  // índices de teselas
  const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * Math.pow(2, z));
  const lat2y = (lat, z) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z)); };
  function ranges(bounds, z0, z1) {
    const out = [];
    for (let z = z0; z <= z1; z++) {
      const x0 = lon2x(bounds.getWest(), z), x1 = lon2x(bounds.getEast(), z);
      const y0 = lat2y(bounds.getNorth(), z), y1 = lat2y(bounds.getSouth(), z);
      out.push({ z, x0, x1, y0, y1, n: (x1 - x0 + 1) * (y1 - y0 + 1) });
    }
    return out;
  }
  const count = (bounds, z0, z1) => ranges(bounds, z0, z1).reduce((a, r) => a + r.n, 0);
  function* urls(key, bounds, z0, z1) {
    for (const r of ranges(bounds, z0, z1))
      for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) yield { z: r.z, x, y, url: tileURL(key, r.z, x, y) };
  }

  const noCorsHosts = new Set();
  async function fetchTile(cache, url) {
    if (await cache.match(url)) return 'cached';
    const host = new URL(url).host;
    let r;
    if (!noCorsHosts.has(host)) {
      try { r = await fetch(url, { mode: 'cors', cache: 'no-store' }); }
      catch (e) { noCorsHosts.add(host); }
    }
    if (!r) r = await fetch(url, { mode: 'no-cors', cache: 'no-store' });
    if (r.type !== 'opaque') {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const ct = r.headers.get('content-type') || '';
      if (ct && !ct.startsWith('image/')) throw new Error('Respuesta no es imagen: ' + ct);
    }
    await cache.put(url, r);
    return 'ok';
  }

  // descarga con progreso; devuelve {ok, cached, err}
  async function download(key, bounds, z0, z1, onProgress, signal) {
    const cache = await caches.open(CACHE);
    const total = count(bounds, z0, z1);
    const it = urls(key, bounds, z0, z1);
    const st = { ok: 0, cached: 0, err: 0, done: 0, total, lastErr: '' };
    async function worker() {
      for (;;) {
        if (signal && signal.aborted) return;
        const n = it.next(); if (n.done) return;
        try {
          const r = await fetchTile(cache, n.value.url);
          st[r === 'cached' ? 'cached' : 'ok']++;
        } catch (e) {
          // un reintento
          try { await new Promise(r => setTimeout(r, 600)); await fetchTile(cache, n.value.url); st.ok++; }
          catch (e2) { st.err++; st.lastErr = e2.message; }
        }
        st.done++;
        if (st.done % 5 === 0 || st.done === total) onProgress && onProgress(st);
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker));
    onProgress && onProgress(st);
    return st;
  }

  // borra las teselas de una zona que no estén cubiertas por otras zonas
  async function removeArea(area, others) {
    const cache = await caches.open(CACHE);
    const b = L.latLngBounds(area.bounds);
    const ob = others.filter(o => o.basemap === area.basemap).map(o => ({ b: L.latLngBounds(o.bounds), z0: o.z0, z1: o.z1 }));
    let n = 0;
    for (const t of urls(area.basemap, b, area.z0, area.z1)) {
      const tb = tileBounds(t.z, t.x, t.y);
      if (ob.some(o => t.z >= o.z0 && t.z <= o.z1 && o.b.intersects(tb))) continue;
      if (await cache.delete(t.url)) n++;
    }
    return n;
  }
  function tileBounds(z, x, y) {
    const n = Math.pow(2, z);
    const lon = x => x / n * 360 - 180;
    const lat = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
    return L.latLngBounds([lat(y + 1), lon(x)], [lat(y), lon(x + 1)]);
  }
  async function clearAll() { await caches.delete(CACHE); }

  return { BASEMAPS, TENERIFE, makeLayer, count, download, removeArea, clearAll, tileURL };
})();
