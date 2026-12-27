// Prueba de la app en un navegador real (Chromium con Playwright), en modo ?local:
// sin OneDrive, leyendo una biblioteca de prueba servida desde este mismo ordenador.
//
// Ejecutar desde la raíz del proyecto:  npm install  y después  npm test
import { chromium } from "playwright";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, extname, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = mkdtempSync(join(tmpdir(), "mi-biblioteca-"));
const PY = process.env.PYTHON || (process.platform === "win32" ? "py" : "python3");

// 1) Biblioteca de prueba e índice generado con el script real
const bib = join(TMP, "prueba_local", "Biblioteca"), salida = join(TMP, "prueba_local", "CalibreMovil");
execFileSync(PY, [join(RAIZ, "tests", "biblioteca_prueba.py"), bib], { stdio: "inherit" });
execFileSync(PY, [join(RAIZ, "generar_indice.py"), bib, salida], { stdio: "inherit" });

// 2) Servidor estático: /app/ es el proyecto y /prueba_local/ la biblioteca
const TIPOS = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".gz": "application/gzip" };
const servidor = createServer((req, res) => {
  const ruta = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const [, raiz, resto = ""] = ruta.match(/^\/(app|prueba_local)\/?(.*)$/) || [];
  const base = raiz === "app" ? RAIZ : join(TMP, "prueba_local");
  const fichero = raiz && normalize(join(base, resto || "index.html"));
  try {
    if (!fichero || !fichero.startsWith(base)) throw 0;
    const st = statSync(fichero);
    res.writeHead(200, { "Content-Type": TIPOS[extname(fichero)] || "application/octet-stream",
      "Last-Modified": st.mtime.toUTCString(), "Content-Length": st.size });
    res.end(req.method === "HEAD" ? undefined : readFileSync(fichero));
  } catch { res.writeHead(404).end(); }
});
await new Promise((ok) => servidor.listen(0, "127.0.0.1", ok));
const URL_APP = `http://localhost:${servidor.address().port}/app/?local`;

// 3) Pruebas
const navegador = await chromium.launch({ env: { ...process.env, LC_ALL: "C.UTF-8" } });
const ctx = await navegador.newContext({ acceptDownloads: true });
const p = await ctx.newPage();
const errores = [];
p.on("pageerror", (e) => errores.push(e.message));

const fallos = [];
async function prueba(nombre, fn) {
  try { await fn(); console.log("  ✓", nombre); }
  catch (e) { fallos.push(nombre); console.log("  ✗", nombre, "\n     ", e.message.split("\n").join("\n      ")); }
}
const titulos = async () => p.locator("#resultados strong").allInnerTexts();
const ir = async (hash) => { await p.evaluate((h) => (location.hash = h), hash); await p.waitForTimeout(250); };
const vista = (v) => p.waitForSelector(`#v-${v}:not([hidden])`);

await p.goto(URL_APP);
await vista("lista");

await prueba("carga la lista con todos los libros", async () => {
  assert.equal(await p.locator("#contador").innerText(), "7 libros");
  assert.equal(await p.locator("#aviso-indice").isHidden(), true);
});

await prueba("la búsqueda ignora tildes y mayúsculas", async () => {
  await p.fill("#q", "FUNDACION"); await p.waitForTimeout(400);
  assert.deepEqual(await titulos(), ["Fundación", "Fundación e Imperio"]);
  await p.fill("#q", ""); await p.waitForTimeout(400);
});

await prueba("la ficha muestra datos, etiquetas y descripción", async () => {
  await ir("libro/1");
  assert.equal(await p.locator("#l-titulo").innerText(), "Un mago de Terramar");
  assert.match(await p.locator("#l-datos").innerText(), /200 págs\..*Leído/);
  assert.deepEqual(await p.locator("#l-etiquetas a").allInnerTexts(), ["Clásicos", "Fantasía"]);
  await p.waitForFunction(() => document.querySelector("#l-descripcion b"));
  assert.equal(await p.locator("#l-descripcion").innerText(), "Sinopsis de Un mago de Terramar");
});

await prueba("un botón de descarga por formato", async () => {
  assert.deepEqual(await p.locator("#formatos button").allInnerTexts(), ["⬇ EPUB", "⬇ PDF"]);
  await ir("libro/3");
  assert.deepEqual(await p.locator("#formatos button").allInnerTexts(), ["⬇ AZW3", "⬇ MOBI"]);
  await ir("libro/6");
  assert.equal(await p.locator("#formatos button").isDisabled(), true);
});

await prueba("descarga con nombre «Título - Autor.ext»", async () => {
  await ir("libro/3");
  const [d] = await Promise.all([p.waitForEvent("download"), p.locator("#formatos button", { hasText: "MOBI" }).click()]);
  assert.equal(d.suggestedFilename(), "Fundación - Isaac Asimov.mobi");
  assert.equal(readFileSync(await d.path(), "utf8"), "MOBI de Fundación");
  await ir("libro/1203");
  const [d2] = await Promise.all([p.waitForEvent("download"), p.locator("#formatos button").first().click()]);
  assert.equal(d2.suggestedFilename(), "Libro del «otro» trozo - Martin, Jr.epub");
});

