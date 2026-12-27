// Mi Biblioteca — visor de una biblioteca de Calibre guardada en OneDrive.
// Sin dependencias: autenticación OAuth (PKCE) y Microsoft Graph con fetch.

const $ = (s) => document.querySelector(s);
const GRAPH = "https://graph.microsoft.com/v1.0";
const AUTORIDAD = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const SCOPES = "Files.Read offline_access";

// Modo de prueba: en localhost con ?local se leen los ficheros del propio
// servidor (carpeta ../prueba_local) en lugar de OneDrive.
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname) &&
  new URLSearchParams(location.search).has("local");

// ---------------------------------------------------------------- ajustes
function ajustes() {
  const guardados = JSON.parse(localStorage.getItem("ajustes") || "{}");
  const a = { ...window.CONFIG, ...guardados };
  for (const k of ["rutaBiblioteca", "rutaIndice"]) a[k] = (a[k] || "").replace(/^\/+|\/+$/g, "");
  return a;
}

// ---------------------------------------------------------------- red
const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Un fallo de red (TypeError de fetch, "Failed to fetch") no dice a qué servidor
// no se pudo llegar: este error sí lo dice.
function errorRed(que, url) {
  const host = new URL(url, location.href).host;
  return new Error(`Sin respuesta de ${host} al ${que}. Comprueba la conexión, o si un ` +
    "bloqueador de anuncios, una VPN o un DNS privado está bloqueando ese servidor.");
}

// fetch que reintenta los fallos de red y, si no lo consigue, dice qué servidor falló.
async function pedir(url, opciones, que, intentos = 2) {
  for (let i = 1; ; i++) {
    try { return await fetch(url, opciones); }
    catch (e) {
      if (!(e instanceof TypeError)) throw e;
      if (i >= intentos) throw errorRed(que, url);
      await pausa(1000 * i);
    }
  }
}

// Descarga un fichero entero; si la conexión se corta a mitad, vuelve a empezar.
async function descargarUrl(url, que, intentos = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`Error ${r.status} al ${que}`);
      return await r.blob();
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      if (i >= intentos) throw errorRed(que, url);
      await pausa(1500 * i);
    }
  }
}

// ---------------------------------------------------------------- autenticación
const redirectUri = () => location.origin + location.pathname;

function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function iniciarSesion() {
  const { clientId } = ajustes();
  if (!clientId) { location.hash = "ajustes"; return; }
  const verificador = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const reto = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verificador)));
  const estado = b64url(crypto.getRandomValues(new Uint8Array(16)));
  localStorage.setItem("pkce", JSON.stringify({ verificador, estado }));
  const p = new URLSearchParams({
    client_id: clientId, response_type: "code", redirect_uri: redirectUri(),
    response_mode: "query", scope: SCOPES, code_challenge: reto,
    code_challenge_method: "S256", state: estado,
  });
  location.assign(`${AUTORIDAD}/authorize?${p}`);
}

