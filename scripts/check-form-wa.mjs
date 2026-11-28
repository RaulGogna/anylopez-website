/**
 * ¿Los formularios mandan el lead a Formspree y después llevan a WhatsApp con el mensaje bien armado?
 *
 * Contacto, franja de captación de la home y "dónde estamos" (3 formularios) x 7 idiomas:
 *  - A / B / C: Formspree responde 200, 500 o aborta la conexión; vacio, otro, invalido, S (sin wa-lead.js).
 *  - POST previo, navegación de la MISMA pestaña a wa.me/<phoneE164>, texto con nombre, etiqueta del tratamiento, mensaje y,
 *    en no-ES, la línea en español (data-es emparejado por value, no por índice); sin undefined/null/llaves ni frases huecas;
 *    la opción genérica no se cuenta como tratamiento.
 *  - Exactamente un form_submitted y un whatsapp_clicked; un form_email_failed y un aviso al Worker solo con 500 o red
 *    (text/plain, solo {formulario}, también sin Umami y sin sendBeacon); bloque de éxito solo si Formspree responde OK.
 *  - invalido y espacios (nombre en blanco): ni POST, ni navegación, ni form_submitted.
 * Solo en es: D (Formspree colgado, redirige a los 5 s), L (lento 7,5 s: servidor HTTP local, el POST no se aborta),
 *    T (200 tardío con la pestaña viva: éxito), V (vuelta de visibilidad: botón con su contenido, sin segunda redirección,
 *    foco en el bloque), R / RV (rechazo tardío, también tras volver: sin aviso), VB (200 viejo de A con B ya enviado: sin éxito
 *    sobre B), VF (500 tardío de A con B ya enviado: sí avisa), emoji (par de surrogates intacto), email / consent (contacto: sin form_submitted), W (cambio de pestaña con el envío en curso: 1 POST), doble envío,
 *    >64 KB, surrogate suelto, BU/BF (aviso sin Umami / sin sendBeacon) y las reservas de booking.js (200, 500, red, colgado,
 *    vis, volver, pageshow, tardeRechazo, rechazoVuelta, tardeOk, otroHueco, otroHuecoB500, volverReenviar, tarde500ConB,
 *    redCancelar, reabrirEnCurso, sinWaLead500, sur; keepalive medido con un espía de fetch).
 *
 * No detecta: que wa.me abra de verdad la app, Safari iOS, el bfcache real, ni que Formspree acepte el envío (simulado con
 * page.route). Un host que no sea localhost activa tracking.js: se mapea anylopez.test -> 127.0.0.1 y window.umami es un espía.
 *
 * Uso:
 *   npm run verify:forms                          # construye y comprueba
 *   node scripts/check-form-wa.mjs                # sirve el _site que haya
 *   FORM_WA_FILTER=<regex> node scripts/check-form-wa.mjs   # solo los casos que casen (si no casa ninguno, rojo)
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
// value=etiqueta, para que el correo siga diciendo lo mismo que antes, y se empareja por el value del JSON): si el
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
    // text/plain: con application/json el navegador haría preflight y el Worker responde 405 a OPTIONS.
    if (!/^text\/plain/i.test(avisos[0].ct)) fallos.push(`el aviso al Worker va como "${avisos[0].ct}" (debe ser text/plain, sin preflight)`);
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
      if (modo === "D" || modo === "W") return; // colgada: nunca responde
      if (modo === "VB" && posts.length >= 2) return route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' }); // el segundo envío (B) falla
      if (modo === "VF" && posts.length >= 2) return route.fulfill({ status: 200, contentType: "application/json", body: "{}" }); // B sale bien; el 500 tardío de A sí debe avisar
      if (modo === "VF") { await new Promise((r) => setTimeout(r, 7500)); return route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"x"}' }).catch(() => {}); }
      if (["T", "V", "R", "RV", "VB"].includes(modo)) { // tardía: responde (200, o rechazo en R/RV) pasada la redirección, con la pestaña viva (wa.me responde 204)
        await new Promise((r) => setTimeout(r, 7500));
        if (modo === "R" || modo === "RV") return route.abort("failed").catch(() => {});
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
      if (["T", "V", "R", "RV", "VB", "VF"].includes(modo)) return route.fulfill({ status: 204 });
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
    const invalido = ["invalido", "espacios", "email", "consent"].includes(modo);
    const vacio = modo === "vacio";
    await rellenar(page, f, { telefono: modo === "invalido" ? "" : TEL, tratamiento: !vacio, mensaje: !vacio, generico: modo === "otro", nombre: modo === "espacios" ? "   " : modo === "emoji" ? NOMBRE + "😀" : NOMBRE });
    if (modo === "email") await page.locator(`${f.sel} [name="email"]`).fill("abc");
    if (modo === "consent") await page.locator(`${f.sel} [name="_consent"]`).uncheck();
    if (modo === "grande") {
      // Cuerpo de >64 KB: con keepalive el fetch se rechazaría y el correo se perdería. Los textareas llevan maxlength.
      await page.locator(`${f.sel} [name="nombre"]`).evaluate((el, n) => { el.value = n + "x".repeat(70000); }, NOMBRE);
      if (f.hasMsg) {
        const max = await page.locator(`${f.sel} textarea`).getAttribute("maxlength");
        if (max !== "2000") fallos.push(`el textarea no lleva maxlength="2000" (${max})`);
      }
    }
    if (modo === "sur") await page.locator(`${f.sel} [name="nombre"]`).evaluate((el, n) => { el.value = n + "\uD800"; }, NOMBRE);
    const botonOriginal = await page.locator(`${f.sel} button[type="submit"]`).innerHTML();
    const t0 = Date.now();
    if (modo === "doble") await page.locator(f.sel).evaluate((el) => { el.requestSubmit(); el.requestSubmit(); });
    else await page.locator(`${f.sel} button[type="submit"]`).click();

    if (["T", "V", "R", "RV", "VB", "VF"].includes(modo)) {
      // wa.me responde 204: la pestaña sigue viva. T: el 200 de los 7,5 s (ya redirigido) muestra el bloque de éxito.
      // V: antes de ese 200 vuelve la visibilidad: el botón se rehabilita con su contenido original (SVG incluido) y la
      // respuesta vieja NO redirige otra vez ni emite otro whatsapp_clicked. R: un rechazo tras redirigir no se cuenta.
      // RV: lo mismo tras volver. VB: tras volver se envía B (500) y el 200 viejo de A no muestra éxito sobre B.
      // VF: A acaba en 500 tardío (tras redirigir y con B ya enviado y OK): ese fallo real de A sí avisa, una vez.
      while (waReqs === 0 && Date.now() - t0 < 9000) await page.waitForTimeout(100);
      if (waReqs !== 1) { fallos.push(`redirecciones a wa.me: ${waReqs} (se esperaba 1)`); return fallos; }
      if (modo === "V" || modo === "RV" || modo === "VB" || modo === "VF") {
        // pageshow sin persisted (carga normal) no es volver: el botón sigue bloqueado
        await page.evaluate(() => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false })));
        const bloq = await page.locator(`${f.sel} button[type="submit"]`).evaluate((b) => b.disabled);
        if (!bloq) fallos.push("un pageshow sin persisted rehabilitó el botón");
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        const est = await page.locator(`${f.sel} button[type="submit"]`).evaluate((b) => ({ dis: b.disabled, html: b.innerHTML }));
        if (est.dis) fallos.push("el botón sigue deshabilitado al volver la visibilidad");
        if (est.html !== botonOriginal) fallos.push(`el botón no recupera su contenido original: ${JSON.stringify(est.html)} != ${JSON.stringify(botonOriginal)}`);
      }
      if (modo === "VB" || modo === "VF") await page.locator(f.sel).evaluate((el) => el.requestSubmit()); // B (500 en VB, 200 en VF)
      await page.waitForTimeout(Math.max(0, 9500 - (Date.now() - t0)));
      const vis = await page.evaluate((id) => getComputedStyle(document.getElementById(id)).display !== "none", f.successId);
      const sinExito = ["R", "RV", "VB"].includes(modo);
      if (sinExito && vis) fallos.push(`${modo}: no debe mostrarse el bloque de éxito (respuesta vieja o rechazo tardío)`);
      if (!sinExito && !vis) fallos.push("200 tardío: el bloque de éxito no se muestra");
      if (modo === "VB") {
        const formVis = await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).display !== "none", f.sel);
        if (!formVis) fallos.push("VB: el 200 viejo ocultó el formulario del envío nuevo");
      }
      const esperaWa = modo === "VB" || modo === "VF" ? 2 : 1;
      if (waReqs !== esperaWa) fallos.push(`redirecciones a wa.me: ${waReqs} (se esperaban ${esperaWa}; la respuesta vieja no debe redirigir otra vez)`);
      const was = umami.filter(([n]) => n === "whatsapp_clicked").length;
      if (was !== esperaWa) fallos.push(`whatsapp_clicked emitido ${was} veces (se esperaba ${esperaWa})`);
      if (modo === "V") {
        const foco = await page.evaluate((id) => document.activeElement && document.activeElement.id === id, f.successId);
        if (!foco) fallos.push("el foco no llegó al bloque de éxito");
      }
      const esperaFallo = modo === "VB" || modo === "VF" ? 1 : 0; // el fallo real de B (VB) o el 500 tardío de A (VF)
      revisarAvisos(esperaFallo);
      const feT = umami.filter(([n]) => n === "form_email_failed").length;
      if (feT !== esperaFallo) fallos.push(`form_email_failed emitido ${feT} veces (se esperaba ${esperaFallo}; un rechazo viejo no cuenta)`);
      if (errores.length) fallos.push(`errores de JS: ${errores.join(" | ")}`);
      return fallos;
    }

    if (modo === "W") {
      // Cambiar de pestaña con el envío en curso (Formspree colgado) y volver a enviar: solo un POST.
      await page.waitForTimeout(1500);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await page.locator(f.sel).evaluate((el) => el.requestSubmit());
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
      // Sin envío no hay form_submitted: tracking.js lo contaba aunque el nombre fuese solo espacios.
      const subsInv = umami.filter(([n]) => n === "form_submitted").length;
      if (subsInv !== 0) fallos.push(`form_submitted emitido ${subsInv} veces sin que hubiera envío`);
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
    const exitoEsperado = ["A", "vacio", "otro", "doble", "grande", "sur", "emoji"].includes(modo);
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
    if (modo === "emoji" && !cuerpo.includes(NOMBRE + "😀")) fallos.push(`un emoji (par de surrogates válido) no llegó intacto a wa.me: ${JSON.stringify(cuerpo)}`);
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

// Reservas (booking.js). La API de huecos se simula para no depender del worker en vivo; wa.me responde 204 para que la
// pestaña siga viva y se pueda mirar el estado tras redirigir. Modos: 200, 500, red, colgado (redirige a los ~5 s), vis
// (cambio de pestaña con el envío en curso: 1 POST), volver y pageshow (el botón vuelve a ser usable), tardeRechazo
// (rechazo tras redirigir: sin aviso), sinWaLead500 (wa-lead.js no carga: el aviso sale igual), sur (surrogate suelto).
// `keepalive` se mide con un espía de fetch (la opción, no el comportamiento: page.route no distingue un POST abortado).
async function casoReservas(browser, base, modo) {
  const fallos = [];
  const ctx = await browser.newContext();
  await ctx.addInitScript(UMAMI_SPY);
  await ctx.addInitScript(`const __f = window.fetch; window.fetch = function (u, o) { try { if (String(u).includes("formspree.io")) __f("/__fk?k=" + (o && o.keepalive === true), { keepalive: true }).catch(() => {}); } catch (e) {} return __f.apply(this, arguments); };`);
  const page = await ctx.newPage();
  const umami = [];
  let posts = 0, tWa = 0, waUrl = "";
  const avisos = [];
  const keepalives = [];
  const errores = [];
  page.on("pageerror", (e) => errores.push(e.message));
  const d = new Date(); d.setDate(d.getDate() + 1); d.setUTCHours(9, 0, 0, 0);
  const slot = { start: d.toISOString(), end: new Date(d.getTime() + 3600e3).toISOString() };
  const slotB = { start: new Date(d.getTime() + 3600e3).toISOString(), end: new Date(d.getTime() + 7200e3).toISOString() };
  const tardiasModos = ["tardeOk", "otroHueco", "otroHuecoB500", "volverReenviar"]; // el primer POST (A) responde 200 a los 7,5 s
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (modo === "sinWaLead500" && /\/wa-lead\.js/.test(u.pathname)) return route.abort("failed");
    if (u.pathname.endsWith("/booking/formulario-fallo")) {
      avisos.push({ ct: route.request().headers()["content-type"] || "", body: route.request().postData() || "" });
      return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } });
    }
    if (u.hostname.includes("booking-worker")) return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ slots: [slot, slotB] }) });
    if (u.hostname === "formspree.io") {
      const nPost = route.request().method() === "POST" ? ++posts : 0;
      if (modo === "colgado" || modo === "vis") return;
      if (modo === "red") return route.abort("failed");
      if ((modo === "otroHuecoB500" || modo === "volverReenviar" || modo === "tarde500ConB") && nPost >= 2) return route.fulfill({ status: modo === "tarde500ConB" ? 200 : 500, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: "{}" });
      if (modo === "tarde500ConB") { await new Promise((r) => setTimeout(r, 7500)); return route.fulfill({ status: 500, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: "{}" }).catch(() => {}); }
      if (modo === "redCancelar") { await new Promise((r) => setTimeout(r, 2000)); return route.abort("failed").catch(() => {}); }
      if (modo === "reabrirEnCurso") { await new Promise((r) => setTimeout(r, 3000)); return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: "{}" }).catch(() => {}); }
      if (tardiasModos.includes(modo)) { await new Promise((r) => setTimeout(r, 7500)); return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: "{}" }).catch(() => {}); }
      if (modo === "tardeRechazo" || modo === "rechazoVuelta") { await new Promise((r) => setTimeout(r, 7500)); return route.abort("failed").catch(() => {}); }
      const cors = { "access-control-allow-origin": "*" };
      return route.fulfill({ status: modo === "500" || modo === "sinWaLead500" ? 500 : 200, headers: cors, contentType: "application/json", body: "{}" });
    }
    if (u.hostname === "wa.me") { tWa = Date.now(); waUrl = u.href; return route.fulfill({ status: 204 }); }
    if (u.pathname === "/__umami") { umami.push([u.searchParams.get("n"), JSON.parse(u.searchParams.get("p"))]); return route.fulfill({ status: 204 }); }
    if (u.pathname === "/__fk") { keepalives.push(u.searchParams.get("k")); return route.fulfill({ status: 204 }); }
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
    if (modo === "sur") await f.locator('[name="name"]').evaluate((el, n) => { el.value = n + "\uD800"; }, NOMBRE);
    const t0 = Date.now();
    const reabrir = async () => {
      await page.locator('[data-action="cancel"]').click();
      await page.locator(".booking-slot").nth(1).click({ force: true, timeout: 2000 }).catch(() => {});
    };
    const reabrirEnCurso = async () => {
      const out = [];
      await page.waitForTimeout(500);
      await reabrir();
      const abierto = await page.evaluate(() => document.querySelector('[data-bind="modal"]').open);
      if (abierto) out.push("reservas reabrirEnCurso: con un envío en curso se abrió otro hueco (la respuesta de A sacaría de B por sorpresa)");
      while (!tWa && Date.now() - t0 < 9000) await page.waitForTimeout(100);
      if (!tWa) out.push("reservas reabrirEnCurso: no hubo navegación a wa.me");
      if (posts !== 1) out.push(`reservas reabrirEnCurso: POSTs ${posts} (se esperaba 1)`);
      if (errores.length) out.push(`errores de JS: ${errores.join(" | ")}`);
      return out;
    };
    const redCancelar = async () => {
      const out = [];
      await page.waitForTimeout(500);
      await reabrir();
      await page.waitForTimeout(2500 - 500);
      if (avisos.length !== 1) out.push(`reservas redCancelar: avisos al Worker ${avisos.length} (se esperaba 1: A cayó por red)`);
      const feC = umami.filter(([n]) => n === "form_email_failed").length;
      if (feC !== 1) out.push(`reservas redCancelar: form_email_failed emitido ${feC} veces (se esperaba 1)`);
      if (errores.length) out.push(`errores de JS: ${errores.join(" | ")}`);
      return out;
    };
    await f.evaluate((el) => { el.requestSubmit(); el.requestSubmit(); });
    if (modo === "vis") {
      await page.waitForTimeout(2000);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await f.evaluate((el) => el.requestSubmit());
    }
    if (modo === "reabrirEnCurso") return fallos.concat(await reabrirEnCurso());
    if (modo === "redCancelar") return fallos.concat(await redCancelar());
    while (!tWa && Date.now() - t0 < 9000) await page.waitForTimeout(100);
    if (!tWa) { fallos.push(`reservas ${modo}: no hubo navegación a wa.me (POSTs a Formspree: ${posts}, errores JS: ${errores.join(" / ") || "ninguno"})`); return fallos; }
    const dt = tWa - t0;
    if (["200", "500", "red", "sur", "volver", "pageshow", "sinWaLead500"].includes(modo) && dt > 3000) fallos.push(`reservas ${modo}: redirigió a los ${dt} ms (> 3 s)`);
    if (["colgado", "vis", "tardeRechazo", "rechazoVuelta", "tardeOk", "otroHueco", "otroHuecoB500", "volverReenviar", "tarde500ConB"].includes(modo) && (dt < 4500 || dt > 6500)) fallos.push(`reservas ${modo}: redirigió a los ${dt} ms (se esperaba ~5 s)`);
    await page.waitForTimeout(400);

    if (modo === "volverReenviar" || modo === "tarde500ConB") {
      // Tras redirigir y volver, se reenvía en el mismo diálogo (B). volverReenviar: el OK viejo de A no da éxito sobre B (500).
      // tarde500ConB: el 500 tardío de A sí avisa (una vez) aunque B ya esté enviado y OK.
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await f.evaluate((el) => el.requestSubmit());
      await page.waitForTimeout(Math.max(0, 9500 - (Date.now() - t0)));
      const fin = await page.evaluate(() => ({ exito: !document.querySelector('[data-bind="success"]').hidden, form: !document.querySelector('[data-bind="form"]').hidden }));
      if (posts !== 2) fallos.push(`reservas ${modo}: POSTs ${posts} (se esperaban 2: A y B)`);
      if (modo === "volverReenviar" && (fin.exito || !fin.form)) fallos.push(`reservas volverReenviar: el OK viejo de A mostró éxito sobre B (${JSON.stringify(fin)})`);
      if (modo === "tarde500ConB") {
        if (!fin.exito) fallos.push(`reservas tarde500ConB: B salió bien y debía mostrar el éxito (${JSON.stringify(fin)})`);
        if (avisos.length !== 1) fallos.push(`reservas tarde500ConB: avisos al Worker ${avisos.length} (se esperaba 1: el 500 tardío de A)`);
        const feZ = umami.filter(([n]) => n === "form_email_failed").length;
        if (feZ !== 1) fallos.push(`reservas tarde500ConB: form_email_failed emitido ${feZ} veces (se esperaba 1)`);
      } else if (avisos.length !== 1) fallos.push(`reservas volverReenviar: avisos al Worker ${avisos.length} (se esperaba 1: el 500 de B)`);
      if (errores.length) fallos.push(`errores de JS: ${errores.join(" | ")}`);
      return fallos;
    }
    if (["tardeOk", "otroHueco", "otroHuecoB500", "rechazoVuelta"].includes(modo)) {
      // Tras redirigir (wa.me 204, pestaña viva) A responde tarde: OK sin nada nuevo abierto sí muestra éxito; con otro hueco
      // abierto (B), ni éxito ni ocultar el formulario de B; un rechazo de A tras volver no emite aviso ni evento.
      const lee = () => page.evaluate(() => ({ exito: !document.querySelector('[data-bind="success"]').hidden, form: !document.querySelector('[data-bind="form"]').hidden }));
      if (modo === "otroHueco" || modo === "rechazoVuelta") await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // otroHuecoB500 no: abrir otro hueco tras redirigir ya rehabilita
      if (modo === "otroHueco" || modo === "otroHuecoB500") {
        await page.locator('[data-action="cancel"]').click();
        await page.locator(".booking-slot").nth(1).click();
        await f.locator('[name="name"]').fill(NOMBRE + "B");
        await f.locator('[name="phone"]').fill(TEL);
        await f.locator('select[name="treatment"]').selectOption({ index: 1 });
        if (modo === "otroHuecoB500") await f.evaluate((el) => el.requestSubmit());
      }
      await page.waitForTimeout(Math.max(0, 9500 - (Date.now() - t0)));
      const fin = await lee();
      if (modo === "tardeOk" && !(fin.exito && !fin.form)) fallos.push(`reservas tardeOk: el OK tardío sin nada nuevo abierto debía mostrar el éxito (${JSON.stringify(fin)})`);
      if (modo !== "tardeOk" && (fin.exito || !fin.form)) fallos.push(`reservas ${modo}: la respuesta vieja tocó el formulario nuevo o mostró éxito (${JSON.stringify(fin)})`);
      const espAv = modo === "otroHuecoB500" ? 1 : 0; // solo el fallo real de B
      if (avisos.length !== espAv) fallos.push(`reservas ${modo}: avisos al Worker ${avisos.length} (se esperaba ${espAv})`);
      const feX = umami.filter(([n]) => n === "form_email_failed").length;
      if (feX !== espAv) fallos.push(`reservas ${modo}: form_email_failed emitido ${feX} veces (se esperaba ${espAv})`);
      if (errores.length) fallos.push(`errores de JS: ${errores.join(" | ")}`);
      return fallos;
    }

    const est = await page.evaluate(() => {
      const ok = document.querySelector('[data-bind="success"]'), fo = document.querySelector('[data-bind="form"]');
      return { exito: !ok.hidden, form: !fo.hidden, foco: document.activeElement === ok, rol: ok.getAttribute("role"), tab: ok.getAttribute("tabindex") };
    });
    if (modo === "200") {
      if (!est.exito || est.form) fallos.push(`reservas 200: debía mostrarse el éxito y ocultarse el formulario (${JSON.stringify(est)})`);
      if (!est.foco) fallos.push("reservas 200: el foco no llegó al bloque de éxito");
      if (est.rol !== "status" || est.tab !== "-1") fallos.push(`reservas: el bloque de éxito sin role=status y tabindex=-1 (${est.rol}, ${est.tab})`);
    } else if (["500", "red", "colgado", "vis", "tardeRechazo", "sinWaLead500"].includes(modo)) {
      if (est.exito || !est.form) fallos.push(`reservas ${modo}: sin respuesta OK no debe mostrarse el éxito ni ocultarse el formulario (${JSON.stringify(est)})`);
    }

    if (modo === "volver" || modo === "pageshow") {
      // Con la pestaña viva, al volver (visibilidad o bfcache) el botón se rehabilita y se puede reservar de nuevo.
      if (modo === "pageshow") {
        // pageshow sin persisted (carga normal) no es volver: el botón sigue bloqueado
        await page.evaluate(() => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false })));
        if (!(await f.locator('button[type="submit"]').evaluate((b) => b.disabled))) fallos.push("reservas pageshow: un pageshow sin persisted rehabilitó el botón");
      }
      await page.evaluate((m) => {
        if (m === "volver") document.dispatchEvent(new Event("visibilitychange"));
        else window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
      }, modo);
      const dis = await f.locator('button[type="submit"]').evaluate((b) => b.disabled);
      if (dis) fallos.push(`reservas ${modo}: el botón sigue deshabilitado al volver`);
      await f.evaluate((el) => el.requestSubmit());
      await page.waitForTimeout(400);
      if (posts !== 2) fallos.push(`reservas ${modo}: tras volver se esperaba poder reenviar (POSTs ${posts}, se esperaban 2)`);
    } else {
      if (posts !== 1) fallos.push(`reservas: POSTs a Formspree ${posts} (se esperaba 1; doble envío)`);
    }
    if (modo === "tardeRechazo") await page.waitForTimeout(Math.max(0, 9500 - (Date.now() - t0)));
    else await page.waitForTimeout(300);
    if (!keepalives.length || keepalives.some((k) => k !== "true")) fallos.push(`reservas ${modo}: el fetch a Formspree sin keepalive:true (${JSON.stringify(keepalives)})`);
    if (!decodeURIComponent(new URL(waUrl).searchParams.get("text") || "").includes(NOMBRE)) fallos.push("reservas: el mensaje no lleva el nombre");
    const feR = umami.filter(([n]) => n === "form_email_failed");
    const espR = ["500", "red", "sinWaLead500"].includes(modo) ? 1 : 0;
    const espEvento = espR;
    if (feR.length !== espEvento) fallos.push(`reservas ${modo}: form_email_failed emitido ${feR.length} veces (se esperaba ${espEvento})`);
    else if (feR[0] && feR[0][1]?.location !== "form-booking") fallos.push(`reservas: form_email_failed con location ${JSON.stringify(feR[0][1])}`);
    if (avisos.length !== espR) fallos.push(`reservas ${modo}: avisos al Worker ${avisos.length} (se esperaba ${espR})`);
    else if (espR) {
      if (avisos[0].body !== '{"formulario":"booking"}') fallos.push(`reservas: aviso con cuerpo ${avisos[0].body}`);
      if (!/^text\/plain/i.test(avisos[0].ct)) fallos.push(`reservas: el aviso va como "${avisos[0].ct}" (debe ser text/plain)`);
    }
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
    if (lang.code === "es" && f.id === "contact") {
      for (const modo of ["email", "consent"]) tareas.push({ nombre: `es/contact/${modo}`, run: () => caso(browser, base, lang, f, modo) });
    }
    if (lang.code === "es") {
      for (const [modo, nombre] of [["BU", "BU-sin-umami"], ["BF", "BF-sin-sendbeacon"], ["W", "W-cambio-de-pestana"], ["R", "R-rechazo-tardio"], ["RV", "RV-rechazo-tras-volver"], ["VB", "VB-ok-viejo-con-B"], ["VF", "VF-500-tardio-con-B"], ["emoji", "emoji"],  ["sur", "surrogate"], ["L", "L-lento"], ["T", "T-tardio"], ["V", "V-vuelta"], ["doble", "doble"], ["grande", "grande"], ["espacios", "espacios"]]) {
        tareas.push({ nombre: `es/${f.id}/${nombre}`, run: () => caso(browser, base, lang, f, modo) });
      }
    }
  }
}

for (const m of ["200", "500", "red", "colgado", "vis", "volver", "pageshow", "tardeRechazo", "rechazoVuelta", "tardeOk", "otroHueco", "otroHuecoB500", "volverReenviar", "tarde500ConB", "redCancelar", "reabrirEnCurso", "sinWaLead500", "sur"]) tareas.push({ nombre: `es/reservas/${m}`, run: () => casoReservas(browser, base, m) });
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
