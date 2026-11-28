/**
 * ¿Los formularios mandan el lead a Formspree y después llevan a WhatsApp con el mensaje bien armado?
 *
 * Tres formularios (contacto, franja de captación de la home, "dónde estamos" de la home) x 7 idiomas:
 *  - A/B/C (todos los idiomas) y D (colgado, solo es): Formspree responde 200, 500, aborta la conexión o no responde nunca:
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
// La etiqueta ES se empareja SIEMPRE por value (contacto y lead-strip) o por key (dónde estamos: sus <option> llevan
// value=etiqueta, para que el correo siga diciendo lo mismo que antes, y data-key=identificador estable): si el
// orden de las opciones de un idioma difiere del español, un emparejamiento por índice daría la etiqueta ES equivocada.
function porValor(opts, v) {
  const o = opts.find((x) => x.value === v);
  if (!o) throw new Error(`no hay opción con value "${v}"`);
  return o.label;
}
function formDefs(code) {
  const c = i18n(code, "contact").form.options;
  const ces = i18n("es", "contact").form.options;
  const lp = i18n(code, "partials").leadStrip.options;
  const lpes = i18n("es", "partials").leadStrip.options;
  const dh = i18n(code, "home").donde.form.options;
  const dhes = i18n("es", "home").donde.form.options;
  return [
    { id: "contact", path: "/contact/", sel: "#contactForm", location: "form-contact", hasMsg: true, hasApellidos: true,
      tratValue: "botox", label: porValor(c, "botox"), labelEs: porValor(ces, "botox"),
      successId: "formSuccess", genValue: "otro", genLabel: porValor(c, "otro") },
    { id: "lead", path: "/", sel: "#leadForm", location: "form-leadForm", hasMsg: false,
      tratValue: "Botox", label: porValor(lp, "Botox"), labelEs: porValor(lpes, "Botox"),
      successId: "leadFormMsg", genValue: "Otro", genLabel: porValor(lp, "Otro") },
    { id: "donde", path: "/", sel: "#dondeForm", location: "form-dondeForm", hasMsg: true,
      tratValue: porValor(dh, "botox"), label: porValor(dh, "botox"), labelEs: porValor(dhes, "botox"),
      successId: "dondeFormSuccess", genValue: porValor(dh, "otro"), genLabel: porValor(dh, "otro") },
  ];
}

function fraseTratamiento(code) {
  const frag = i18n(code, "chrome").formWa.treatment.split("{treatment}")[0].trim();
  if (!frag) throw new Error(`formWa.treatment de ${code} no tiene texto fijo antes de {treatment}: el gate no podría detectar la frase hueca`);
  return frag;
}

async function rellenar(page, f, { telefono = TEL, tratamiento = true, mensaje = true, generico = false, nombre = NOMBRE } = {}) {
  const form = page.locator(f.sel);
  await form.locator('[name="nombre"]').fill(nombre);
  if (f.hasApellidos) await form.locator('[name="apellidos"]').fill(APELLIDOS);
  if (f.id === "contact") await form.locator('[name="email"]').fill("lucia@example.com");
  if (telefono) await form.locator('[name="telefono"]').fill(telefono);
  if (tratamiento) await form.locator('select[name="tratamiento"]').selectOption(generico ? f.genValue : f.tratValue);
  if (mensaje && f.hasMsg) await form.locator('[name="mensaje"]').fill(MENSAJE);
  await form.locator('[name="_consent"]').check();
}

async function caso(browser, base, lang, f, modo) {
  const fallos = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: modo === "L" });
  const casoId = ++casoN;
  const lentoUrl = `${lentoBase}/${casoId}`;
  if (modo === "BF") await ctx.addInitScript("navigator.sendBeacon = () => false;"); // sin sendBeacon: cae a fetch keepalive no-cors
  if (modo !== "BU") await ctx.addInitScript(UMAMI_SPY); // BU: el fallo del correo con Umami ausente
  const page = await ctx.newPage();
  const avisos = [];
  const posts = [];
  const eventos = [];
  const umami = [];
  const instantanea = { snap: undefined };
  const errores = [];
  let popups = 0;
  let waReqs = 0;
  // Aviso al Worker: exactamente `n` (1 con 500/red, 0 en el resto), con el formulario correcto y sin datos personales.
  const revisarAvisos = (n) => {
    if (avisos.length !== n) { fallos.push(`avisos al Worker: ${avisos.length} (se esperaba ${n})`); return; }
    if (!n) return;
    const raw = avisos[0].body;
    let json = null;
    try { json = JSON.parse(raw); } catch {}
    if (!json || json.formulario !== f.location.slice(5) || Object.keys(json).length !== 1) fallos.push(`aviso al Worker con cuerpo ${raw}, se esperaba {"formulario":"${f.location.slice(5)}"}`);
    if (raw.includes(NOMBRE) || raw.includes(TEL)) fallos.push("el aviso al Worker lleva nombre o teléfono");
  };
  page.on("pageerror", (e) => errores.push(e.message));
  ctx.on("page", () => { if (ctx.pages().length > 1) popups++; });
  page.on("dialog", (d) => d.accept());
  page.on("framenavigated", (fr) => {
    if (fr === page.mainFrame() && /^https:\/\/wa\.me\//.test(fr.url())) eventos.push({ t: "wa", url: fr.url() });
  });
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (modo === "S" && /\/wa-lead\.js/.test(u.pathname)) return route.abort("failed");
    if (u.pathname.endsWith("/booking/formulario-fallo")) { // aviso al Worker: se anota y se responde 204
      avisos.push({ ct: route.request().headers()["content-type"] || "", body: route.request().postData() || "" });
      return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } });
    }
    if (u.hostname === "formspree.io") {
      eventos.push({ t: "post" });
      posts.push(route.request().postData() || "");
      if (modo === "A") return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
      if (modo === "B" || modo === "BU" || modo === "BF") return route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' });
      if (modo === "C") return route.abort("failed");
      if (modo === "D") return; // colgada: nunca responde
      if (modo === "T" || modo === "V") { // tardía: responde 200 pasada la redirección, con la pestaña aún viva (wa.me responde 204)
        await new Promise((r) => setTimeout(r, 7500));
        return route.fulfill({ status: 200, contentType: "application/json", body: "{}" }).catch(() => {});
      }
      if (modo === "S") return route.fulfill({ status: 200, contentType: "text/html", body: "<title>formspree</title>" });
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    }
    if (modo === "L" && u.href.startsWith(lentoUrl)) {
      eventos.push({ t: "post" });
      posts.push(route.request().postData() || "");
      return route.continue();
    }
    if (u.hostname === "wa.me") {
      waReqs++;
      if (modo === "T" || modo === "V") return route.fulfill({ status: 204 });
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
    const invalido = modo === "invalido" || modo === "espacios";
    const vacio = modo === "vacio";
    await rellenar(page, f, { telefono: modo === "invalido" ? "" : TEL, tratamiento: !vacio, mensaje: !vacio, generico: modo === "otro", nombre: modo === "espacios" ? "   " : NOMBRE });
    if (modo === "grande") {
      // Cuerpo de >64 KB: con keepalive el fetch se rechazaría y el correo se perdería. Los textareas llevan maxlength.
      await page.locator(`${f.sel} [name="nombre"]`).evaluate((el, n) => { el.value = n + "x".repeat(70000); }, NOMBRE);
      if (f.hasMsg) {
        const max = await page.locator(`${f.sel} textarea`).getAttribute("maxlength");
        if (max !== "2000") fallos.push(`el textarea no lleva maxlength="2000" (${max})`);
      }
    }
    const botonOriginal = await page.locator(`${f.sel} button[type="submit"]`).innerHTML();
    const t0 = Date.now();
    if (modo === "doble") await page.locator(f.sel).evaluate((el) => { el.requestSubmit(); el.requestSubmit(); });
    else await page.locator(`${f.sel} button[type="submit"]`).click();

    if (modo === "T" || modo === "V") {
      // wa.me responde 204: la pestaña sigue viva. T: el 200 de los 7,5 s (ya redirigido) muestra el bloque de éxito.
      // V: antes de ese 200 vuelve la visibilidad: el botón se rehabilita con su contenido original (SVG incluido) y la
      // respuesta vieja NO redirige otra vez ni emite otro whatsapp_clicked.
      while (waReqs === 0 && Date.now() - t0 < 9000) await page.waitForTimeout(100);
      if (waReqs !== 1) { fallos.push(`redirecciones a wa.me: ${waReqs} (se esperaba 1)`); return fallos; }
      if (modo === "V") {
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        const est = await page.locator(`${f.sel} button[type="submit"]`).evaluate((b) => ({ dis: b.disabled, html: b.innerHTML }));
        if (est.dis) fallos.push("el botón sigue deshabilitado al volver la visibilidad");
        if (est.html !== botonOriginal) fallos.push(`el botón no recupera su contenido original: ${JSON.stringify(est.html)} != ${JSON.stringify(botonOriginal)}`);
      }
      await page.waitForTimeout(Math.max(0, 9500 - (Date.now() - t0)));
      const vis = await page.evaluate((id) => getComputedStyle(document.getElementById(id)).display !== "none", f.successId);
      if (!vis) fallos.push("200 tardío: el bloque de éxito no se muestra");
      if (waReqs !== 1) fallos.push(`la respuesta vieja provocó otra redirección (${waReqs} en total)`);
      const was = umami.filter(([n]) => n === "whatsapp_clicked").length;
      if (was !== 1) fallos.push(`whatsapp_clicked emitido ${was} veces (se esperaba 1)`);
      if (modo === "V") {
        const foco = await page.evaluate((id) => document.activeElement && document.activeElement.id === id, f.successId);
        if (!foco) fallos.push("el foco no llegó al bloque de éxito");
      }
      revisarAvisos(0);
      const feT = umami.filter(([n]) => n === "form_email_failed").length;
      if (feT !== 0) fallos.push(`form_email_failed emitido ${feT} veces con un 200 tardío (se esperaba 0)`);
      if (errores.length) fallos.push(`errores de JS: ${errores.join(" | ")}`);
      return fallos;
    }

    if (modo === "S") {
      // Sin wa-lead.js los manejadores no deben secuestrar el envío: POST nativo a Formspree.
      await page.waitForTimeout(2500);
      if (posts.length !== 1) fallos.push(`sin wa-lead.js: POSTs a Formspree ${posts.length} (se esperaba 1 nativo)`);
      else if (!posts[0].includes(NOMBRE) || !posts[0].includes(TEL)) fallos.push("sin wa-lead.js: el POST nativo no lleva nombre y teléfono");
      if (eventos.some((e) => e.t === "wa")) fallos.push("sin wa-lead.js: no debería haber navegación a wa.me");
      revisarAvisos(0);
      if (errores.length) fallos.push(`errores de JS: ${errores.join(" | ")}`);
      return fallos;
    }

    if (invalido) {
      await page.waitForTimeout(1500);
      revisarAvisos(0);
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
    if (modo === "BU") { // sin Umami: el aviso al Worker sale igual
      await page.waitForTimeout(500);
      revisarAvisos(1);
      return fallos;
    }
    if (popups) fallos.push("se abrió una pestaña nueva en vez de navegar la actual");
    if (posts.length !== 1) fallos.push(`POSTs a Formspree: ${posts.length} (se esperaba 1)`);
    else {
      const body = posts[0];
      if (!body.includes(NOMBRE)) fallos.push("el POST no lleva el nombre");
      if (modo === "grande" && body.length < 65536) fallos.push(`el POST de "grande" mide ${body.length} (< 64 KiB)`);
      if (!body.includes(TEL)) fallos.push("el POST no lleva el teléfono");
      if (!vacio && modo !== "otro" && !body.includes(f.tratValue)) fallos.push("el POST no lleva el tratamiento");
    }
    if (eventos[0]?.t !== "post") fallos.push("la navegación a wa.me ocurrió sin POST previo");

    await page.waitForTimeout(300);
    const exitoEsperado = ["A", "vacio", "otro", "doble", "grande"].includes(modo);
    const snap = instantanea.snap;
    if (!snap) fallos.push("no llegó el estado de la página al redirigir");
    else if (exitoEsperado && !(snap.exito && snap.formOculto)) fallos.push(`Formspree OK: el bloque de éxito debía verse y el formulario ocultarse (${JSON.stringify(snap)})`);
    else if (!exitoEsperado && (snap.exito || snap.formOculto)) fallos.push(`Formspree no OK: no debía mostrarse éxito ni ocultarse el formulario (${JSON.stringify(snap)})`);
    if (modo === "L") {
      // El servidor local de formspree.io responde a los 7,5 s, pasada la redirección. Lo fiable es lo que ve ÉL:
      // el POST completo y la conexión abierta hasta poder responder (sin keepalive, la navegación la corta).
      await page.waitForTimeout(Math.max(0, 9500 - (Date.now() - t0)));
      const regs = lentoRegistros.filter((x) => x.url === `/f/lento/${casoId}`);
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
      const frag = fraseTratamiento(lang.code);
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
      const frag = fraseTratamiento(lang.code);
      if (text.includes(frag)) fallos.push(`sin tratamiento aparece la frase hueca "${frag}"`);
      if (/ {2}|\.\.|\.\s*\./.test(text) || text !== text.trim() || /[ \t]\n|\n[ \t]|\n{3,}/.test(text)) fallos.push(`espacios o puntos sobrantes: ${JSON.stringify(text)}`);
      if (!es && !text.split("\n").pop().includes(NOMBRE)) fallos.push("falta la línea en español");
    }

    await page.waitForTimeout(300);
    const was = umami.filter(([n]) => n === "whatsapp_clicked");
    if (was.length !== 1) fallos.push(`whatsapp_clicked emitido ${was.length} veces (se esperaba 1)`);
    else if (was[0][1]?.location !== f.location) fallos.push(`whatsapp_clicked con location ${JSON.stringify(was[0][1])}, se esperaba ${f.location}`);
    const subs = umami.filter(([n]) => n === "form_submitted").length;
    if (subs !== 1) fallos.push(`form_submitted emitido ${subs} veces (se esperaba 1)`);
    // form_email_failed: solo con 500 o fallo de red, una vez, y nunca por tardar (D colgado, L lento, T tardío: 0).
    const esperadosFallo = modo === "B" || modo === "C" || modo === "BF" ? 1 : 0;
    revisarAvisos(modo === "B" || modo === "C" || modo === "BF" ? 1 : 0);
    const fe = umami.filter(([n]) => n === "form_email_failed");
    if (fe.length !== esperadosFallo) fallos.push(`form_email_failed emitido ${fe.length} veces (se esperaba ${esperadosFallo})`);
    else if (fe[0] && fe[0][1]?.location !== f.location) fallos.push(`form_email_failed con location ${JSON.stringify(fe[0][1])}, se esperaba ${f.location}`);
  } catch (err) {
    fallos.push(`excepción: ${err.message || err}`);
  } finally {
    await ctx.close();
  }
  return fallos;
}

// Reservas (booking.js): Formspree 200 redirige enseguida; colgado, a los ~5 s. Doble envío = 1 solo POST.
// La API de huecos se simula para no depender del worker en vivo.
async function casoReservas(browser, base, modo) {
  const fallos = [];
  const ctx = await browser.newContext();
  await ctx.addInitScript(UMAMI_SPY);
  const page = await ctx.newPage();
  const umami = [];
  let posts = 0, tWa = 0, waUrl = "";
  const avisos = [];
  const errores = [];
  page.on("pageerror", (e) => errores.push(e.message));
  const d = new Date(); d.setDate(d.getDate() + 1); d.setUTCHours(9, 0, 0, 0);
  const slot = { start: d.toISOString(), end: new Date(d.getTime() + 3600e3).toISOString() };
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.endsWith("/booking/formulario-fallo")) { avisos.push(route.request().postData() || ""); return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } }); }
    if (u.hostname.includes("booking-worker")) return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ slots: [slot] }) });
    if (u.hostname === "formspree.io") {
      if (route.request().method() === "POST") posts++;
      if (modo === "colgado" || modo === "vis") return;
      if (modo === "red") return route.abort("failed");
      return route.fulfill({ status: modo === "500" ? 500 : 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: "{}" });
    }
    if (u.hostname === "wa.me") { tWa = Date.now(); waUrl = u.href; return route.fulfill({ status: 200, contentType: "text/html", body: "<title>wa</title>" }); }
    if (u.pathname === "/__umami") { umami.push([u.searchParams.get("n"), JSON.parse(u.searchParams.get("p"))]); return route.fulfill({ status: 204 }); }
    if (u.hostname === "anylopez.test") return route.continue();
    return route.abort();
  });
  try {
    await page.goto(base + "/", { waitUntil: "load" });
    await page.locator("#booking").scrollIntoViewIfNeeded();
    await page.locator(".booking-day.has-slots").first().click();
    await page.locator(".booking-slot").first().click();
    const f = page.locator('[data-bind="form"]');
    await f.locator('[name="name"]').fill(NOMBRE);
    await f.locator('[name="phone"]').fill(TEL);
    await f.locator('select[name="treatment"]').selectOption({ index: 1 });
    const t0 = Date.now();
    await f.evaluate((el) => { el.requestSubmit(); el.requestSubmit(); });
    if (modo === "vis") {
      // Cambiar de pestaña con el envío en curso no debe permitir un segundo POST.
      await page.waitForTimeout(2000);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await f.evaluate((el) => el.requestSubmit());
    }
    await page.waitForURL(/^https:\/\/wa\.me\//, { timeout: 9000 }).catch(() => {});
    if (!tWa) { fallos.push(`reservas: no hubo navegación a wa.me (POSTs a Formspree: ${posts}, errores JS: ${errores.join(" / ") || "ninguno"})`); return fallos; }
    const dt = tWa - t0;
    await page.waitForTimeout(300);
    const feR = umami.filter(([n]) => n === "form_email_failed");
    const espR = modo === "500" || modo === "red" ? 1 : 0;
    if (feR.length !== espR) fallos.push(`reservas ${modo}: form_email_failed emitido ${feR.length} veces (se esperaba ${espR})`);
    else if (feR[0] && feR[0][1]?.location !== "form-booking") fallos.push(`reservas: form_email_failed con location ${JSON.stringify(feR[0][1])}`);
    if (["200", "500", "red"].includes(modo) && dt > 3000) fallos.push(`reservas ${modo}: redirigió a los ${dt} ms (> 3 s)`);
    if ((modo === "colgado" || modo === "vis") && (dt < 4500 || dt > 6500)) fallos.push(`reservas colgado: redirigió a los ${dt} ms (se esperaba ~5 s)`);
    if (posts !== 1) fallos.push(`reservas: POSTs a Formspree ${posts} (se esperaba 1; doble envío)`);
    if (!decodeURIComponent(new URL(waUrl).searchParams.get("text") || "").includes(NOMBRE)) fallos.push("reservas: el mensaje no lleva el nombre");
    const espAv = modo === "500" || modo === "red" ? 1 : 0;
    if (avisos.length !== espAv) fallos.push(`reservas ${modo}: avisos al Worker ${avisos.length} (se esperaba ${espAv})`);
    else if (espAv && (avisos[0] !== '{"formulario":"booking"}')) fallos.push(`reservas: aviso con cuerpo ${avisos[0]}`);
    if (errores.length) fallos.push(`errores de JS: ${errores.join(" | ")}`);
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
// Cada caso usa su propia ruta (/f/lento/<n>) y solo mira sus registros.
let casoN = 0;
const lentoRegistros = [];
const lentoHttp = createHttp((req, res) => {
  const reg = { url: req.url, cuerpo: "", respondido: false };
  lentoRegistros.push(reg);
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
  req.on("data", (d) => { reg.cuerpo += d; });
  setTimeout(() => {
    if (res.destroyed || res.socket?.destroyed) return;
    res.writeHead(200, { ...cors, "content-type": "application/json" }).end("{}", () => { reg.respondido = true; });
  }, 7500);
});
await new Promise((r) => lentoHttp.listen(0, "127.0.0.1", r));
const lentoBase = `http://127.0.0.1:${lentoHttp.address().port}/f/lento`;
const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP anylopez.test 127.0.0.1"] });

const tareas = [];
const FILTRO = process.env.FORM_WA_FILTER ? new RegExp(process.env.FORM_WA_FILTER) : null;
for (const lang of LANGS) {
  for (const f of formDefs(lang.code)) {
    for (const modo of ["A", "B", "C", "invalido", "vacio", "otro", "S"]) tareas.push({ nombre: `${lang.code}/${f.id}/${modo}`, run: () => caso(browser, base, lang, f, modo) });
    if (lang.code === "es") tareas.push({ nombre: `es/${f.id}/D-timeout`, run: () => caso(browser, base, lang, f, "D") });
    if (lang.code === "es") {
      for (const [modo, nombre] of [["BU", "BU-sin-umami"], ["BF", "BF-sin-sendbeacon"], ["L", "L-lento"], ["T", "T-tardio"], ["V", "V-vuelta"], ["doble", "doble"], ["grande", "grande"], ["espacios", "espacios"]]) {
        tareas.push({ nombre: `es/${f.id}/${nombre}`, run: () => caso(browser, base, lang, f, modo) });
      }
    }
  }
}

for (const m of ["200", "500", "red", "colgado", "vis"]) tareas.push({ nombre: `es/reservas/${m}`, run: () => casoReservas(browser, base, m) });
if (FILTRO) tareas.splice(0, tareas.length, ...tareas.filter((t) => FILTRO.test(t.nombre)));
if (tareas.length === 0) {
  console.error(`ROJO: FORM_WA_FILTER=${process.env.FORM_WA_FILTER} no casa con ningún caso: un filtro vacío daría verde sin comprobar nada`);
  process.exit(1);
}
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
lentoHttp.close();

if (rojos.length) {
  console.error(`ROJO: ${rojos.length} de ${tareas.length} casos fallan\n` + rojos.sort().map((r) => " - " + r).join("\n"));
  process.exit(1);
}
console.log(`VERDE: ${tareas.length} casos (3 formularios x 7 idiomas) correctos`);
