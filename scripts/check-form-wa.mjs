/**
 * ¿Los formularios mandan el lead a Formspree y después llevan a WhatsApp con el mensaje bien armado?
 *
 * Tres formularios (contacto, franja de captación de la home, "dónde estamos" de la home) x 7 idiomas:
 *  - A/B/C/D: Formspree responde 200, 500, aborta la conexión o no responde nunca (timeout):
 *    en los cuatro hay POST y después navegación de la pestaña principal (no popup) a wa.me.
 *  - El texto decodificado lleva nombre, etiqueta del tratamiento en el idioma de la página y mensaje;
 *    en no-ES, además, una línea en español con nombre y etiqueta ES. Nada de undefined, null ni "{".
 *  - Validación inválida (sin teléfono): ni POST ni navegación.
 *  - Sin tratamiento ni mensaje: sin frases huecas ni espacios dobles.
 *  - Analítica: un solo `whatsapp_clicked` con location "form-<nombre del form>" y un `form_submitted`.
 *
 * No detecta: que wa.me abra de verdad la app de WhatsApp, ni el comportamiento de Safari iOS, ni que
 * Formspree acepte realmente el envío (se simula con page.route). Un host que no sea localhost hace que
 * tracking.js se active: se mapea anylopez.test -> 127.0.0.1 y se sustituye window.umami por un espía.
 *
 * Uso:
 *   npm run verify:forms               # construye y comprueba
 *   node scripts/check-form-wa.mjs     # sirve el _site que haya
 */
import { chromium } from "playwright";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serveStatic } from "./lib/serve-static.mjs";
import { createServer as createHttp } from "node:http";

const require = createRequire(import.meta.url);
const LANGS = require("../src/_data/langs.json");
const SITE = require("../src/_data/site.json");
const i18n = (code, f) => JSON.parse(readFileSync(fileURLToPath(new URL(`../src/_data/i18n/${code}/${f}.json`, import.meta.url)), "utf8"));

if (LANGS.length !== 7) throw new Error(`langs.json trae ${LANGS.length} idiomas y se esperaban 7.`);

const NOMBRE = "Lucia";
const APELLIDOS = "Perez";
const TEL = "600123456";
const MENSAJE = "Quiero informacion sobre precios";
// El espía manda cada evento a una URL local (/__umami) porque la pestaña acaba en wa.me y su window se pierde.
const UMAMI_SPY = `window.umami = { track: (n, p) => {
  let snap = null;
  if (n === "whatsapp_clicked" && window.__snapTarget) {
    const form = document.querySelector(window.__snapTarget[0]), box = document.getElementById(window.__snapTarget[1]);
    snap = { formOculto: getComputedStyle(form).display === "none", exito: getComputedStyle(box).display !== "none" };
  }
  fetch("/__umami?n=" + encodeURIComponent(n) + "&p=" + encodeURIComponent(JSON.stringify(p || null)) + "&s=" + encodeURIComponent(JSON.stringify(snap)), { keepalive: true }).catch(() => {});
} };`;

// Qué formulario, dónde vive, cómo se rellena y qué etiqueta (idioma de la página y ES) debe salir.
function formDefs(code) {
  const c = i18n(code, "contact").form.options;
  const ces = i18n("es", "contact").form.options;
  const lp = i18n(code, "partials").leadStrip.options;
  const lpes = i18n("es", "partials").leadStrip.options;
  const dh = i18n(code, "home").donde.form.options;
  const dhes = i18n("es", "home").donde.form.options;
  const iC = c.findIndex((o) => o.value === "botox");
  const iL = lp.findIndex((o) => o.value === "Botox");
  return [
    { id: "contact", path: "/contact/", sel: "#contactForm", location: "form-contact", hasMsg: true, hasApellidos: true,
      tratValue: "botox", label: c[iC].label, labelEs: ces[iC].label,
      successId: "formSuccess", genValue: "otro", genLabel: c.find((o) => o.value === "otro").label },
    { id: "lead", path: "/", sel: "#leadForm", location: "form-leadForm", hasMsg: false,
      tratValue: "Botox", label: lp[iL].label, labelEs: lpes[iL].label,
      successId: "leadFormMsg", genValue: "Otro", genLabel: lp.find((o) => o.value === "Otro").label },
    { id: "donde", path: "/", sel: "#dondeForm", location: "form-dondeForm", hasMsg: true,
      tratValue: dh[2], label: dh[2], labelEs: dhes[2], tratIndex: 2,
      successId: "dondeFormSuccess", genIndex: dh.length - 1, genLabel: dh[dh.length - 1] },
  ];
}

