# Mi Biblioteca (visor móvil de Calibre en OneDrive)

Aplicación web progresiva (PWA) ligera y sin dependencias externas para explorar, buscar y descargar libros de una biblioteca de **Calibre** alojada en **OneDrive**.

Web publicada: <https://rgnaveso.github.io/mi-biblioteca/>

## Características principales

- **Sin servidor ni dependencias:** HTML, CSS y JavaScript nativo con autenticación OAuth 2.0 (PKCE) directa contra Microsoft Graph API.
- **Carga instantánea y uso offline:**
  - El índice completo (`indice.json.gz`) se descomprime en el navegador con `DecompressionStream("gzip")` y se guarda en `CacheStorage` validando su `eTag`.
  - Las miniaturas de portadas se solicitan en lotes de 20 (`/$batch`) y se guardan en caché local (`portadas-v1`, con un máximo de 2.000) junto con los bloques de sinopsis (`descripciones-v1`).
- **Filtrado rápido:** búsqueda por título, autor, serie o etiqueta (sin distinguir tildes ni mayúsculas), ordenación con soporte de números de serie y enlaces en la ficha del libro para ver todos los libros de ese autor, serie o etiqueta.
- **Explorar:** listas de autores, series y etiquetas con el número de libros de cada una, y botón «Al azar».
- **Listas personales:** «Favoritos», «Quiero leer» y «Leído» se marcan desde la ficha y se guardan solo en el dispositivo (`localStorage`); la lista se filtra por cada una.
- **Aviso de índice antiguo:** la lista avisa cuando el índice tiene más días de los indicados en Ajustes (14 por defecto; 0 lo desactiva).
- **Descarga y envío directo:** un botón por cada formato del libro en Calibre (EPUB, PDF, MOBI, AZW3…), con nombre «Título - Autor», o apertura directa en el lector del móvil mediante `navigator.share`.

## Estructura de archivos

- `index.html`, `estilo.css`, `app.js`, `config.js`: aplicación web.
- `sw.js`, `manifest.webmanifest`, `icono*`: instalación como PWA y caché de la interfaz.
- `generar_indice.py`: script en Python que lee `metadata.db` de Calibre y genera `indice.json.gz` y `descripciones/XXXX.json.gz`.
- `tests/`, `package.json`, `.github/workflows/pruebas.yml`: pruebas automáticas (ver más abajo). La app no las necesita para funcionar.

En OneDrive, la app espera esta estructura (las carpetas se pueden cambiar en Ajustes ⚙):

```
OneDrive/
├── Biblioteca/       ← biblioteca de Calibre (metadata.db y carpetas de autores)
└── CalibreMovil/     ← lo que genera el script: indice.json.gz y descripciones/
```

## Actualizar el índice

Cada vez que añadas o modifiques libros en Calibre, ejecuta en PowerShell, desde la carpeta del proyecto:

```powershell
py generar_indice.py "$env:OneDrive\Biblioteca" "$env:OneDrive\CalibreMovil"
```

Indica siempre las dos carpetas: sin ellas, el script busca `..\Biblioteca` junto a la carpeta del proyecto y falla con «No se encontró metadata.db». El script solo lee `metadata.db`, así que se puede ejecutar con Calibre abierto.

Cuando OneDrive sincroniza `CalibreMovil`, la app detecta el cambio sola al abrirse y descarga el índice nuevo. También se puede forzar con **Volver a descargar el índice** en Ajustes ⚙.

### Actualizarlo automáticamente cada día (opcional)

Para que Windows lo ejecute todos los días a las 3:00 (o en cuanto se encienda el ordenador, si estaba apagado a esa hora), ejecuta una vez en PowerShell, desde la carpeta del proyecto:

```powershell
$py = (Get-Command py).Source
$accion = New-ScheduledTaskAction -Execute $py -Argument "`"$PWD\generar_indice.py`" `"$env:OneDrive\Biblioteca`" `"$env:OneDrive\CalibreMovil`""
$hora = New-ScheduledTaskTrigger -Daily -At 3am
$opciones = New-ScheduledTaskSettingsSet -StartWhenAvailable
Register-ScheduledTask -TaskName "Mi Biblioteca - indice" -Action $accion -Trigger $hora -Settings $opciones
```

Se puede ver, ejecutar a mano o borrar en el **Programador de tareas** de Windows. Si mueves la carpeta del proyecto, bórrala y créala de nuevo.

## Publicación

GitHub Pages publica la web automáticamente desde la rama `main`. Tras fusionar un cambio:

- La web nueva tarda **hasta unos 10 minutos** en verse: GitHub Pages deja que el navegador guarde los ficheros durante ese tiempo. Si la app sigue mostrando la versión anterior (o un error ya corregido), espera y recarga.
- Cuando cambia algún fichero de la interfaz, hay que subir `VERSION` en `sw.js` (`"v8"` → `"v9"`) para que el service worker renueve su caché.
- Si un cambio afecta a `generar_indice.py`, hay que volver a ejecutar el script después.