await prueba("descarga lenta: se guarda en un segundo toque", async () => {
  await p.route("**/*.pdf", async (r) => { await new Promise((x) => setTimeout(x, 6000)); r.continue(); });
  await ir("libro/4");
  let antes = false; p.once("download", () => (antes = true));
  const boton = p.locator("#formatos button");
  await boton.click();
  await p.waitForFunction(() => document.querySelector("#formatos button").textContent.includes("Guardar"), null, { timeout: 15000 });
  assert.equal(antes, false);
  const [d] = await Promise.all([p.waitForEvent("download"), boton.click()]);
  assert.equal(d.suggestedFilename(), "Fundación e Imperio - Isaac Asimov.pdf");
  await p.unroute("**/*.pdf");
});

await prueba("listas personales: marcar y filtrar", async () => {
  await ir("libro/3");
  await p.click("#m-favorito"); await p.click("#m-quiero");
  await ir("libro/1");
  await p.click("#m-leido"); // estaba leído en Calibre: pasa a no leído en este dispositivo
  assert.equal(await p.locator("#l-datos").innerText(), "1961 · 200 págs.");
  await ir("");
  const filtrar = async (v) => { await p.selectOption("#mostrar", v); await p.waitForTimeout(100); return titulos(); };
  assert.deepEqual(await filtrar("favoritos"), ["Fundación"]);
  assert.deepEqual(await filtrar("quiero"), ["Fundación"]);
  assert.deepEqual(await filtrar("leidos"), []);
  assert.equal((await filtrar("noleidos")).length, 7);
  await filtrar("");
});

await prueba("las listas se conservan al recargar", async () => {
  await p.reload(); await vista("lista");
  await p.selectOption("#mostrar", "favoritos"); await p.waitForTimeout(100);
  assert.deepEqual(await titulos(), ["Fundación"]);
  await p.selectOption("#mostrar", "");
});

await prueba("explorar autores, ordenados por apellido", async () => {
  await p.click("#btn-explorar"); await vista("explorar");
  const filas = (await p.locator("#lista-explorar li").allInnerTexts()).map((t) => t.replace(/\s+/g, " "));
  assert.deepEqual(filas, ["Isaac Asimov 2", "Ursula K. Le Guin 2", "Martin, Jr 1", "Ana María Matute 2"]);
});

await prueba("explorar etiquetas por nº de libros y filtrar", async () => {
  await p.click(".pestanas a[data-tipo=etiqueta]"); await p.waitForTimeout(200);
  await p.selectOption("#orden-explorar", "cantidad"); await p.waitForTimeout(100);
  assert.equal((await p.locator("#lista-explorar li").first().innerText()).split("\n")[0], "Clásicos");
  await p.fill("#q-explorar", "fanta"); await p.waitForTimeout(400);
  assert.equal(await p.locator("#lista-explorar li").count(), 1);
  await p.locator("#lista-explorar a").click(); await vista("lista");
  assert.equal(await p.locator("#filtro-exacto span").innerText(), "Etiqueta: Fantasía");
  assert.deepEqual(await titulos(), ["Un mago de Terramar", "La costa más lejana"]);
  await p.click("#filtro-exacto button"); await p.waitForTimeout(100);
  assert.equal(await p.locator("#contador").innerText(), "7 libros");
});

await prueba("autor y serie desde la ficha filtran exacto", async () => {
  await ir("libro/3");
  await p.locator("#l-autores a").click(); await vista("lista");
  assert.deepEqual(await titulos(), ["Fundación", "Fundación e Imperio"]);
  await ir("libro/2");
  await p.locator("#l-serie a").click(); await vista("lista");
  assert.deepEqual(await titulos(), ["Un mago de Terramar", "La costa más lejana"]);
  assert.equal(await p.inputValue("#orden"), "serie");
  await p.click("#filtro-exacto button");
});

await prueba("libro al azar", async () => {
  await p.click("#btn-azar"); await vista("libro");
  assert.ok((await p.locator("#l-titulo").innerText()).length > 0);
});

await prueba("aviso de índice antiguo", async () => {
  const p2 = await ctx.newPage();
  await p2.addInitScript(() => { const ahora = Date.now; Date.now = () => ahora() + 20 * 864e5; });
  await p2.goto(URL_APP); await p2.waitForSelector("#v-lista:not([hidden])");
  assert.match(await p2.locator("#aviso-indice").innerText(), /hace 20 días/);
  await p2.close();
});

await prueba("límite de portadas guardadas", async () => {
  await p.evaluate(async () => {
    const c = await caches.open("portadas-v1");
    for (let i = 0; i < 2010; i++) await c.put(new Request("https://portadas.local/p" + i), new Response("x"));
  });
  await ir("ajustes"); await p.waitForTimeout(1000);
  assert.match(await p.locator("#info-almacen").innerText(), /^Portadas guardadas: 2\.?000 de 2\.?000 /);
  const primera = await p.evaluate(async () => (await (await caches.open("portadas-v1")).keys())[0].url);
  assert.ok(primera.endsWith("/p10"), primera);
  await p.click("#btn-borrar-portadas"); await p.waitForTimeout(500);
  assert.match(await p.locator("#info-almacen").innerText(), /^Portadas guardadas: 0 /);
});

await prueba("sin errores de JavaScript", async () => assert.deepEqual(errores, []));

await navegador.close();
servidor.close();
rmSync(TMP, { recursive: true, force: true });
console.log(fallos.length ? `\n${fallos.length} prueba(s) fallida(s).` : "\nTodas las pruebas pasan.");
process.exit(fallos.length ? 1 : 0);
