/**
 * ¿Sirve el candidato (p. ej. el Worker de static assets) lo mismo que la referencia (anylopez.com en Hostalia)?
 *
 * Inventario: cada fichero de _site (salvo _headers, _redirects, .htaccess, .assetsignore y 404.html, que va en los
 * casos especiales), con cada index.html como URL con barra final. Exige que _site exista y que cada <loc> de
 * sitemap.xml esté en el inventario.
 * Por URL, en los dos lados: estado 200, tipo de content-type (con equivalencias acotadas) y cuerpo contra el fichero
 * de _site (byte a byte; el HTML tras deshacer solo la ofuscación de correo de Cloudflare, en los dos lados).
 * robots.txt solo se compara en el candidato (Cloudflare puede anteponer un bloque en la referencia).
 * En el candidato, además, las seis cabeceras de seguridad con su valor exacto (CSP desde src/_data/csp.js) y el
 * Cache-Control esperado por extensión (el resto, el de Cloudflare por defecto: sin concatenaciones).
 * Casos especiales (redirecciones y 404) con el valor esperado en el candidato escrito a mano en ESPERADOS.
 * Un cuerpo «One moment, please» / «being verified», o un HTML sin el <meta http-equiv="Content-Security-Policy">,
 * es un fallo aparte en cualquiera de los dos lados (en los casos especiales, solo en el candidato).
 * Un fetch que falla (red, timeout) es un fallo, tras un reintento. Concurrencia 4, solo GET.
 *
 * No detecta: el correo (MX, SPF, buzones), bloqueos por IP o por país, ficheros de Hostalia que no estén en _site
 * (restos de WordPress, subidas a mano), cómo se ve en un navegador, ni las reglas de zona de Cloudflare (la CSP de
 * HTML en producción, redirecciones de www): contra `wrangler dev` las cabeceras salen de _headers, no de la zona.
 *
 * Uso: node scripts/compare-live.mjs <referencia> <candidato>   (p. ej. https://anylopez.com http://localhost:8787)
 */
import { createRequire } from "node:module";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, relative, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const csp = createRequire(import.meta.url)("../src/_data/csp.js");
const SITE = fileURLToPath(new URL("../_site", import.meta.url));
const [REF, CAND] = process.argv.slice(2).map((b) => b?.replace(/\/+$/, ""));
const CONCURRENCIA = 4;
const TIMEOUT = 30000;

if (!REF || !CAND) {
  console.error("Uso: node scripts/compare-live.mjs <referencia> <candidato>");
  process.exit(2);
}
if (!existsSync(SITE) || !statSync(SITE).isDirectory()) {
  console.error("compare-live: no existe _site; ejecuta npm run build antes");
  process.exit(2);
}

const NO_SERVIDOS = new Set(["_headers", "_redirects", ".htaccess", ".assetsignore"]);

const SEGURIDAD = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
  "permissions-policy": "geolocation=(), microphone=(), camera=()",
  "strict-transport-security": "max-age=31536000",
  "content-security-policy": csp,
};

const CACHE_POR_EXT = {
  ".css": "public, max-age=2592000",
  ".js": "public, max-age=2592000",
  ".webp": "public, max-age=15552000",
  ".png": "public, max-age=15552000",
  ".jpg": "public, max-age=15552000",
  ".jpeg": "public, max-age=15552000",
  ".woff2": "public, max-age=31536000",
};
const CACHE_HUELLA = "public, max-age=60";
const CACHE_DEFECTO = "public, max-age=0, must-revalidate";

// Hostalia (Apache) y Cloudflare nombran distinto el mismo tipo; solo estas parejas, no un «cualquier cosa vale».
const EQUIVALENTES = {
  "application/javascript": "text/javascript",
  "application/x-javascript": "text/javascript",
  "text/xml": "application/xml",
};

const ESPERADOS = [
  { ruta: "/es", estado: 301, location: "/" },
  { ruta: "/es/", estado: 301, location: "/" },
  { ruta: "/about", estado: 307, location: "/about/" },
  { ruta: "/about/index.html", estado: 307, location: "/about/" },
  { ruta: "/404.html", estado: 307, location: "/404" },
  ...["/no-existe-xyz/", "/en/no-existe-xyz", "/.env", "/.git/config", "/.htaccess", "/.assetsignore",
    "/_headers", "/_redirects", "/wp-login.php", "/images/"].map((ruta) => ({ ruta, estado: 404, cuerpo404: true })),
];