async function pedirToken(params) {
  const r = await pedir(`${AUTORIDAD}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: ajustes().clientId, scope: SCOPES, ...params }),
  }, "iniciar sesión con Microsoft");
  const j = await r.json();
  if (!r.ok) throw new Error(j.error_description || j.error || "Error de autenticación");
  localStorage.setItem("auth", JSON.stringify({
    access: j.access_token, refresh: j.refresh_token,
    expira: Date.now() + (j.expires_in - 60) * 1000,
  }));
}

// Devuelve true si la URL traía un código de autorización y se canjeó.
async function procesarRetornoLogin() {
  const p = new URLSearchParams(location.search);
  if (p.has("error")) {
    history.replaceState(null, "", redirectUri());
    throw new Error(p.get("error_description") || p.get("error"));
  }
  if (!p.has("code")) return false;
  const guardado = JSON.parse(localStorage.getItem("pkce") || "{}");
  history.replaceState(null, "", redirectUri());
  if (guardado.estado !== p.get("state")) throw new Error("Respuesta de inicio de sesión no válida");
  localStorage.removeItem("pkce");
  await pedirToken({
    grant_type: "authorization_code", code: p.get("code"),
    redirect_uri: redirectUri(), code_verifier: guardado.verificador,
  });
  return true;
}

let renovando = null;
async function token({ forzar = false } = {}) {
  const a = JSON.parse(localStorage.getItem("auth") || "null");
  if (!a) return null;
  if (!forzar && a.expira > Date.now()) return a.access;
  if (!a.refresh) return null;
  renovando ??= pedirToken({ grant_type: "refresh_token", refresh_token: a.refresh })
    .catch(() => localStorage.removeItem("auth"))
    .finally(() => { renovando = null; });
  await renovando;
  return JSON.parse(localStorage.getItem("auth") || "null")?.access ?? null;
}

class SinSesion extends Error {}

async function graph(ruta, opciones = {}) {
  for (let intento = 0; intento < 2; intento++) {
    const t = await token({ forzar: intento > 0 });
    if (!t) throw new SinSesion("Sesión caducada");
    const r = await pedir(GRAPH + ruta, {
      ...opciones, headers: { ...(opciones.headers || {}), Authorization: `Bearer ${t}` },
    }, "consultar OneDrive");
    if (r.status === 401 && intento === 0) continue;
    if (!r.ok) {
      const e = new Error(`OneDrive respondió ${r.status}`);
      e.status = r.status;
      throw e;
    }
    return r.json();
  }
  throw new SinSesion("Sesión caducada");
}

// ---------------------------------------------------------------- origen de datos
const unir = (...partes) => partes.filter(Boolean).join("/");
const rutaGraph = (ruta) => "/me/drive/root:/" + ruta.split("/").map(encodeURIComponent).join("/") + ":";

const origen = LOCAL ? {
  async metadatos(ruta) {
    const r = await fetch("../prueba_local/" + ruta, { method: "HEAD" });
    if (!r.ok) throw Object.assign(new Error("No encontrado"), { status: r.status });
    return { eTag: r.headers.get("Last-Modified"), url: "../prueba_local/" + ruta };
  },
  async miniatura(ruta) { return "../prueba_local/" + ruta; },
} : {
  async metadatos(ruta) {
    const j = await graph(rutaGraph(ruta));
    return { eTag: j.eTag, url: j["@microsoft.graph.downloadUrl"], tam: j.size };
  },
  miniatura: (ruta, tam) => lotes.pedir(ruta, tam),
};

async function descargar(ruta) {
  const m = await origen.metadatos(ruta);
  return descargarUrl(m.url, "descargar el fichero");
}

async function gzipAJson(blob) {
  const flujo = blob.stream().pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(flujo).text());
}

// Las portadas guardadas en el móvil tienen un tope: al pasarlo se borran las más antiguas
// (CacheStorage devuelve las entradas en el orden en que se guardaron).
const MAX_PORTADAS = 2000;
let portadasNuevas = 0;
async function recortarPortadas(max = MAX_PORTADAS) {
  const c = await caches.open("portadas-v1");
  const claves = await c.keys();
  const sobran = claves.length - max;
  if (sobran > 0) await Promise.all(claves.slice(0, sobran).map((k) => c.delete(k)));
  return Math.min(claves.length, max);
}

// Agrupa peticiones de miniaturas en lotes de 20 ($batch de Graph) y guarda los blobs en CacheStorage.
const lotes = {
  cola: [], temporizador: null, cache: new Map(),
  pedir(ruta, tam = "medium") {
    const clave = tam + "|" + ruta;
    if (!this.cache.has(clave)) {
      this.cache.set(clave, (async () => {
        const c = await caches.open("portadas-v1");
        const req = new Request("https://portadas.local/" + encodeURIComponent(clave));
        const guardada = await c.match(req);
        if (guardada) return URL.createObjectURL(await guardada.blob());
        const urlRemota = await new Promise((ok, mal) => {
          this.cola.push({ ruta, tam, ok, mal });
          this.temporizador ??= setTimeout(() => this.enviar(), 40);
        });
        try {
          const r = await fetch(urlRemota);
          if (r.ok) {
            const blob = await r.blob();
            await c.put(req, new Response(blob, { headers: { "Content-Type": blob.type || "image/jpeg" } }));
            if (++portadasNuevas % 100 === 0) recortarPortadas().catch(() => {});
            return URL.createObjectURL(blob);
          }
        } catch {}
        return urlRemota;
      })());
      this.cache.get(clave).catch(() => this.cache.delete(clave));
    }
    return this.cache.get(clave);
  },
  async enviar() {
    this.temporizador = null;
    while (this.cola.length) {
      const grupo = this.cola.splice(0, 20);
      try {
        const j = await graph("/$batch", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requests: grupo.map((g, i) => ({
            id: String(i), method: "GET", url: `${rutaGraph(g.ruta)}/thumbnails/0/${g.tam}`,
          })) }),
        });
        for (const resp of j.responses) {
          const g = grupo[+resp.id];
          resp.status === 200 ? g.ok(resp.body.url) : g.mal(new Error(String(resp.status)));
        }
      } catch (e) { grupo.forEach((g) => g.mal(e)); }
    }
  },
};

// ---------------------------------------------------------------- índice
let LIBROS = []; // objetos libro
let POR_ID = new Map();
let TROZO = 500;
let GENERADO = "";
const ordenes = {}; // caché de ordenaciones

const normalizar = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

async function cargarIndice({ forzar = false } = {}) {
  const ruta = unir(ajustes().rutaIndice, "indice.json.gz");
  textoCarga("Comprobando el índice…");
  const cache = await caches.open("indice");
  const meta = await origen.metadatos(ruta);
  let guardado = await cache.match("indice");
  if (forzar || !guardado || guardado.headers.get("x-etag") !== meta.eTag) {
    textoCarga(`Descargando el índice${meta.tam ? ` (${(meta.tam / 1e6).toLocaleString("es", { maximumFractionDigits: 1 })} MB)` : ""}…`);
    const blob = await descargarUrl(meta.url, "descargar el índice");
    await cache.put("indice", new Response(blob, { headers: { "x-etag": meta.eTag || "" } }));
    // Si cambia el índice, limpiamos la caché de bloques de descripciones para que se sincronicen
    await caches.delete("descripciones-v1");
    guardado = await cache.match("indice");
  }
  textoCarga("Preparando la biblioteca…");
  const j = await gzipAJson(await guardado.blob());
  const c = Object.fromEntries(j.campos.map((n, i) => [n, i]));
  TROZO = j.trozo;
  GENERADO = j.generado;
  LIBROS = j.libros.map((f) => {
    const l = {
      id: f[c.id], titulo: f[c.titulo], autores: f[c.autores], autorOrden: f[c.autor_orden],
      serie: f[c.serie], serieIndice: f[c.serie_indice], etiquetas: f[c.etiquetas],
      anio: f[c.anio], paginas: f[c.paginas], leido: !!f[c.leido], ruta: f[c.ruta],
      // Índices antiguos solo traen el EPUB en "fichero".
      formatos: c.formatos != null ? f[c.formatos] : (f[c.fichero] ? [["EPUB", f[c.fichero]]] : []),
    };
    l.busqueda = normalizar([l.titulo, l.autores, l.serie, l.etiquetas].join(" | "));
    return l;
  });
  POR_ID = new Map(LIBROS.map((l) => [l.id, l]));
  for (const k in ordenes) delete ordenes[k];
  for (const k in grupos) delete grupos[k];
}

function ordenar(criterio) {
  if (ordenes[criterio]) return ordenes[criterio];
  const col = new Intl.Collator("es", { sensitivity: "base", numeric: true });
  const L = [...LIBROS];
  const clave = {
    autor: (l) => normalizar(l.autorOrden) + "\u0001" + normalizar(l.serie) + "\u0001" + String(l.serieIndice ?? 0).padStart(8, "0") + normalizar(l.titulo),
    titulo: (l) => normalizar(l.titulo),
    serie: (l) => (l.serie ? "0" + normalizar(l.serie) + "\u0001" + String(l.serieIndice ?? 0).padStart(8, "0") : "1" + normalizar(l.titulo)),
  }[criterio];
  if (criterio === "recientes") L.sort((a, b) => b.id - a.id);
  else {
    const k = new Map(L.map((l) => [l, clave(l)]));
    L.sort((a, b) => (k.get(a) < k.get(b) ? -1 : k.get(a) > k.get(b) ? 1 : col.compare(a.titulo, b.titulo)));
  }
  return (ordenes[criterio] = L);
}

// ---------------------------------------------------------------- listas personales
// Se guardan solo en este dispositivo: id -> { f: favorito, q: quiero leer, l: leído (true/false) }.
// "l" solo existe si contradice a Calibre; si no, manda lo que diga Calibre.
const marcas = JSON.parse(localStorage.getItem("marcas") || "{}");
const marca = (l, k) => marcas[l.id]?.[k];
const estaLeido = (l) => marca(l, "l") ?? l.leido;
function cambiarMarca(l, k, valor) {
  const m = { ...marcas[l.id] };
  if (valor === undefined) delete m[k]; else m[k] = valor;
  if (Object.keys(m).length) marcas[l.id] = m; else delete marcas[l.id];
  localStorage.setItem("marcas", JSON.stringify(marcas));
  ultimoTexto = null; // la lista filtrada puede cambiar al volver
}

const etiquetasDe = (l) => (l.etiquetas || "").split(/\s*,\s*/).filter(Boolean);
const autoresDe = (l) => (l.autores ? l.autores.split(" & ") : []);
function valoresDe(l, tipo) {
  if (tipo === "autor") return autoresDe(l);
  if (tipo === "serie") return l.serie ? [l.serie] : [];
  return etiquetasDe(l);
}

const FILTROS_MOSTRAR = {
  noleidos: (l) => !estaLeido(l),
  leidos: estaLeido,
  quiero: (l) => marca(l, "q"),
  favoritos: (l) => marca(l, "f"),
};

function buscar(texto, criterio, mostrarSolo, exacto) {
  const tokens = normalizar(texto).split(/\s+/).filter(Boolean);
  const pasa = FILTROS_MOSTRAR[mostrarSolo] || (() => true);
  return ordenar(criterio).filter((l) => pasa(l) &&
    (!exacto || valoresDe(l, exacto.tipo).includes(exacto.valor)) &&
    tokens.every((t) => l.busqueda.includes(t)));
}

// ---------------------------------------------------------------- descripciones
const trozos = new Map();
function descripcion(id) {
  const n = Math.floor(id / TROZO);
  if (!trozos.has(n)) {
    const nombreFich = String(n).padStart(4, "0") + ".json.gz";
    const ruta = unir(ajustes().rutaIndice, "descripciones", nombreFich);
    const p = (async () => {
      const cache = await caches.open("descripciones-v1");
      const req = new Request("https://descripciones.local/" + nombreFich);
      const guardado = await cache.match(req);
      if (guardado) return guardado.json();
      const blob = await descargar(ruta);
      const datos = await gzipAJson(blob);
      await cache.put(req, new Response(JSON.stringify(datos), { headers: { "Content-Type": "application/json" } }));
      return datos;
    })().catch((e) => {
      trozos.delete(n);
      if (e.status === 404) return {};
      throw e;
    });
    trozos.set(n, p);
  }
  return trozos.get(n).then((d) => d[String(id)] || "");
}

// HTML de Calibre -> HTML seguro (solo etiquetas de formato, sin atributos)
const PERMITIDAS = new Set(["P", "BR", "B", "STRONG", "I", "EM", "U", "UL", "OL", "LI", "DIV", "SPAN", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "SUB", "SUP"]);
function limpiarHtml(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const limpiar = (nodo) => {
    for (const hijo of [...nodo.childNodes]) {
      if (hijo.nodeType === Node.ELEMENT_NODE) {
        if (["SCRIPT", "STYLE", "IFRAME", "OBJECT", "TEMPLATE"].includes(hijo.tagName)) { hijo.remove(); continue; }
        limpiar(hijo);
        if (PERMITIDAS.has(hijo.tagName)) [...hijo.attributes].forEach((a) => hijo.removeAttribute(a.name));
        else hijo.replaceWith(...hijo.childNodes);
      } else if (hijo.nodeType !== Node.TEXT_NODE) hijo.remove();
    }
  };
  limpiar(doc.body);
  return doc.body.innerHTML;
}

// ---------------------------------------------------------------- interfaz
const vistas = ["login", "carga", "lista", "libro", "ajustes", "explorar"];
function mostrar(v, titulo = "Mi Biblioteca") {
  vistas.forEach((n) => ($("#v-" + n).hidden = n !== v));
  $("#titulo-barra").textContent = titulo;
  $("#btn-volver").hidden = !["libro", "ajustes", "explorar"].includes(v);
  $("#btn-ajustes").hidden = v === "ajustes";
  $("#btn-explorar").hidden = !["lista", "libro"].includes(v);
}
const textoCarga = (t) => ($("#carga-texto").textContent = t);

function el(etiqueta, props = {}, ...hijos) {
  const e = Object.assign(document.createElement(etiqueta), props);
  e.append(...hijos.filter((h) => h != null));
  return e;
}

const rutaPortada = (l) => unir(ajustes().rutaBiblioteca, l.ruta, "cover.jpg");
const textoSerie = (l) => (l.serie ? `${l.serie}${l.serieIndice != null ? " #" + +l.serieIndice : ""}` : "");

// Carga perezosa de portadas
const observadorPortadas = new IntersectionObserver((entradas) => {
  for (const e of entradas) {
    if (!e.isIntersecting) continue;
    observadorPortadas.unobserve(e.target);
    const img = e.target;
    origen.miniatura(img.dataset.ruta, "medium")
      .then((url) => { img.src = url; })
      .catch(() => img.classList.add("sin-portada"));
  }
}, { rootMargin: "300px" });

let resultados = [];
let mostrados = 0;
const PAGINA = 40;

function pintarMas() {
  const ul = $("#resultados");
  const frag = document.createDocumentFragment();
  for (const l of resultados.slice(mostrados, mostrados + PAGINA)) {
    const img = el("img", { className: "portada", alt: "", loading: "lazy" });
    img.dataset.ruta = rutaPortada(l);
    observadorPortadas.observe(img);
    frag.append(el("li", {},
      el("a", { href: `#libro/${l.id}` }, img,
        el("div", { className: "info" },
          el("strong", { textContent: l.titulo }),
          el("span", { className: "autores", textContent: l.autores }),
          l.serie ? el("span", { className: "serie", textContent: textoSerie(l) }) : null,
          estaLeido(l) || marca(l, "f") || marca(l, "q")
            ? el("span", {},
              estaLeido(l) ? el("span", { className: "leido", textContent: "✓ Leído " }) : null,
              marca(l, "f") ? el("span", { className: "marca", textContent: "★ " }) : null,
              marca(l, "q") ? el("span", { className: "marca", textContent: "🔖" }) : null)
            : null))));
  }
  ul.append(frag);
  mostrados += PAGINA;
}

