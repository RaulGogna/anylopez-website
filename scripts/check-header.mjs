/**
 * Cabecera en Chromium real sobre `_site`, en todos los idiomas de langs.json.
 *
 * - Encaje: a cada ancho hay menú en línea o hamburguesa (nunca los dos ni ninguno), nada se
 *   solapa, se parte en dos líneas ni se sale; el menú en línea deja ≥ 24 px a logo y botones
 *   (una barra de scroll clásica se come 15).
 * - Contraste ≥ 4,5:1 de cada texto del menú y del selector de idioma, sobre lo que se pinta y no
 *   sobre el color declarado (una `opacity` no se le escapa): captura con texto contra captura con
 *   el texto transparente, a 2x; el color de la letra es el píxel que más se aparta de su fondo y
 *   se compara con el peor fondo bajo la letra. Sin scroll, con scroll, con hover y con el menú
 *   desplegado.
 * - Hamburguesa: abre, el foco entra en el primer enlace, Escape cierra y devuelve el foco,
 *   `aria-expanded` acompaña, el selector de idioma queda por encima del panel, y recorriendo con
 *   Tab y Shift+Tab el foco nunca queda bajo el panel (al salir de la cabecera, el menú se cierra).
 *
 * No detecta: Safari/iOS, una barra de scroll clásica real (headless la oculta) ni si el tamaño
 * «se ve bien»: eso es mirar una captura.
 *
 * Uso: npm run verify:header   (construye y comprueba)
 */
import { chromium } from "playwright";
import sharp from "sharp";
import { createRequire } from "node:module";
import { serveStatic } from "./lib/serve-static.mjs";

const require = createRequire(import.meta.url);
const LANGS = require("../src/_data/langs.json");

const SITE = process.argv[2] || "_site";
const ANCHOS = [320, 390, 768, 769, 1024, 1279, 1280, 1366, 1440, 1920];
const ANCHOS_CONTRASTE = [390, 1024, 1280, 1440];
const PAGINAS = ["/", "/about/", "/services/", "/radiofrecuencia/", "/contact/"];
const AIRE_MIN = 24;
const CONTRASTE_MIN = 4.5;
const TEXTO = ".site-header .nav-links a, .site-header .lang-btn";
const ESCALA_CONTRASTE = 2; // a 1x un trazo de 1 px puede no cubrir entero ningún píxel
const medidas = [];

const fallos = [];
const fallar = (id, msg) => fallos.push(`[${id}] ${msg}`);

const lum = (rgb) => {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

const server = await serveStatic(SITE);
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

async function abrir(ancho, ruta, escala = 1) {
  const context = await browser.newContext({ viewport: { width: ancho, height: 800 }, deviceScaleFactor: escala });
  await context.route("**/*", (route) => (new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort()));
  const page = await context.newPage();
  await page.goto(BASE + ruta, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => !document.body.classList.contains("preload"));
  return page;
}

const medir = (page) => page.evaluate(() => {
  const caja = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, arriba: b.top, abajo: b.bottom, w: b.width, h: b.height }; };
  const visible = (el) => getComputedStyle(el).display !== "none";
  const nav = document.querySelector(".nav-links");
  const enlaces = [...nav.querySelectorAll("a")];
  const toggle = document.querySelector(".menu-toggle");
  return {
    lineHeight: parseFloat(getComputedStyle(enlaces[0]).lineHeight),
    navVisible: visible(nav),
    enlaces: enlaces.map((a) => ({ texto: a.textContent.trim(), ...caja(a) })),
    piezas: [
      { nombre: "logo", ...caja(document.querySelector(".logo-link")) },
      ...[...document.querySelector(".header-ctas").children].filter(visible).map((c) => ({ nombre: c.className.split(" ").pop(), ...caja(c) })),
      ...(visible(toggle) ? [{ nombre: "hamburguesa", ...caja(toggle) }] : []),
    ],
    hamburguesa: visible(toggle),
    expandido: toggle.getAttribute("aria-expanded"),
    docW: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, vh: window.innerHeight,
  };
});

const enfocado = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return el.id === "menuToggle" ? "hamburguesa" : el.closest(".nav-links") ? [...document.querySelectorAll(".nav-links a")].indexOf(el) : "fuera";
});
// Con el menú abierto, lo enfocado tiene que estar en la cabecera y a la vista.
const focoBajoPanel = (page) => page.evaluate(() => {
  if (!document.getElementById("navMenu").classList.contains("open")) return null;
  const el = document.activeElement;
  if (el === document.body) return null; // el foco está en la interfaz del navegador, no en la página
  const nombre = (el.textContent.trim() || el.getAttribute("aria-label") || el.tagName).replace(/\s+/g, " ").slice(0, 40);
  if (!el.closest(".site-header")) return nombre;
  const b = el.getBoundingClientRect();
  const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  return e && (e === el || el.contains(e)) ? null : nombre;
});
const tapados = (page, sel) => page.evaluate((sel) => [...document.querySelectorAll(sel)].filter((a) => {
  const b = a.getBoundingClientRect();
  const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  return !e || (e !== a && !a.contains(e));
}).map((a) => a.textContent.trim()), sel);