function listar(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listar(join(dir, e.name)) : [join(dir, e.name)]);
}

function inventario() {
  const mapa = new Map();
  for (const f of listar(SITE)) {
    const rel = relative(SITE, f).split(sep).join("/");
    if (NO_SERVIDOS.has(rel) || rel === "404.html") continue;
    const ruta = "/" + rel.replace(/(^|\/)index\.html$/, "$1");
    mapa.set(encodeURI(ruta), f);
  }
  return mapa;
}

function sinOfuscar(html) {
  const decodificar = (hex) => {
    const clave = parseInt(hex.slice(0, 2), 16);
    const bytes = [];
    for (let i = 2; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16) ^ clave);
    return Buffer.from(bytes).toString("utf8");
  };
  return html
    .replace(/<script data-cfasync="false" src="\/cdn-cgi\/scripts\/[0-9a-f]+\/cloudflare-static\/email-decode\.min\.js"><\/script>/g, "")
    .replace(/<a href="\/cdn-cgi\/l\/email-protection#([0-9a-f]+)"/g, (_, h) => `<a href="mailto:${decodificar(h)}"`)
    .replace(/<span class="__cf_email__" data-cfemail="([0-9a-f]+)">\[email&#160;protected\]<\/span>/g, (_, h) => decodificar(h))
    .replace(/<a href="\/cdn-cgi\/l\/email-protection" class="__cf_email__" data-cfemail="([0-9a-f]+)">\[email&#160;protected\]<\/a>/g, (_, h) => decodificar(h));
}

function tipo(r) {
  const t = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return EQUIVALENTES[t] ?? t;
}

async function pedir(base, ruta) {
  let ultimo;
  for (let intento = 0; intento < 2; intento++) {
    try {
      const r = await fetch(base + ruta, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT) });
      return { r, cuerpo: Buffer.from(await r.arrayBuffer()) };
    } catch (e) {
      ultimo = e;
    }
  }
  throw new Error(`no responde: ${ultimo.message}${ultimo.cause ? ` (${ultimo.cause.code ?? ultimo.cause.message})` : ""}`);
}

function esHtml(r, cuerpo) {
  return tipo(r) === "text/html" || /^\s*<(!doctype html|html)/i.test(cuerpo.subarray(0, 200).toString("utf8"));
}

function interstitial(r, cuerpo) {
  if (!esHtml(r, cuerpo)) return null;
  const texto = cuerpo.toString("utf8");
  if (/One moment, please|being verified/i.test(texto)) return "página intermedia de verificación (Cloudflare), no la web";
  if (!texto.includes('<meta http-equiv="Content-Security-Policy"')) return 'HTML sin <meta http-equiv="Content-Security-Policy">: no es una página de la web';
  return null;
}

function primeraDiferencia(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

function describirDiferencia(vista, esperado) {
  const i = primeraDiferencia(vista, esperado);
  if (vista.includes(0) || esperado.includes(0)) {
    return `${vista.length} B frente a ${esperado.length} B, primera diferencia en el byte ${i} (binario)`;
  }
  const linea = (buf) => {
    const ini = buf.lastIndexOf(10, i - 1) + 1;
    let fin = buf.indexOf(10, i);
    if (fin < 0) fin = buf.length;
    return buf.subarray(ini, Math.min(fin, ini + 160)).toString("utf8");
  };
  return `${vista.length} B frente a ${esperado.length} B, primera diferencia en el byte ${i}: «${linea(vista)}» frente a «${linea(esperado)}»`;
}

function cacheEsperado(ruta) {
  if (ruta === "/catalogo-huella.json") return CACHE_HUELLA;
  return CACHE_POR_EXT[extname(ruta.split("?")[0]).toLowerCase()] ?? CACHE_DEFECTO;
}

async function comprobarUrl(ruta, fichero) {
  const fallos = [];
  const esperado = readFileSync(fichero);
  const html = ruta.endsWith("/");
  const lados = [["ref", REF], ["cand", CAND]];
  const vistos = {};
  for (const [lado, base] of lados) {
    try {
      vistos[lado] = await pedir(base, ruta);
    } catch (e) {
      fallos.push(`[${lado}] ${e.message}`);
    }
  }
  for (const [lado, v] of Object.entries(vistos)) {
    const { r, cuerpo } = v;
    if (r.status !== 200) {
      fallos.push(`[${lado}] estado ${r.status}, se esperaba 200`);
      continue;
    }
    const inter = interstitial(r, cuerpo);
    if (inter) {
      fallos.push(`[${lado}] ${inter}`);
      continue;
    }
    if (ruta === "/robots.txt" && lado === "ref") continue;
    const visto = html ? Buffer.from(sinOfuscar(cuerpo.toString("utf8"))) : cuerpo;
    const ref = html ? Buffer.from(sinOfuscar(esperado.toString("utf8"))) : esperado;
    if (!visto.equals(ref)) fallos.push(`[${lado}] cuerpo distinto de _site: ${describirDiferencia(visto, ref)}`);
  }
  if (vistos.ref && vistos.cand && vistos.ref.r.status === 200 && vistos.cand.r.status === 200) {
    const [tr, tc] = [tipo(vistos.ref.r), tipo(vistos.cand.r)];
    if (tr !== tc) fallos.push(`content-type distinto: ref ${tr}, cand ${tc}`);
  }
  if (vistos.cand) {
    const h = vistos.cand.r.headers;
    for (const [nombre, valor] of Object.entries(SEGURIDAD)) {
      const visto = h.get(nombre);
      if (visto !== valor) fallos.push(`[cand] ${nombre}: ${visto ?? "no hay"} (esperado ${valor})`);
    }
    const cache = h.get("cache-control");
    const exp = cacheEsperado(ruta);
    if (cache !== exp) fallos.push(`[cand] cache-control: ${cache ?? "no hay"} (esperado ${exp})`);
  }
  return fallos;
}

async function comprobarEspecial({ ruta, estado, location, cuerpo404 }) {
  const fallos = [];
  let v;
  try {
    v = await pedir(CAND, ruta);
  } catch (e) {
    return [`[cand] ${e.message}`];
  }
  const { r, cuerpo } = v;
  if (r.status !== estado) fallos.push(`[cand] estado ${r.status}, se esperaba ${estado}`);
  if (location) {
    const visto = r.headers.get("location");
    const ruta2 = visto ? new URL(visto, CAND).pathname : null;
    if (ruta2 !== location) fallos.push(`[cand] location ${visto ?? "no hay"}, se esperaba ${location}`);
  }
  if (cuerpo404) {
    const inter = interstitial(r, cuerpo);
    if (inter) fallos.push(`[cand] ${inter}`);
    else if (!cuerpo.equals(readFileSync(join(SITE, "404.html")))) {
      fallos.push(`[cand] el cuerpo no es _site/404.html: ${describirDiferencia(cuerpo, readFileSync(join(SITE, "404.html")))}`);
    }
  }
  return fallos;
}

async function enParalelo(tareas) {
  const resultados = new Array(tareas.length);
  let siguiente = 0;
  await Promise.all(Array.from({ length: CONCURRENCIA }, async () => {
    while (siguiente < tareas.length) {
      const i = siguiente++;
      resultados[i] = await tareas[i]();
    }
  }));
  return resultados;
}

const inv = inventario();
const diferencias = [];

const sitemap = readFileSync(join(SITE, "sitemap.xml"), "utf8");
const locs = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
if (!locs.length) diferencias.push("sitemap.xml: no tiene ningún <loc>");
for (const loc of locs) {
  const ruta = new URL(loc).pathname;
  if (!inv.has(encodeURI(decodeURI(ruta)))) diferencias.push(`sitemap.xml: ${loc} no está en el inventario de _site`);
}

const entradas = [...inv];
const resUrls = await enParalelo(entradas.map(([ruta, f]) => () => comprobarUrl(ruta, f)));
resUrls.forEach((fallos, i) => fallos.forEach((f) => diferencias.push(`${entradas[i][0]}  ${f}`)));
const resEsp = await enParalelo(ESPERADOS.map((e) => () => comprobarEspecial(e)));
resEsp.forEach((fallos, i) => fallos.forEach((f) => diferencias.push(`${ESPERADOS[i].ruta}  ${f}`)));

const resumen = `${entradas.length} URLs del inventario, ${ESPERADOS.length} casos especiales, ${locs.length} <loc> del sitemap`;
if (diferencias.length) {
  console.error(`compare-live: FALLA (ref ${REF}, cand ${CAND})\n- ${diferencias.join("\n- ")}`);
  const conFallo = new Set(diferencias.map((d) => d.split("  ")[0])).size;
  console.error(`\nResumen: ${resumen}; ${diferencias.length} diferencias en ${conFallo} rutas`);
  process.exit(1);
}
console.log(`compare-live: OK (ref ${REF}, cand ${CAND}): ${resumen}, 0 diferencias`);
