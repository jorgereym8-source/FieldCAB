# FieldCAB

Mapa de campo **sin conexión** para Tenerife, al estilo de QField, como web app (PWA) para iPhone.

**App:** https://jorgereym8-source.github.io/FieldCAB/

## Instalar en el iPhone
1. Abre el enlace en **Safari** con cobertura.
2. Compartir → **Añadir a pantalla de inicio**.
3. Ábrela desde el icono. A partir de ahí funciona sin conexión.

## Qué hace
- **Mapa de fondo:** ortofoto de GRAFCAN (OrtoExpress), PNOA del IGN o satélite de Esri. En *Mapas* se descarga la zona que ves en pantalla (hasta zoom 19–20) o Tenerife entera en vista general (zoom 9–14). Todo lo que ves con cobertura también se guarda solo.
- **Capas:** KML y KMZ (QGIS, Google Earth, My Maps), Shapefile (.zip, o .shp + .dbf + .prj juntos) y GeoJSON. Lee los atributos de `ExtendedData` y también los de la descripción escritos como `Clave: valor` (como hace Google Earth). Las carpetas del KML pasan a ser el atributo *Carpeta*.
- **Estilo y filtros por capa:** color original del archivo, color único, por categorías o por rangos numéricos; etiqueta con cualquier atributo; ocultar elementos según los valores de un atributo.
- **Edición en campo:** tocar un elemento muestra atributos y coordenadas **UTM 28N REGCAN95** (EPSG:4083) de cada vértice. Se pueden escribir las coordenadas, poner un vértice en la posición GPS, arrastrar vértices, insertar y borrar vértices, crear puntos, líneas y polígonos (con la cruz central, el GPS o tocando el mapa), borrar elementos, cambiar atributos y añadir campos. Botón ↶ para deshacer.
  Si un punto tiene atributos `X`/`Y` con su propia coordenada UTM, se actualizan al moverlo.
- **Exportar:** KML por capa con los cambios, los atributos (`ExtendedData`) y los colores que se ven en el mapa; lo leen QGIS y Google Earth. También copia completa del proyecto (.json) para restaurarla o pasarla a otro móvil.

## Datos
Todo se guarda en el propio dispositivo (IndexedDB y Cache Storage). Safari puede borrar los datos de una web que lleva semanas sin abrirse: guarda una copia del proyecto al terminar cada salida.

## Archivos
`index.html`, `style.css`, `js/` (app, formatos KML/Shape, teselas, coordenadas), `sw.js` (funcionamiento sin conexión), `vendor/` (Leaflet, proj4, JSZip, shpjs).