async function comprobarEncaje(lang, ancho) {
  const id = `${lang.code}@${ancho}`;
  const page = await abrir(ancho, `${lang.prefix}/`);
  const m = await medir(page);
  if (m.docW > m.cw) fallar(id, `desborde horizontal ${m.docW} > ${m.cw}`);
  const piezas = [...m.piezas].sort((a, b) => a.l - b.l);
  for (const p of piezas) if (p.l < 0 || p.r > m.cw) fallar(id, `${p.nombre} fuera de pantalla`);
  for (let i = 1; i < piezas.length; i++) {
    const hueco = piezas[i].l - piezas[i - 1].r;
    if (hueco < 8) fallar(id, `${piezas[i - 1].nombre} y ${piezas[i].nombre} a ${hueco.toFixed(1)} px`);
  }
  const reserva = m.piezas.find((p) => p.nombre === "btn-terra");
  if (reserva && reserva.h > 60) fallar(id, `botón de reserva en varias líneas (alto ${reserva.h.toFixed(0)})`);

  if (m.hamburguesa === m.navVisible) fallar(id, m.hamburguesa ? "menú y hamburguesa visibles a la vez" : "ni menú ni hamburguesa");
  if (!m.hamburguesa) {
    for (const a of m.enlaces) {
      if (a.h > m.lineHeight * 1.3) fallar(id, `«${a.texto}» parte en varias líneas`);
      if (a.l < 0 || a.r > m.cw) fallar(id, `«${a.texto}» fuera de pantalla`);
    }
    const orden = [...m.enlaces].sort((a, b) => a.l - b.l);
    for (let i = 1; i < orden.length; i++) if (orden[i].l - orden[i - 1].r < 14) fallar(id, `«${orden[i - 1].texto}» y «${orden[i].texto}» pegados`);
    const menu = { l: orden[0].l, r: orden.at(-1).r };
    for (const p of m.piezas) {
      const aire = Math.max(p.l, menu.l) - Math.min(p.r, menu.r);
      if (aire < AIRE_MIN) fallar(id, `menú a ${aire.toFixed(1)} px de ${p.nombre} (mínimo ${AIRE_MIN})`);
    }
  } else {
    await comprobarHamburguesa(page, id);
  }
  await page.context().close();
}

async function comprobarHamburguesa(page, id) {
  if ((await medir(page)).expandido !== "false") fallar(id, "aria-expanded no es «false» con el menú cerrado");
  await page.keyboard.press("Escape");
  if ((await medir(page)).navVisible) fallar(id, "Escape abre el menú cerrado");

  await page.focus("#menuToggle");
  await page.keyboard.press("Enter");
  const a = await medir(page);
  if (!a.navVisible) { fallar(id, "la hamburguesa no abre el menú"); return; }
  if (a.expandido !== "true") fallar(id, "aria-expanded no es «true» con el menú abierto");
  for (const e of a.enlaces) {
    if (e.w < 1 || e.l < 0 || e.r > a.cw || e.arriba < 0 || e.abajo > a.vh) fallar(id, `menú abierto: «${e.texto}» no se ve entero`);
  }
  for (const t of await tapados(page, ".nav-links a")) fallar(id, `menú abierto: «${t}» tapado`);
  if ((await enfocado(page)) !== 0) fallar(id, `al abrir, el foco está en «${await enfocado(page)}» y no en el primer enlace`);
  await page.keyboard.press("Tab");
  if ((await enfocado(page)) !== 1) fallar(id, `Tab desde el primer enlace cae en «${await enfocado(page)}»`);
  for (const [tecla, veces] of [["Tab", 12], ["Shift+Tab", 4]]) {
    if (!(await medir(page)).navVisible) { await page.focus("#menuToggle"); await page.keyboard.press("Enter"); }
    for (let i = 0; i < veces; i++) {
      await page.keyboard.press(tecla);
      const bajo = await focoBajoPanel(page);
      if (bajo) { fallar(id, `${tecla} ×${i + 1} con el menú abierto deja el foco bajo el panel, en «${bajo}»`); break; }
    }
    if ((await medir(page)).navVisible) fallar(id, `tras ${veces} ${tecla} el menú sigue abierto: el recorrido no salió de la cabecera`);
  }
  await page.focus("#menuToggle");
  await page.keyboard.press("Enter");

  await page.click("#langBtn");
  for (const t of await tapados(page, "#langDropdown a")) fallar(id, `menú abierto: idioma «${t}» tapado por el panel`);
  await page.click("#langBtn");

  await page.keyboard.press("Escape");
  const c = await medir(page);
  if (c.navVisible) fallar(id, "Escape no cierra el menú");
  if (c.expandido !== "false") fallar(id, "aria-expanded sigue en «true» tras cerrar");
  if ((await enfocado(page)) !== "hamburguesa") fallar(id, "Escape no devuelve el foco a la hamburguesa");

  await page.click("#menuToggle");
  await page.click("#menuToggle");
  if ((await medir(page)).navVisible) fallar(id, "el segundo clic no cierra el menú");
}