const NOMBRE_TIPO = { autor: "Autor", serie: "Serie", etiqueta: "Etiqueta" };
let exacto = null; // { tipo: "autor" | "serie" | "etiqueta", valor }

function pintarFiltroExacto() {
  $("#filtro-exacto").hidden = !exacto;
  if (exacto) $("#filtro-exacto span").textContent = `${NOMBRE_TIPO[exacto.tipo]}: ${exacto.valor}`;
}

function avisoIndice() {
  const umbral = Number(ajustes().diasAviso) || 0;
  const dias = GENERADO ? Math.floor((Date.now() - Date.parse(GENERADO)) / 864e5) : 0;
  const aviso = $("#aviso-indice");
  aviso.hidden = !(umbral > 0 && dias >= umbral);
  aviso.textContent = `El índice es de hace ${dias} días. Para ver los libros nuevos, ejecuta ` +
    "generar_indice.py en el ordenador y espera a que OneDrive lo sincronice.";
}

let ultimoTexto = null;
function actualizarLista() {
  const q = $("#q").value, criterio = $("#orden").value, mostrarSolo = $("#mostrar").value;
  pintarFiltroExacto();
  avisoIndice();
  const firma = JSON.stringify([q, criterio, mostrarSolo, exacto]);
  if (firma === ultimoTexto) return;
  ultimoTexto = firma;
  sessionStorage.setItem("busqueda", JSON.stringify({ q, criterio, mostrarSolo, exacto }));
  resultados = buscar(q, criterio, mostrarSolo, exacto);
  $("#contador").textContent = `${resultados.length.toLocaleString("es")} libros`;
  $("#resultados").replaceChildren();
  mostrados = 0;
  scrollLista = 0;
  pintarMas();
}

