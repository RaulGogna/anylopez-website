/**
 * ¿Sirve el candidato (p. ej. el Worker de static assets) lo mismo que la referencia (anylopez.com en Hostalia)?
 *
 * Inventario: cada fichero de _site (salvo _headers, _redirects, .htaccess, .assetsignore y 404.html, que va en los
 * casos especiales), con cada index.html como URL con barra final. Exige que _site exista y tenga ficheros en css/,
 * js/, images/ y assets/, los ficheros de ESENCIALES, que cada <loc> de sitemap.xml esté en el inventario y que todo
 * src/href/srcset/url() local, o https://anylopez.com, de los HTML y CSS de _site apunte a algo del inventario.
 * Por URL, en los dos lados: estado 200, tipo de content-type (con equivalencias acotadas) y cuerpo contra el fichero
 * de _site (byte a byte; el HTML tras deshacer solo la ofuscación de correo de Cloudflare, exigiendo entre 1 y tantos
 * scripts email-decode como correos ofuscados (Cloudflare pone uno por correo, hasta 2 en la home) y ninguno si no hay
 * correo; sitemap.xml tras igualar solo los <lastmod>AAAA-MM-DD</lastmod>).
 * robots.txt solo se compara en el candidato, que puede traer delante el bloque «# BEGIN Cloudflare Managed content» …
 * «# END Cloudflare Managed Content» (aviso con el número de Disallow; fallo si cierra la web a un agente de BUSCADORES).
 * En el candidato, además: el content-type de TIPO_POR_EXT, las seis cabeceras de seguridad con su valor exacto (CSP desde src/_data/csp.js), el
 * Cache-Control esperado por extensión (el resto, el de Cloudflare por defecto: sin concatenaciones), charset utf-8
 * si lo hay en text/*, y que no aparezcan x-robots-tag, set-cookie, refresh ni link. Si el candidato es *.workers.dev,
 * x-robots-tag: noindex es obligatorio (en el inventario y en los 404; las redirecciones no pasan por _headers).
 * Casos especiales (redirecciones y 404) con el valor esperado en el candidato escrito a mano en ESPERADOS: estado,
 * URL completa de Location (origen, ruta, query y hash) y, en los 404, text/html, cabeceras de seguridad y el cuerpo
 * de _site/404.html. En los 404 de .css/.webp/.woff2, un Cache-Control con max-age > 14400 es fallo si el candidato es
 * anylopez.com (lo arregla una regla de zona) y solo aviso en otros hosts.
 * Un cuerpo «One moment, please» / «being verified», o un HTML sin el <meta http-equiv="Content-Security-Policy">,
 * es un fallo aparte en cualquiera de los dos lados (en los casos especiales, solo en el candidato).
 * Un fetch que falla (red, timeout) es un fallo, tras un reintento. Concurrencia 4, solo GET.
 *
 * No detecta: assets que solo carga el JS o que nadie enlaza y faltan en _site; el correo (MX, SPF, buzones), bloqueos por IP o por país, ficheros de Hostalia que no estén en _site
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

const HOST_CAND = new URL(CAND).hostname;
const CAND_ES_PRODUCCION = HOST_CAND === "anylopez.com";
const CAND_ES_WORKERS_DEV = HOST_CAND.endsWith(".workers.dev");

const NO_SERVIDOS = new Set(["_headers", "_redirects", ".htaccess", ".assetsignore"]);
const ESENCIALES = ["/", "/robots.txt", "/sitemap.xml", "/llms.txt", "/BingSiteAuth.xml", "/catalogo-huella.json"];
const CARPETAS_OBLIGATORIAS = ["css", "js", "images", "assets"];
const CABECERAS_PROHIBIDAS = ["x-robots-tag", "set-cookie", "refresh", "link"];
const MAX_AGE_404 = 14400;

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

const TIPO_POR_EXT = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".xml": "application/xml",
  ".txt": "text/plain",
  ".mp4": "video/mp4",
};

const BUSCADORES = new Set(["*", "googlebot", "googlebot-image", "googlebot-video", "googlebot-news", "storebot-google", "bingbot", "msnbot", "applebot", "duckduckbot"]);

const BLOQUE_INICIO = "# BEGIN Cloudflare Managed content";
const BLOQUE_FIN = "# END Cloudflare Managed Content";

const ESPERADOS = [
  { ruta: "/es", estado: 301, location: "/" },
  { ruta: "/es/", estado: 301, location: "/" },
  { ruta: "/es/?utm_source=x", estado: 301, location: "/?utm_source=x" },
  { ruta: "/about", estado: 307, location: "/about/" },
  { ruta: "/about?utm_source=x", estado: 307, location: "/about/?utm_source=x" },
  { ruta: "/about/index.html", estado: 307, location: "/about/" },
  { ruta: "/404.html", estado: 307, location: "/404" },
  ...["/no-existe-xyz/", "/en/no-existe-xyz", "/.env", "/.git/config", "/.htaccess", "/.assetsignore",
    "/_headers", "/_redirects", "/wp-login.php", "/images/"].map((ruta) => ({ ruta, estado: 404, cuerpo404: true })),
  ...["/no-existe.css", "/images/no-existe.webp", "/assets/fonts/no-existe.woff2"]
    .map((ruta) => ({ ruta, estado: 404, cuerpo404: true, cache404: true })),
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

function enlacesLocales(html) {
  const salida = [];
  for (const m of html.matchAll(/\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const valor = (m[1] ?? m[2]).trim();
    if (!valor || valor.startsWith("#") || valor.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(valor)) continue;
    salida.push(valor);
  }
  for (const m of html.matchAll(/\s(?:image)?srcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    for (const trozo of (m[1] ?? m[2]).split(",")) {
      const valor = trozo.trim().split(/\s+/)[0];
      if (valor && !valor.startsWith("//") && !/^[a-z][a-z0-9+.-]*:/i.test(valor)) salida.push(valor);
    }
  }
  // og:image y JSON-LD usan URL absolutas. /404.html es el canonical de la página de error, que no está en el inventario.
  for (const m of html.matchAll(/https:\/\/anylopez\.com(\/[^"'\s<>)\\&?#]*)/g)) {
    if (m[1] !== "/404.html") salida.push(m[1]);
  }
  return [...salida, ...enlacesCss(html)];
}

function enlacesCss(css) {
  return [...css.matchAll(/url\(\s*(?:&quot;|["'])?([^"')&#][^"')&]*)/gi)]
    .map((m) => m[1].trim())
    .filter((v) => v && !v.startsWith("//") && !v.startsWith("%23") && !/^[a-z][a-z0-9+.-]*:/i.test(v));
}

function enlacesRotos(inv) {
  const rotos = new Map();
  for (const f of listar(SITE).filter((x) => /\.(html|css)$/.test(x))) {
    const rel = relative(SITE, f).split(sep).join("/");
    const pagina = "/" + rel.replace(/(^|\/)index\.html$/, "$1");
    const fuente = readFileSync(f, "utf8");
    for (const valor of f.endsWith(".css") ? enlacesCss(fuente) : enlacesLocales(fuente)) {
      let destino;
      try {
        destino = new URL(valor, `http://x${pagina}`);
      } catch {
        rotos.set(valor, [...(rotos.get(valor) ?? []), pagina]);
        continue;
      }
      const ruta = destino.pathname;
      if (valor.startsWith("?")) continue;
      let decodificada = ruta;
      try { decodificada = encodeURI(decodeURI(ruta)); } catch { /* ruta mal codificada: se busca tal cual */ }
      const existe = inv.has(ruta) || inv.has(decodificada) || (!ruta.endsWith("/") && inv.has(ruta + "/"));
      if (!existe) rotos.set(ruta, [...(rotos.get(ruta) ?? []), pagina]);
    }
  }
  return rotos;
}