## Configuración en Azure (una sola vez)

1. En [Microsoft Entra / Registros de aplicaciones](https://portal.azure.com/), registra una aplicación para **cuentas personales de Microsoft** (la app inicia sesión contra `login.microsoftonline.com/consumers`).
2. En **Autenticación**, añade una plataforma **Aplicación de página única (SPA)** con esta URI de redirección, exactamente así, con la barra final:
   `https://rgnaveso.github.io/mi-biblioteca/`
3. En **Permisos de API**, el permiso delegado de Microsoft Graph `Files.Read` (la app pide también `offline_access` para no tener que iniciar sesión cada hora).
4. Copia el **ID de aplicación (cliente)** en `config.js` o en la pantalla de **Ajustes (⚙)** de la app.

## Datos que la app guarda en el móvil

| Qué | Dónde | Cómo se borra |
| --- | --- | --- |
| Índice | caché `indice` | Ajustes → Volver a descargar el índice |
| Sinopsis | caché `descripciones-v1` | se borra sola al cambiar el índice |
| Portadas (máx. 2.000) | caché `portadas-v1` | Ajustes → Borrar portadas guardadas |
| Favoritos, Quiero leer, Leído | `localStorage` (`marcas`) | borrando los datos del sitio en el navegador |
| Sesión de OneDrive | `localStorage` (`auth`) | Ajustes → Cerrar sesión |

La app pide al navegador almacenamiento persistente para que no borre estos datos cuando falte espacio. Las listas personales no se comparten entre dispositivos.

## Problemas frecuentes

- **«Sin respuesta de graph.microsoft.com…» o «Failed to fetch»:** el navegador no llega al servidor. Suele ser un bloqueador de anuncios, una VPN o un DNS privado del móvil. Prueba con Chrome y sin esas opciones.
- **«No encuentro CalibreMovil/indice.json.gz»:** falta ejecutar el script o OneDrive aún no lo ha subido.
- **La app no muestra un cambio recién publicado:** ver [Publicación](#publicación).
- **Al descargar, el libro se queda en «Descargado… Pulsa Guardar»:** es normal cuando la descarga tarda; el navegador solo respeta el nombre del fichero si se guarda justo después de un toque, así que pide un segundo toque.

## Trabajar con el código en el ordenador (Git)

Para que la copia del ordenador y GitHub no se separen, trabaja con un clon de Git en lugar de copiar ficheros a mano:

1. Instala [GitHub Desktop](https://desktop.github.com/) e inicia sesión con tu cuenta de GitHub.
2. **File → Clone repository**, elige `rgnaveso/mi-biblioteca` y, como carpeta, una que **no esté dentro de OneDrive**, por ejemplo `C:\Users\<tu usuario>\Proyectos\mi-biblioteca`. OneDrive y Git no se llevan bien: OneDrive puede sincronizar a medias la carpeta interna `.git` y estropearla. Ojo: si OneDrive guarda tu carpeta Documentos, la que propone GitHub Desktop por defecto también está dentro de OneDrive.
3. Cuando se fusione una pull request, pulsa **Fetch origin** y después **Pull origin** para traer los cambios.
4. Ejecuta el script desde esa carpeta (ver [Actualizar el índice](#actualizar-el-índice)). Si tenías una tarea programada, créala de nuevo desde allí.
5. Para cambiar algo tú mismo: **Branch → New branch**, edita, haz **Commit**, **Push origin** y **Create Pull Request**.

## Pruebas automáticas

Con cada push, GitHub ejecuta las pruebas en sus servidores (pestaña **Actions** del repositorio; en una pull request aparecen como comprobaciones). No tocan la web publicada ni OneDrive:

- `tests/test_generar_indice.py`: crea una biblioteca de Calibre de prueba (`tests/biblioteca_prueba.py`) y comprueba el índice que genera el script: campos, formatos, autores, series, columnas de leído y páginas, sinopsis y rutas con espacios, eñes y `#`.
- `tests/e2e.mjs`: abre la app en Chromium en modo `?local` con esa biblioteca y prueba la lista, la búsqueda, la ficha, las descargas por formato y su nombre, las listas personales, Explorar, «Al azar», el aviso de índice antiguo y el límite de portadas.

Para ejecutarlas en el ordenador (necesitan Python y Node.js):

```powershell
py -m unittest discover -s tests -v
npm install
npx playwright install chromium
npm test
```

### Modo de prueba local

Abriendo la app en `http://localhost` con `?local` en la dirección, no inicia sesión en OneDrive: lee la biblioteca y el índice de una carpeta `prueba_local` situada junto a la del proyecto (`prueba_local/Biblioteca` y `prueba_local/CalibreMovil`). Es lo que usa `tests/e2e.mjs`.