async function rellenar(page, f, { telefono = TEL, tratamiento = true, mensaje = true, generico = false } = {}) {
  const form = page.locator(f.sel);
  await form.locator('[name="nombre"]').fill(NOMBRE);
  if (f.hasApellidos) await form.locator('[name="apellidos"]').fill(APELLIDOS);
  if (f.id === "contact") await form.locator('[name="email"]').fill("lucia@example.com");
  if (telefono) await form.locator('[name="telefono"]').fill(telefono);
  if (tratamiento) {
    const sel = form.locator('select[name="tratamiento"]');
    if (generico) {
      if (f.id === "donde") await sel.selectOption({ index: f.genIndex + 1 });
      else await sel.selectOption(f.genValue);
    } else if (f.id === "donde") await sel.selectOption({ index: f.tratIndex + 1 });
    else await sel.selectOption(f.tratValue);
  }
  if (mensaje && f.hasMsg) await form.locator('[name="mensaje"]').fill(MENSAJE);
  await form.locator('[name="_consent"]').check();
}

async function caso(browser, base, lang, f, modo) {
  const fallos = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: modo === "L" });
  await ctx.addInitScript(UMAMI_SPY);
  const page = await ctx.newPage();
  const posts = [];
  const eventos = [];
  const umami = [];
  const instantanea = { snap: undefined };
  const errores = [];
  let popups = 0;
  page.on("pageerror", (e) => errores.push(e.message));
  ctx.on("page", () => { if (ctx.pages().length > 1) popups++; });
  page.on("dialog", (d) => d.accept());
  page.on("framenavigated", (fr) => {
    if (fr === page.mainFrame() && /^https:\/\/wa\.me\//.test(fr.url())) eventos.push({ t: "wa", url: fr.url() });
  });
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (modo === "S" && /\/wa-lead\.js/.test(u.pathname)) return route.abort("failed");
    if (u.hostname === "formspree.io") {
      eventos.push({ t: "post" });
      posts.push(route.request().postData() || "");
      if (modo === "A") return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
      if (modo === "B") return route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' });
      if (modo === "C") return route.abort("failed");
      if (modo === "D") return; // colgada: nunca responde
      if (modo === "S") return route.fulfill({ status: 200, contentType: "text/html", body: "<title>formspree</title>" });
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    }
    if (modo === "L" && u.href.startsWith(lentoUrl)) {
      eventos.push({ t: "post" });
      posts.push(route.request().postData() || "");
      return route.continue();
    }
    if (u.hostname === "wa.me") {
      return route.fulfill({ status: 200, contentType: "text/html", body: "<title>wa</title>" });
    }
    if (u.pathname === "/__umami") {
      umami.push([u.searchParams.get("n"), JSON.parse(u.searchParams.get("p"))]);
      const sn = JSON.parse(u.searchParams.get("s"));
      if (sn) instantanea.snap = sn;
      return route.fulfill({ status: 204 });
    }
    if (u.hostname === "anylopez.test") return route.continue();
    return route.abort();
  });
  // El estado de la página al redirigir (bloque de éxito solo si Formspree respondió OK) lo toma el espía
  // de umami en el instante de `whatsapp_clicked`, que wa-lead.js emite justo antes de navegar.
  await page.addInitScript(([sel, id]) => { window.__snapTarget = [sel, id]; }, [f.sel, f.successId]);
  try {
    await page.goto(base + (lang.prefix || "") + f.path, { waitUntil: "load" });
    if (modo === "L") await page.locator(f.sel).evaluate((el, url) => { el.action = url; }, lentoUrl);
    const invalido = modo === "invalido";
    const vacio = modo === "vacio";
    await rellenar(page, f, { telefono: invalido ? "" : TEL, tratamiento: !vacio, mensaje: !vacio, generico: modo === "otro" });
    const t0 = Date.now();
    await page.locator(`${f.sel} button[type="submit"]`).click();

    if (modo === "S") {
      // Sin wa-lead.js los manejadores no deben secuestrar el envío: POST nativo a Formspree.
      await page.waitForTimeout(2500);
      if (posts.length !== 1) fallos.push(`sin wa-lead.js: POSTs a Formspree ${posts.length} (se esperaba 1 nativo)`);
      else if (!posts[0].includes(NOMBRE) || !posts[0].includes(TEL)) fallos.push("sin wa-lead.js: el POST nativo no lleva nombre y teléfono");
      if (eventos.some((e) => e.t === "wa")) fallos.push("sin wa-lead.js: no debería haber navegación a wa.me");
      if (errores.length) fallos.push(`errores de JS: ${errores.join(" | ")}`);
      return fallos;
    }

    if (invalido) {
      await page.waitForTimeout(1500);
      if (posts.length) fallos.push("validación inválida: hubo POST a Formspree");
      if (eventos.some((e) => e.t === "wa")) fallos.push("validación inválida: hubo navegación a wa.me");
      return fallos;
    }

    try {
      await page.waitForURL(/^https:\/\/wa\.me\//, { timeout: 9000 });
    } catch {
      fallos.push("no hubo navegación a wa.me en la pestaña principal");
      return fallos;
    }
    if (popups) fallos.push("se abrió una pestaña nueva en vez de navegar la actual");
    if (posts.length !== 1) fallos.push(`POSTs a Formspree: ${posts.length} (se esperaba 1)`);
    else {
      const body = posts[0];
      if (!body.includes(NOMBRE)) fallos.push("el POST no lleva el nombre");
      if (!body.includes(TEL)) fallos.push("el POST no lleva el teléfono");
      if (!vacio && modo !== "otro" && !body.includes(f.tratValue)) fallos.push("el POST no lleva el tratamiento");
    }
    if (eventos[0]?.t !== "post") fallos.push("la navegación a wa.me ocurrió sin POST previo");

    await page.waitForTimeout(300);
    const exitoEsperado = ["A", "vacio", "otro"].includes(modo);
    const snap = instantanea.snap;
    if (!snap) fallos.push("no llegó el estado de la página al redirigir");
    else if (exitoEsperado && !(snap.exito && snap.formOculto)) fallos.push(`Formspree OK: el bloque de éxito debía verse y el formulario ocultarse (${JSON.stringify(snap)})`);
    else if (!exitoEsperado && (snap.exito || snap.formOculto)) fallos.push(`Formspree no OK: no debía mostrarse éxito ni ocultarse el formulario (${JSON.stringify(snap)})`);
    if (modo === "L") {
      // El servidor local de formspree.io responde a los 7,5 s, pasada la redirección. Lo fiable es lo que ve ÉL:
      // el POST completo y la conexión abierta hasta poder responder (sin keepalive, la navegación la corta).
      await page.waitForTimeout(Math.max(0, 9500 - (Date.now() - t0)));
      const regs = lentoRegistros.filter((x) => x.t >= t0);
      if (!regs.some((x) => x.cuerpo.includes(NOMBRE) && x.cuerpo.includes(TEL))) fallos.push("Formspree lento: el servidor no recibió el POST completo");
      if (!regs.some((x) => x.respondido)) fallos.push("Formspree lento: la conexión se cortó antes de que el servidor pudiera responder (POST abortado)");
    }
    if (errores.length) fallos.push(`errores de JS: ${errores.join(" | ")}`);

    const url = new URL(eventos.find((e) => e.t === "wa").url);
    if (url.pathname !== `/${SITE.phoneE164}`) fallos.push(`número de wa.me ${url.pathname}, se esperaba /${SITE.phoneE164}`);
    const text = url.searchParams.get("text") || "";
    if (!text) fallos.push("wa.me sin parámetro text");
    if (/undefined|null|[{}]/.test(text)) fallos.push(`el texto contiene undefined/null/llaves: ${JSON.stringify(text)}`);
    const es = lang.code === "es";
    // En no-ES la línea española también lleva el nombre: el cuerpo en el idioma de la página se mide aparte.
    const cuerpo = text.split("\n\n")[0];
    if (!cuerpo.includes(NOMBRE)) fallos.push("el cuerpo del mensaje no lleva el nombre");
    if (modo === "otro") {
      const trat = i18n(lang.code, "chrome").formWa.treatment;
      const frag = trat.split("{treatment}")[0].trim();
      if (text.includes(f.genLabel)) fallos.push(`la opción genérica aparece como tratamiento: "${f.genLabel}"`);
      if (text.includes(frag)) fallos.push(`opción genérica: aparece la frase de tratamiento "${frag}"`);
      if (/Otro/.test(text)) fallos.push(`opción genérica: "Otro" aparece en el mensaje: ${JSON.stringify(text)}`);
      if (f.hasMsg && !cuerpo.includes(MENSAJE)) fallos.push("opción genérica: falta el mensaje");
      if (!es && !text.split("\n").pop().includes(NOMBRE)) fallos.push("opción genérica: falta la línea en español");
    } else if (!vacio) {
      if (!cuerpo.includes(f.label)) fallos.push(`el texto no lleva la etiqueta "${f.label}"`);
      if (f.hasMsg && !cuerpo.includes(MENSAJE)) fallos.push("el texto no lleva el mensaje");
      if (!es) {
        const lineas = text.split("\n").filter(Boolean);
        const ult = lineas[lineas.length - 1] || "";
        if (lineas.length < 2 || !ult.includes(NOMBRE) || !ult.includes(f.labelEs)) {
          fallos.push(`falta la línea en español con nombre y "${f.labelEs}": ${JSON.stringify(ult)}`);
        }
      }
    } else {
      const trat = i18n(lang.code, "chrome").formWa?.treatment || "";
      const frag = trat.split("{treatment}")[0].trim();
      if (frag && text.includes(frag)) fallos.push(`sin tratamiento aparece la frase hueca "${frag}"`);
      if (/ {2}|\.\.|\.\s*\./.test(text) || text !== text.trim() || /[ \t]\n|\n[ \t]|\n{3,}/.test(text)) fallos.push(`espacios o puntos sobrantes: ${JSON.stringify(text)}`);
      if (!es && !text.split("\n").pop().includes(NOMBRE)) fallos.push("falta la línea en español");
    }

    await page.waitForTimeout(300);
    const was = umami.filter(([n]) => n === "whatsapp_clicked");
    if (was.length !== 1) fallos.push(`whatsapp_clicked emitido ${was.length} veces (se esperaba 1)`);
    else if (was[0][1]?.location !== f.location) fallos.push(`whatsapp_clicked con location ${JSON.stringify(was[0][1])}, se esperaba ${f.location}`);
    if (!umami.some(([n]) => n === "form_submitted")) fallos.push("no se emitió form_submitted");
  } catch (err) {
    fallos.push(`excepción: ${err.message || err}`);
  } finally {
    await ctx.close();
  }
  return fallos;
}