function decodificarCorreo(hex) {
  const clave = parseInt(hex.slice(0, 2), 16);
  const bytes = [];
  for (let i = 2; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16) ^ clave);
  return Buffer.from(bytes).toString("utf8");
}

const SCRIPT_EMAIL_DECODE = /<script data-cfasync="false" src="\/cdn-cgi\/scripts\/[0-9a-f]+\/cloudflare-static\/email-decode\.min\.js"><\/script>/g;

function sinOfuscar(html) {
  const cuenta = { href: 0, span: 0, suelto: 0 };
  const contar = (clave, f) => (...a) => { cuenta[clave]++; return f(...a); };
  const scripts = (html.match(SCRIPT_EMAIL_DECODE) ?? []).length;
  const texto = html
    .replace(SCRIPT_EMAIL_DECODE, "")
    .replace(/<a href="\/cdn-cgi\/l\/email-protection#([0-9a-f]+)"/g, contar("href", (_, h) => `<a href="mailto:${decodificarCorreo(h)}"`))
    .replace(/<span class="__cf_email__" data-cfemail="([0-9a-f]+)">\[email&#160;protected\]<\/span>/g, contar("span", (_, h) => decodificarCorreo(h)))
    .replace(/<a href="\/cdn-cgi\/l\/email-protection" class="__cf_email__" data-cfemail="([0-9a-f]+)">\[email&#160;protected\]<\/a>/g, contar("suelto", (_, h) => decodificarCorreo(h)));
  const correos = Math.max(cuenta.href, cuenta.span) + cuenta.suelto;
  let fallo = null;
  if (correos && (scripts < 1 || scripts > correos)) fallo = `hay ${correos} correos ofuscados y ${scripts} scripts email-decode (Cloudflare pone uno por correo como máximo, y al menos uno)`;
  else if (!correos && scripts) fallo = `hay ${scripts} scripts email-decode sin ningún correo ofuscado`;
  return { texto, fallo };
}

function sitemapSinFechas(xml) {
  return xml.replace(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/g, "<lastmod>FECHA</lastmod>");
}

function tipo(respuesta) {
  const t = (respuesta.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return EQUIVALENTES[t] ?? t;
}

async function pedir(base, ruta) {
  let ultimo;
  for (let intento = 0; intento < 2; intento++) {
    try {
      const respuesta = await fetch(base + ruta, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT) });
      return { respuesta, cuerpo: Buffer.from(await respuesta.arrayBuffer()) };
    } catch (e) {
      ultimo = e;
    }
  }
  throw new Error(`no responde: ${ultimo.message}${ultimo.cause ? ` (${ultimo.cause.code ?? ultimo.cause.message})` : ""}`);
}

function esHtml(respuesta, cuerpo) {
  return tipo(respuesta) === "text/html" || /^\s*<(!doctype html|html)/i.test(cuerpo.subarray(0, 200).toString("utf8"));
}

function motivoIntersticial(respuesta, cuerpo) {
  if (!esHtml(respuesta, cuerpo)) return null;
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

function describirDiferencia(servido, esperado) {
  const i = primeraDiferencia(servido, esperado);
  if (servido.includes(0) || esperado.includes(0)) {
    return `${servido.length} B frente a ${esperado.length} B, primera diferencia en el byte ${i} (binario)`;
  }
  const linea = (buf) => {
    const ini = buf.lastIndexOf(10, i - 1) + 1;
    let fin = buf.indexOf(10, i);
    if (fin < 0) fin = buf.length;
    return buf.subarray(ini, Math.min(fin, ini + 160)).toString("utf8");
  };
  return `${servido.length} B frente a ${esperado.length} B, primera diferencia en el byte ${i}: «${linea(servido)}» frente a «${linea(esperado)}»`;
}

function cacheEsperado(ruta) {
  if (ruta === "/catalogo-huella.json") return CACHE_HUELLA;
  return CACHE_POR_EXT[extname(ruta.split("?")[0]).toLowerCase()] ?? CACHE_DEFECTO;
}

function cabecerasSeguridad(cabeceras) {
  const fallos = [];
  for (const [nombre, valor] of Object.entries(SEGURIDAD)) {
    const servido = cabeceras.get(nombre);
    if (servido !== valor) fallos.push(`${nombre}: ${servido ?? "no hay"} (esperado ${valor})`);
  }
  return fallos;
}

function cabecerasDeMas(respuesta, { exigeNoindex }) {
  const fallos = [];
  const cabeceras = respuesta.headers;
  for (const nombre of CABECERAS_PROHIBIDAS) {
    const valor = cabeceras.get(nombre);
    if (valor === null) continue;
    if (nombre === "x-robots-tag" && CAND_ES_WORKERS_DEV && valor === "noindex") continue;
    fallos.push(`cabecera que no debe salir, ${nombre}: ${valor}`);
  }
  if (exigeNoindex && CAND_ES_WORKERS_DEV && cabeceras.get("x-robots-tag") !== "noindex") {
    fallos.push("x-robots-tag: noindex es obligatorio en workers.dev y no hay");
  }
  const contentType = cabeceras.get("content-type") ?? "";
  const charset = /^text\/[^;]+;.*charset=([^;\s]+)/i.exec(contentType)?.[1];
  if (charset && charset.replace(/"/g, "").toLowerCase() !== "utf-8") fallos.push(`charset ${charset} (debe ser utf-8): ${contentType}`);
  return fallos;
}

function compararRobots(cuerpo, esperado) {
  if (cuerpo.equals(esperado)) return { fallo: null, aviso: null };
  if (cuerpo.length < esperado.length || !cuerpo.subarray(cuerpo.length - esperado.length).equals(esperado)) {
    return { fallo: `cuerpo distinto de _site: ${describirDiferencia(cuerpo, esperado)}`, aviso: null };
  }
  const delante = cuerpo.subarray(0, cuerpo.length - esperado.length).toString("utf8").split(/\r?\n/);
  let dentro = false;
  let bloques = 0;
  let disallow = 0;
  let agentes = [];
  let enAgentes = false;
  for (const linea of delante) {
    if (dentro) {
      if (linea.trim() === BLOQUE_FIN) {
        dentro = false;
        continue;
      }
      const [, campo, valor] = /^\s*(user-agent|disallow)\s*:\s*([^#]*)/i.exec(linea) ?? [];
      if (campo?.toLowerCase() === "user-agent") {
        agentes = [...(enAgentes ? agentes : []), valor.trim().toLowerCase()];
        enAgentes = true;
      } else if (linea.trim() && !linea.trim().startsWith("#")) {
        enAgentes = false;
      }
      if (campo?.toLowerCase() === "disallow" && valor.trim()) {
        disallow++;
        const bloqueado = agentes.find((a) => BUSCADORES.has(a));
        if (bloqueado) return { fallo: `el bloque gestionado de Cloudflare cierra la web a ${bloqueado}: «${linea.trim()}»`, aviso: null };
      }
    } else if (linea.trim() === BLOQUE_INICIO) {
      dentro = true;
      bloques++;
    } else if (linea.trim() !== "" && !linea.trim().startsWith("#")) {
      return { fallo: `línea fuera del bloque gestionado de Cloudflare antes del robots.txt de _site: «${linea.slice(0, 120)}»`, aviso: null };
    }
  }
  if (dentro) return { fallo: `el bloque «${BLOQUE_INICIO}» no se cierra con «${BLOQUE_FIN}»`, aviso: null };
  if (bloques !== 1) return { fallo: `se esperaba un único bloque gestionado de Cloudflare y hay ${bloques}`, aviso: null };
  return { fallo: null, aviso: `Cloudflare antepone su bloque gestionado al robots.txt del candidato (${disallow} líneas Disallow)` };
}

async function comprobarUrl(ruta, fichero) {
  const fallos = [];
  const avisos = [];
  const esperado = readFileSync(fichero);
  const esPagina = ruta.endsWith("/");
  const respuestas = {};
  for (const [lado, base] of [["ref", REF], ["cand", CAND]]) {
    try {
      respuestas[lado] = await pedir(base, ruta);
    } catch (e) {
      fallos.push(`[${lado}] ${e.message}`);
    }
  }
  for (const [lado, { respuesta, cuerpo }] of Object.entries(respuestas)) {
    if (respuesta.status !== 200) {
      fallos.push(`[${lado}] estado ${respuesta.status}, se esperaba 200`);
      continue;
    }
    const intersticial = motivoIntersticial(respuesta, cuerpo);
    if (intersticial) {
      fallos.push(`[${lado}] ${intersticial}`);
      continue;
    }
    if (ruta === "/robots.txt") {
      if (lado === "cand") {
        const { fallo, aviso } = compararRobots(cuerpo, esperado);
        if (fallo) fallos.push(`[cand] ${fallo}`);
        if (aviso) avisos.push(aviso);
      }
      continue;
    }
    let servido = cuerpo;
    let deseado = esperado;
    if (esPagina) {
      const sinCorreo = sinOfuscar(cuerpo.toString("utf8"));
      if (sinCorreo.fallo) fallos.push(`[${lado}] ${sinCorreo.fallo}`);
      servido = Buffer.from(sinCorreo.texto);
      deseado = Buffer.from(sinOfuscar(esperado.toString("utf8")).texto);
    } else if (ruta === "/sitemap.xml") {
      servido = Buffer.from(sitemapSinFechas(cuerpo.toString("utf8")));
      deseado = Buffer.from(sitemapSinFechas(esperado.toString("utf8")));
    }
    if (!servido.equals(deseado)) fallos.push(`[${lado}] cuerpo distinto de _site: ${describirDiferencia(servido, deseado)}`);
  }
  const { ref, cand } = respuestas;
  if (ref && cand && ref.respuesta.status === 200 && cand.respuesta.status === 200) {
    const [tipoRef, tipoCand] = [tipo(ref.respuesta), tipo(cand.respuesta)];
    if (tipoRef !== tipoCand) fallos.push(`content-type distinto: ref ${tipoRef}, cand ${tipoCand}`);
  }
  if (cand) {
    for (const f of cabecerasSeguridad(cand.respuesta.headers)) fallos.push(`[cand] ${f}`);
    for (const f of cabecerasDeMas(cand.respuesta, { exigeNoindex: true })) fallos.push(`[cand] ${f}`);
    const tipoDeseado = esPagina ? "text/html" : TIPO_POR_EXT[extname(ruta).toLowerCase()];
    if (!tipoDeseado) fallos.push(`[cand] extensión sin tipo en TIPO_POR_EXT: ${extname(ruta)}`);
    else if (cand.respuesta.status === 200 && tipo(cand.respuesta) !== tipoDeseado) {
      fallos.push(`[cand] content-type ${cand.respuesta.headers.get("content-type") ?? "no hay"} (esperado ${tipoDeseado})`);
    }
    const cache = cand.respuesta.headers.get("cache-control");
    const cacheDeseado = cacheEsperado(ruta);
    if (cache !== cacheDeseado) fallos.push(`[cand] cache-control: ${cache ?? "no hay"} (esperado ${cacheDeseado})`);
  }
  return { fallos, avisos };
}

function maxAge(cacheControl) {
  const m = /(?:^|[\s,])max-age=(\d+)/i.exec(cacheControl ?? "");
  return m ? Number(m[1]) : null;
}

async function comprobarEspecial({ ruta, estado, location, cuerpo404, cache404 }) {
  const fallos = [];
  const avisos = [];
  let visto;
  try {
    visto = await pedir(CAND, ruta);
  } catch (e) {
    return { fallos: [`[cand] ${e.message}`], avisos };
  }
  const { respuesta, cuerpo } = visto;
  if (respuesta.status !== estado) fallos.push(`[cand] estado ${respuesta.status}, se esperaba ${estado}`);
  for (const f of cabecerasDeMas(respuesta, { exigeNoindex: cuerpo404 })) fallos.push(`[cand] ${f}`);
  if (location) {
    const servida = respuesta.headers.get("location");
    const deseada = new URL(location, CAND).href;
    if (servida === null) fallos.push(`[cand] no hay location, se esperaba ${deseada}`);
    else {
      let resuelta;
      try {
        resuelta = new URL(servida, CAND).href;
      } catch {
        fallos.push(`[cand] location inválida: «${servida}» (se esperaba ${deseada})`);
      }
      if (resuelta !== undefined && resuelta !== deseada) fallos.push(`[cand] location ${resuelta}, se esperaba ${deseada}`);
    }
  }
  if (cuerpo404) {
    for (const f of cabecerasSeguridad(respuesta.headers)) fallos.push(`[cand] ${f}`);
    if (tipo(respuesta) !== "text/html") fallos.push(`[cand] content-type ${respuesta.headers.get("content-type") ?? "no hay"}, se esperaba text/html`);
    const intersticial = motivoIntersticial(respuesta, cuerpo);
    if (intersticial) fallos.push(`[cand] ${intersticial}`);
    else {
      const sinCorreo = sinOfuscar(cuerpo.toString("utf8"));
      if (sinCorreo.fallo) fallos.push(`[cand] ${sinCorreo.fallo}`);
      const pagina404 = readFileSync(join(SITE, "404.html"));
      const servido = Buffer.from(sinCorreo.texto);
      const deseado = Buffer.from(sinOfuscar(pagina404.toString("utf8")).texto);
      if (!servido.equals(deseado)) fallos.push(`[cand] el cuerpo no es _site/404.html: ${describirDiferencia(servido, deseado)}`);
    }
  }
  if (cache404) {
    const edad = maxAge(respuesta.headers.get("cache-control"));
    if (edad !== null && edad > MAX_AGE_404) {
      const mensaje = `cache-control de un 404 con max-age=${edad} (> ${MAX_AGE_404}): ${respuesta.headers.get("cache-control")}`;
      if (CAND_ES_PRODUCCION) fallos.push(`[cand] ${mensaje}`);
      else avisos.push(`${ruta}: ${mensaje}; en producción lo arregla una regla de zona`);
    }
  }
  return { fallos, avisos };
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
const avisos = [];

for (const ruta of ESENCIALES) {
  if (!inv.has(ruta)) diferencias.push(`_site: falta ${ruta}`);
}
for (const carpeta of CARPETAS_OBLIGATORIAS) {
  if (![...inv.keys()].some((k) => k.startsWith(`/${carpeta}/`))) diferencias.push(`_site: no tiene ningún fichero en ${carpeta}/`);
}
for (const [destino, paginas] of enlacesRotos(inv)) {
  diferencias.push(`_site: enlace local roto ${destino} (desde ${paginas.length} páginas, p. ej. ${paginas[0]})`);
}

const sitemap = readFileSync(join(SITE, "sitemap.xml"), "utf8");
const locs = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
if (!locs.length) diferencias.push("sitemap.xml: no tiene ningún <loc>");
for (const loc of locs) {
  const ruta = new URL(loc).pathname;
  if (!inv.has(encodeURI(decodeURI(ruta)))) diferencias.push(`sitemap.xml: ${loc} no está en el inventario de _site`);
}

const entradas = [...inv];
const resultadosUrls = await enParalelo(entradas.map(([ruta, f]) => () => comprobarUrl(ruta, f)));
resultadosUrls.forEach(({ fallos, avisos: a }, i) => {
  fallos.forEach((f) => diferencias.push(`${entradas[i][0]}  ${f}`));
  a.forEach((x) => avisos.push(`${entradas[i][0]}  ${x}`));
});
const resultadosEspeciales = await enParalelo(ESPERADOS.map((e) => () => comprobarEspecial(e)));
resultadosEspeciales.forEach(({ fallos, avisos: a }, i) => {
  fallos.forEach((f) => diferencias.push(`${ESPERADOS[i].ruta}  ${f}`));
  a.forEach((x) => avisos.push(x));
});

const resumen = `${entradas.length} URLs del inventario, ${ESPERADOS.length} casos especiales, ${locs.length} <loc> del sitemap`;
for (const a of avisos) console.error(`AVISO: ${a}`);
if (diferencias.length) {
  console.error(`compare-live: FALLA (ref ${REF}, cand ${CAND})\n- ${diferencias.join("\n- ")}`);
  const conFallo = new Set(diferencias.map((d) => d.split("  ")[0])).size;
  console.error(`\nResumen: ${resumen}; ${diferencias.length} diferencias en ${conFallo} rutas; ${avisos.length} avisos`);
  process.exit(1);
}
console.log(`compare-live: OK (ref ${REF}, cand ${CAND}): ${resumen}, 0 diferencias, ${avisos.length} avisos`);