new IntersectionObserver((e) => {
  if (e[0].isIntersecting && mostrados < resultados.length) pintarMas();
}, { rootMargin: "600px" }).observe($("#centinela"));

let espera;
$("#q").addEventListener("input", () => { clearTimeout(espera); espera = setTimeout(actualizarLista, 200); });
$("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.target.blur(); actualizarLista(); } });
$("#orden").addEventListener("change", actualizarLista);
$("#mostrar").addEventListener("change", actualizarLista);
$("#filtro-exacto button").addEventListener("click", () => { exacto = null; actualizarLista(); });
$("#btn-azar").addEventListener("click", () => {
  if (resultados.length) location.hash = `libro/${resultados[Math.floor(Math.random() * resultados.length)].id}`;
});

// Muestra solo los libros de ese autor, serie o etiqueta (coincidencia exacta).
function filtrarPor(tipo, valor) {
  exacto = { tipo, valor };
  $("#q").value = "";
  if (tipo === "serie") $("#orden").value = "serie";
  if (location.hash.slice(1)) location.hash = ""; else enrutar();
}

// ---------------------------------------------------------------- explorar
const grupos = {};
function agrupar(tipo) {
  if (grupos[tipo]) return grupos[tipo];
  const cuenta = new Map(), orden = new Map();
  for (const l of LIBROS) {
    const valores = valoresDe(l, tipo);
    for (const v of valores) cuenta.set(v, (cuenta.get(v) || 0) + 1);
    // Para ordenar autores por apellido: el author_sort de Calibre de sus libros en solitario.
    if (tipo === "autor" && valores.length === 1 && l.autorOrden) orden.set(valores[0], l.autorOrden);
  }
  const col = new Intl.Collator("es", { sensitivity: "base", numeric: true });
  return (grupos[tipo] = [...cuenta].map(([nombre, n]) => ({
    nombre, n, busqueda: normalizar(nombre), clave: orden.get(nombre) || nombre,
  })).sort((a, b) => col.compare(a.clave, b.clave)));
}

let tipoExplorar = "autor", listaExplorar = [], mostradosExplorar = 0, firmaExplorar = null;
function verExplorar(tipo) {
  if (tipo !== tipoExplorar) $("#q-explorar").value = ""; // el filtro de una pestaña no sirve en otra
  tipoExplorar = tipo;
  mostrar("explorar", "Explorar");
  document.querySelectorAll(".pestanas a").forEach((a) => a.classList.toggle("activa", a.dataset.tipo === tipo));
  actualizarExplorar();
}
function actualizarExplorar() {
  const q = normalizar($("#q-explorar").value).trim(), criterio = $("#orden-explorar").value;
  const firma = JSON.stringify([tipoExplorar, q, criterio]);
  if (firma === firmaExplorar) return;
  firmaExplorar = firma;
  listaExplorar = agrupar(tipoExplorar).filter((g) => g.busqueda.includes(q));
  if (criterio === "cantidad") listaExplorar = [...listaExplorar].sort((a, b) => b.n - a.n);
  $("#contador-explorar").textContent = listaExplorar.length.toLocaleString("es");
  $("#lista-explorar").replaceChildren();
  mostradosExplorar = 0;
  window.scrollTo(0, 0);
  pintarMasExplorar();
}
function pintarMasExplorar() {
  const tipo = tipoExplorar;
  $("#lista-explorar").append(...listaExplorar.slice(mostradosExplorar, mostradosExplorar + 100).map((g) =>
    el("li", {}, el("a", { href: "#", onclick: (e) => { e.preventDefault(); filtrarPor(tipo, g.nombre); } },
      el("span", { textContent: g.nombre }),
      el("span", { className: "n", textContent: g.n.toLocaleString("es") })))));
  mostradosExplorar += 100;
}
new IntersectionObserver((e) => {
  if (e[0].isIntersecting && mostradosExplorar < listaExplorar.length) pintarMasExplorar();
}, { rootMargin: "600px" }).observe($("#centinela-explorar"));
let esperaExplorar;
$("#q-explorar").addEventListener("input", () => { clearTimeout(esperaExplorar); esperaExplorar = setTimeout(actualizarExplorar, 200); });
$("#orden-explorar").addEventListener("change", actualizarExplorar);
$("#btn-explorar").addEventListener("click", () => (location.hash = "explorar/" + tipoExplorar));

let libroActual = null;
let ficheroActual = null;            // último fichero descargado, para «Abrir con…»
let ficherosLibro = new Map();       // formato -> File ya descargado de este libro

let scrollLista = 0;
async function verLibro(id) {
  if (!$("#v-lista").hidden) scrollLista = window.scrollY;
  const l = POR_ID.get(id);
  if (!l) { location.hash = ""; return; }
  libroActual = l;
  ficheroActual = null;
  ficherosLibro = new Map();
  mostrar("libro", l.titulo);
  window.scrollTo(0, 0);

  const portada = $("#l-portada");
  portada.removeAttribute("src");
  portada.classList.remove("sin-portada");
  origen.miniatura(rutaPortada(l), "large")
    .then((url) => { if (libroActual === l) portada.src = url; })
    .catch(() => portada.classList.add("sin-portada"));

  $("#l-titulo").textContent = l.titulo;
  $("#l-autores").replaceChildren(...autoresDe(l).flatMap((a, i) => [
    i ? " & " : null, el("a", { href: "#", textContent: a, onclick: (e) => { e.preventDefault(); filtrarPor("autor", a); } }),
  ].filter(Boolean)));
  $("#l-serie").replaceChildren(l.serie
    ? el("a", { href: "#", textContent: textoSerie(l), onclick: (e) => { e.preventDefault(); filtrarPor("serie", l.serie); } })
    : "");
  pintarDatos(l);
  pintarMarcas(l);

  $("#l-etiquetas").replaceChildren(...etiquetasDe(l).map((et) =>
    el("a", {
      href: "#",
      className: "chip-etiqueta",
      textContent: et,
      onclick: (e) => { e.preventDefault(); filtrarPor("etiqueta", et); },
    })
  ));

  $("#l-estado").textContent = "";
  $("#formatos").replaceChildren(...(l.formatos.length
    ? l.formatos.map(([fmt, fichero], i) => el("button", {
      className: i ? "" : "primario", textContent: `⬇ ${fmt}`,
      onclick: (e) => descargarFormato(l, fmt, fichero, e.currentTarget),
    }))
    : [el("button", { disabled: true, textContent: "Sin ficheros" })]));
  $("#btn-compartir").hidden = true;

  const desc = $("#l-descripcion");
  desc.innerHTML = '<p class="datos">Cargando descripción…</p>';
  try {
    const html = await descripcion(l.id);
    if (libroActual === l) desc.innerHTML = html ? limpiarHtml(html) : '<p class="datos">Sin descripción.</p>';
  } catch (e) {
    if (libroActual === l) desc.innerHTML = '<p class="aviso">No se pudo cargar la descripción.</p>';
    if (e instanceof SinSesion) pedirLogin();
  }
}

function pintarDatos(l) {
  $("#l-datos").textContent = [l.anio, l.paginas ? `${l.paginas} págs.` : null, estaLeido(l) ? "✓ Leído" : null]
    .filter(Boolean).join(" · ");
}

function pintarMarcas(l) {
  const pon = (id, activo, si, no) => {
    const b = $(id);
    b.setAttribute("aria-pressed", String(!!activo));
    b.textContent = activo ? si : no;
  };
  pon("#m-favorito", marca(l, "f"), "★ Favorito", "☆ Favorito");
  pon("#m-quiero", marca(l, "q"), "🔖 Quiero leer ✓", "🔖 Quiero leer");
  pon("#m-leido", estaLeido(l), "✓ Leído", "Marcar leído");
}

$("#m-favorito").addEventListener("click", () => {
  cambiarMarca(libroActual, "f", marca(libroActual, "f") ? undefined : true);
  pintarMarcas(libroActual);
});
$("#m-quiero").addEventListener("click", () => {
  cambiarMarca(libroActual, "q", marca(libroActual, "q") ? undefined : true);
  pintarMarcas(libroActual);
});
$("#m-leido").addEventListener("click", () => {
  const l = libroActual, nuevo = !estaLeido(l);
  cambiarMarca(l, "l", nuevo === l.leido ? undefined : nuevo);
  pintarMarcas(l);
  pintarDatos(l);
});

// "Título - Autor.epub", sin los caracteres que Android o Windows no admiten en un nombre.
function nombreFichero(l, fmt, fichero) {
  const base = [l.titulo, l.autores].filter(Boolean).join(" - ")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, 150).replace(/[. ]+$/, "");
  return base ? `${base}.${fmt.toLowerCase()}` : fichero;
}