// Contraste de cada texto de `sel`, solo donde hay letra.
async function contraste(page, id, sel) {
  const datos = await page.evaluate((sel) => [...document.querySelectorAll(sel)].map((a) => {
    const b = a.getBoundingClientRect();
    return { texto: a.textContent.trim().replace(/\s+/g, " "), x: b.left, y: b.top, w: b.width, h: b.height };
  }), sel);
  if (!datos.length) { fallar(id, `ningún elemento casa con ${sel}`); return; }
  const E = ESCALA_CONTRASTE;
  const altoCss = Math.min(page.viewportSize().height, Math.ceil(Math.max(...datos.map((d) => d.y + d.h))) + 2);
  const width = page.viewportSize().width * E;
  const alto = altoCss * E;
  const foto = async () => {
    const { data, info } = await sharp(await page.screenshot({ clip: { x: 0, y: 0, width: page.viewportSize().width, height: altoCss } })).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.width !== width || info.height !== alto) throw new Error(`captura de ${info.width}×${info.height}, se esperaba ${width}×${alto}`);
    return data;
  };
  const con = await foto();
  const estilo = await page.addStyleTag({ content: "html body .site-header .nav-links a, html body .site-header .nav-links.open a, html body .site-header .lang-btn { color: transparent !important; transition: none !important }" });
  await page.waitForTimeout(150);
  const sin = await foto();
  await estilo.evaluate((n) => n.remove());
  await page.waitForTimeout(150);
  for (const d of datos) {
    const fondos = [];
    let letra = null, lejos = 0;
    for (let y = Math.max(0, Math.floor(d.y * E)); y < Math.min(alto, Math.ceil((d.y + d.h) * E)); y++) {
      for (let x = Math.max(0, Math.floor(d.x * E)); x < Math.min(width, Math.ceil((d.x + d.w) * E)); x++) {
        const i = (y * width + x) * 3;
        const dif = Math.abs(con[i] - sin[i]) + Math.abs(con[i + 1] - sin[i + 1]) + Math.abs(con[i + 2] - sin[i + 2]);
        if (dif < 30) continue;
        fondos.push([sin[i], sin[i + 1], sin[i + 2]]);
        if (dif > lejos) { lejos = dif; letra = [con[i], con[i + 1], con[i + 2]]; }
      }
    }
    if (!letra) { fallar(id, `«${d.texto}»: no se encontró ni un píxel de letra`); continue; }
    const min = Math.min(...fondos.map((f) => ratio(letra, f)));
    if (min < CONTRASTE_MIN) fallar(id, `«${d.texto}»: contraste ${min.toFixed(2)}:1 (mínimo ${CONTRASTE_MIN})`);
    medidas.push(min);
  }
}

async function comprobarContraste(lang, ancho, ruta) {
  const id = `${lang.code}${ruta}@${ancho}`;
  const page = await abrir(ancho, lang.prefix + ruta, ESCALA_CONTRASTE);
  const hamburguesa = (await medir(page)).hamburguesa;
  for (const estado of ["sin scroll", "con scroll"]) {
    if (estado === "con scroll") {
      await page.evaluate(() => window.scrollTo(0, 400));
      await page.waitForFunction(() => document.getElementById("siteHeader").classList.contains("scrolled"));
      await page.waitForTimeout(600);
    }
    if (hamburguesa) {
      await contraste(page, `${id} ${estado}`, ".site-header .lang-btn");
      await page.click("#menuToggle");
      await page.waitForTimeout(300);
      await contraste(page, `${id} ${estado}, menú abierto`, ".site-header .nav-links a");
      await page.click("#menuToggle");
    } else {
      await contraste(page, `${id} ${estado}`, TEXTO);
      await page.hover(".nav-links a:not(.active)");
      await page.waitForTimeout(350);
      await contraste(page, `${id} ${estado}, hover`, ".nav-links a:not(.active):hover");
      await page.mouse.move(5, 700);
      await page.waitForTimeout(350);
    }
  }
  await page.context().close();
}

try {
  for (const lang of LANGS) {
    for (const ancho of ANCHOS) await comprobarEncaje(lang, ancho);
    for (const ancho of ANCHOS_CONTRASTE) {
      for (const ruta of lang.code === "es" ? PAGINAS : ["/"]) await comprobarContraste(lang, ancho, ruta);
    }
    console.log(`${lang.code}: ${ANCHOS.length} anchos`);
  }
} catch (err) {
  fallos.push(`excepción: ${err.stack || err}`);
} finally {
  await browser.close();
  server.close();
}

if (fallos.length) {
  console.error(`check-header: FALLA (${fallos.length})\n- ${fallos.join("\n- ")}`);
  process.exit(1);
}
console.log(`check-header: OK (${medidas.length} contrastes, el menor ${Math.min(...medidas).toFixed(2)}:1)`);
