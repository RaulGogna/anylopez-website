/**
 * ¿La cabecera Content-Security-Policy que sirve anylopez.com es la de src/_data/csp.js, y el <meta> también?
 *
 * La cabecera la pone la regla «CSP anylopez.com» de Cloudflare (Rules > Response Header Transform Rules), que al ser Set
 * manda sobre la de _headers.njk y se copia a mano, así que puede quedarse vieja. Lo lanza deploy-cloudflare.yml tras desplegar.
 * La cabecera se mira con cualquier estado: si el origen respondiera 403 al runner, Cloudflare la pone igual. El <meta>
 * solo con 200; si no se pudo mirar, la línea OK lo dice.
 * No detecta: rutas que no sean las de RUTAS, ni si la política rompe algo en el navegador.
 *
 * Uso: node scripts/check-csp-vivo.mjs [BASE]
 */
import { createRequire } from "node:module";

const csp = createRequire(import.meta.url)("../src/_data/csp.js");
const BASE = process.argv[2] ?? "https://anylopez.com";
const RUTAS = ["/", "/en/", "/contact/"];
const INTENTOS = 4;

async function mirar(ruta) {
  const r = await fetch(`${BASE}${ruta}?csp=${Date.now()}`, { redirect: "manual", signal: AbortSignal.timeout(20000) });
  const html = await r.text();
  const fallos = [];
  const cabecera = r.headers.get("content-security-policy");
  if (cabecera !== csp) fallos.push(`${ruta} (${r.status}): la cabecera no es la de csp.js: ${cabecera ?? "no hay"}`);
  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1];
  if (r.status === 200 && meta !== csp) fallos.push(`${ruta}: el <meta> no es el de csp.js: ${meta ?? "no hay"}`);
  return { fallos, estado: r.status === 200 ? ruta : `${ruta} (${r.status}, meta no comprobado)` };
}

let fallos = [];
let estados = [];
for (let i = 1; i <= INTENTOS; i++) {
  const r = await Promise.all(RUTAS.map((ruta) =>
    mirar(ruta).catch((e) => ({ fallos: [`${ruta}: ${e.message} ${e.cause?.message ?? ""}`], estado: ruta }))));
  fallos = r.flatMap((x) => x.fallos);
  estados = r.map((x) => x.estado);
  if (!fallos.length) break;
  if (i < INTENTOS) await new Promise((listo) => setTimeout(listo, 10000));
}

if (fallos.length) {
  console.error("check-csp-vivo: FALLA\n- " + fallos.join("\n- "));
  console.error(`\nEsperada:\n${csp}\n\nSi cambió csp.js, pon ese valor en la regla «CSP anylopez.com» de Cloudflare (el orden, en csp.js).`);
  process.exit(1);
}
console.log(`check-csp-vivo: OK (${estados.join(" ")})`);