const TIPOS_MIME = {
  EPUB: "application/epub+zip", PDF: "application/pdf", MOBI: "application/x-mobipocket-ebook",
  AZW3: "application/vnd.amazon.ebook", AZW: "application/vnd.amazon.ebook", FB2: "application/x-fictionbook+xml",
  CBZ: "application/vnd.comicbook+zip", CBR: "application/vnd.comicbook-rar", TXT: "text/plain",
  RTF: "application/rtf", DOCX: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

function guardar(fichero) {
  const a = el("a", { href: URL.createObjectURL(fichero), download: fichero.name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  $("#l-estado").textContent = `Guardado en Descargas como «${fichero.name}».`;
}

// En dos pasos: el navegador solo respeta el nombre del fichero si se guarda justo
// después de pulsar. Si la descarga desde OneDrive tarda (en el móvil, casi siempre),
// Chrome lo guarda con un nombre interno ilegible; entonces se pide un segundo toque.
async function descargarFormato(l, fmt, fichero, boton) {
  if (ficherosLibro.has(fmt)) return guardar(ficherosLibro.get(fmt));
  boton.disabled = true;
  $("#l-estado").textContent = `Descargando ${fmt}…`;
  try {
    const blob = await descargar(unir(ajustes().rutaBiblioteca, l.ruta, fichero));
    const f = new File([blob], nombreFichero(l, fmt, fichero), { type: TIPOS_MIME[fmt] || "application/octet-stream" });
    if (libroActual !== l) return;
    ficherosLibro.set(fmt, f);
    ficheroActual = f;
    $("#btn-compartir").hidden = !(navigator.canShare && navigator.canShare({ files: [f] }));
    if (navigator.userActivation?.isActive) return guardar(f);
    boton.textContent = `💾 Guardar ${fmt}`;
    $("#l-estado").textContent = `Descargado (${(blob.size / 1e6).toLocaleString("es", { maximumFractionDigits: 1 })} MB). ` +
      `Pulsa «Guardar ${fmt}» para guardarlo en Descargas.`;
  } catch (e) {
    $("#l-estado").textContent = "No se pudo descargar: " + e.message;
    if (e instanceof SinSesion) pedirLogin();
  } finally { boton.disabled = false; }
}

$("#btn-compartir").addEventListener("click", async () => {
  if (!ficheroActual) return;
  try { await navigator.share({ files: [ficheroActual], title: libroActual.titulo }); }
  catch (e) { if (e.name !== "AbortError") $("#l-estado").textContent = "No se pudo compartir: " + e.message; }
});

// Ajustes
const CAMPOS_AJUSTES = ["clientId", "rutaBiblioteca", "rutaIndice", "diasAviso"];
function verAjustes() {
  mostrar("ajustes", "Ajustes");
  const a = ajustes(), f = $("#form-ajustes");
  for (const k of CAMPOS_AJUSTES) f.elements[k].value = a[k] ?? "";
  $("#info-indice").textContent = GENERADO
    ? `Índice: ${LIBROS.length.toLocaleString("es")} libros, generado el ${new Date(GENERADO).toLocaleString("es")}.`
    : "Índice no cargado.";
  const n = (k) => Object.values(marcas).filter((m) => m[k] !== undefined).length;
  $("#info-listas").textContent = `Tus listas, guardadas solo en este dispositivo: ${n("f")} favoritos, ` +
    `${n("q")} en «Quiero leer» y ${n("l")} cambios de leído respecto a Calibre.`;
  $("#btn-logout").hidden = LOCAL || !localStorage.getItem("auth");
  infoAlmacen();
}
async function infoAlmacen() {
  const p = $("#info-almacen");
  try {
    const n = await recortarPortadas();
    const { usage } = (await navigator.storage?.estimate?.()) || {};
    const persistente = await navigator.storage?.persisted?.();
    p.textContent = `Portadas guardadas: ${n.toLocaleString("es")} de ${MAX_PORTADAS.toLocaleString("es")} como máximo.` +
      (usage ? ` La app ocupa ${(usage / 1e6).toLocaleString("es", { maximumFractionDigits: 0 })} MB en este dispositivo` +
        (persistente ? " y el navegador no la borrará por falta de espacio." : ".") : "");
  } catch { p.textContent = ""; }
}
$("#form-ajustes").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target;
  localStorage.setItem("ajustes", JSON.stringify(Object.fromEntries(
    CAMPOS_AJUSTES.map((k) => [k, f.elements[k].value.trim()]))));
  location.hash = "";
  location.reload();
});
$("#btn-recargar").addEventListener("click", async () => {
  await Promise.all([
    caches.delete("indice"),
    caches.delete("descripciones-v1"),
    caches.delete("portadas-v1"),
  ]);
  location.hash = "";
  location.reload();
});
$("#btn-borrar-portadas").addEventListener("click", async () => {
  await caches.delete("portadas-v1");
  lotes.cache.clear();
  infoAlmacen();
});
$("#btn-logout").addEventListener("click", () => {
  localStorage.removeItem("auth");
  location.hash = "";
  location.reload();
});

$("#btn-volver").addEventListener("click", () => {
  if (history.length > 1) history.back(); else location.hash = "";
});
$("#btn-ajustes").addEventListener("click", () => (location.hash = "ajustes"));
$("#btn-login").addEventListener("click", iniciarSesion);

function pedirLogin(aviso = "") {
  mostrar("login");
  $("#btn-ajustes").hidden = false;
  $("#login-aviso").textContent = aviso ||
    (ajustes().clientId ? "" : "Primero escribe el ID de la aplicación en Ajustes (⚙).");
}

// Enrutado por #hash (el botón Atrás de Android funciona solo)
function enrutar() {
  const h = location.hash.slice(1);
  if (h === "ajustes") return verAjustes();
  if (!LIBROS.length) return cargando ? mostrar("carga") : pedirLogin();
  const ex = h.match(/^explorar\/(autor|serie|etiqueta)$/);
  if (ex) return verExplorar(ex[1]);
  const m = h.match(/^libro\/(\d+)$/);
  if (m) return verLibro(+m[1]);
  mostrar("lista");
  actualizarLista();
  window.scrollTo(0, scrollLista);
}
window.addEventListener("hashchange", enrutar);

// ---------------------------------------------------------------- arranque
let cargando = true;
async function arrancar() {
  try { await arrancarInterno(); } finally { cargando = false; }
}
async function arrancarInterno() {
  if ("serviceWorker" in navigator && !LOCAL) navigator.serviceWorker.register("sw.js").catch(() => {});
  const previa = JSON.parse(sessionStorage.getItem("busqueda") || "null");
  if (previa) {
    $("#q").value = previa.q; $("#orden").value = previa.criterio;
    $("#mostrar").value = previa.mostrarSolo ?? (previa.noLeidos ? "noleidos" : "");
    exacto = previa.exacto || null;
  }
  mostrar("carga");
  try {
    if (!LOCAL) {
      await procesarRetornoLogin();
      if (!(await token())) {
        if (location.hash === "#ajustes") return verAjustes();
        return pedirLogin();
      }
    }
    await cargarIndice();
    enrutar();
    // Que el navegador no borre el índice ni las portadas por su cuenta cuando falte espacio.
    navigator.storage?.persist?.().catch(() => {});
    recortarPortadas().catch(() => {});
  } catch (e) {
    console.error(e);
    if (e instanceof SinSesion) return pedirLogin();
    if (e.status === 404) return pedirLogin(`No encuentro "${unir(ajustes().rutaIndice, "indice.json.gz")}" en tu OneDrive. ¿Has ejecutado generar_indice.py y se ha sincronizado?`);
    pedirLogin("Error: " + e.message);
  }
}
arrancar();
