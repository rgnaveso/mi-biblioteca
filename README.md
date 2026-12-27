# Mi Biblioteca (Visor móvil de Calibre en OneDrive)

Aplicación web progresiva (PWA) ligera y sin dependencias externas para explorar, buscar y descargar libros de una biblioteca de **Calibre** alojada en **OneDrive**.

## Características principales

- **Sin servidor ni dependencias:** HTML, CSS y JavaScript nativo con autenticación OAuth 2.0 (PKCE) directa contra Microsoft Graph API.
- **Carga instantánea y uso offline:**
  - El índice completo (`indice.json.gz`) se descomprime en el navegador con `DecompressionStream("gzip")` y se guarda en `CacheStorage` validando su `eTag`.
  - Las miniaturas de portadas se solicitan en lotes de 20 (`/$batch`) y se guardan en caché local (`portadas-v1`) junto con los bloques de sinopsis (`descripciones-v1`).
- **Filtrado rápido:** Búsqueda por título, autor, serie o etiqueta, ordenación con soporte de números de serie y chips interactivos en la ficha del libro para filtrar por autor, serie o etiqueta de un toque.
- **Explorar:** listas de autores, series y etiquetas con el número de libros de cada una, y botón «Al azar».
- **Listas personales:** «Favoritos», «Quiero leer» y «Leído» se marcan desde la ficha y se guardan solo en el dispositivo (`localStorage`); la lista se filtra por cada una.
- **Aviso de índice antiguo:** la lista avisa cuando el índice tiene más días de los indicados en Ajustes (14 por defecto; 0 lo desactiva).
- **Descarga y envío directo:** un botón por cada formato del libro en Calibre (EPUB, PDF, MOBI, AZW3…), con nombre «Título - Autor», o apertura directa en el lector del móvil mediante `navigator.share`.

## Estructura de archivos

- `index.html`, `estilo.css`, `app.js`, `config.js`: Aplicación web.
- `sw.js`, `manifest.webmanifest`, `icono*`: Soporte de instalación como PWA y caché de la interfaz.
- `generar_indice.py`: Script en Python que lee `metadata.db` de Calibre y genera `indice.json.gz` y `descripciones/XXXX.json.gz`.

## Cómo actualizar el índice desde el ordenador

Cada vez que añadas o modifiques libros en Calibre, ejecuta:

```bash
python generar_indice.py "C:\Ruta\A\OneDrive\Biblioteca" "C:\Ruta\A\OneDrive\CalibreMovil"
```

Una vez que OneDrive sincronice la carpeta `CalibreMovil`, la app detectará automáticamente el nuevo `eTag` de `indice.json.gz` al abrirse (o pulsando **Volver a descargar el índice** en Ajustes ⚙).

## Configuración en Azure (una sola vez)

1. En [Microsoft Entra / Azure App Registrations](https://portal.azure.com/), registra una aplicación de tipo **Single-page application (SPA)** para cuentas personales de Microsoft.
2. Añade la URL donde alojes la web como **URI de redirección** y concede el permiso delegado `Files.Read`.
3. Copia el **ID de aplicación (cliente)** en `config.js` o en la pantalla de **Ajustes (⚙)** de la app.