let server;
let base = process.argv[2];
if (!base) {
  server = await serveStatic(fileURLToPath(new URL("../_site", import.meta.url)));
  base = `http://anylopez.test:${server.address().port}`;
}
// Servidor HTTP local que hace de Formspree solo en el caso "lento" (page.route no distingue un POST
// abortado por la navegación de uno que sobrevive): recibe el cuerpo entero y responde a los 7,5 s.
// El test reescribe el `action` del formulario a esta URL y usa bypassCSP, para no meter claves ni certificados.
const lentoRegistros = [];
const lentoHttps = createHttp((req, res) => {
  const reg = { t: Date.now(), cuerpo: "", respondido: false };
  lentoRegistros.push(reg);
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
  req.on("data", (d) => { reg.cuerpo += d; });
  setTimeout(() => {
    if (res.destroyed || res.socket?.destroyed) return;
    res.writeHead(200, { ...cors, "content-type": "application/json" }).end("{}", () => { reg.respondido = true; });
  }, 7500);
});
await new Promise((r) => lentoHttps.listen(0, "127.0.0.1", r));
const lentoUrl = `http://127.0.0.1:${lentoHttps.address().port}/f/lento`;
const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP anylopez.test 127.0.0.1"] });

const tareas = [];
const FILTRO = process.env.FORM_WA_FILTER ? new RegExp(process.env.FORM_WA_FILTER) : null;
for (const lang of LANGS) {
  for (const f of formDefs(lang.code)) {
    for (const modo of ["A", "B", "C", "invalido", "vacio", "otro", "S"]) tareas.push({ nombre: `${lang.code}/${f.id}/${modo}`, run: () => caso(browser, base, lang, f, modo) });
    if (lang.code === "es") tareas.push({ nombre: `es/${f.id}/D-timeout`, run: () => caso(browser, base, lang, f, "D") });
    if (lang.code === "es") tareas.push({ nombre: `es/${f.id}/L-lento`, run: () => caso(browser, base, lang, f, "L") });
  }
}

if (FILTRO) tareas.splice(0, tareas.length, ...tareas.filter((t) => FILTRO.test(t.nombre)));
const POOL = 4;
let i = 0;
const rojos = [];
await Promise.all(Array.from({ length: POOL }, async () => {
  while (i < tareas.length) {
    const t = tareas[i++];
    const fallos = await t.run();
    if (fallos.length) rojos.push(`${t.nombre}: ${fallos.join(" | ")}`);
  }
}));
await browser.close();
if (server) server.close();
lentoHttps.close();

if (rojos.length) {
  console.error(`ROJO: ${rojos.length} de ${tareas.length} casos fallan\n` + rojos.sort().map((r) => " - " + r).join("\n"));
  process.exit(1);
}
console.log(`VERDE: ${tareas.length} casos (3 formularios x 7 idiomas) correctos`);
