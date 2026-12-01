/**
 * ¿Siguen pudiendo leer anylopez.com los bots de IA de BOTS?
 *
 * Cloudflare los bloqueaba con 403 hasta el 30/11/2026 (Security > Settings > AI Crawler and Agent access policies:
 * Training = Disallow; Agents = Block on pages with ads). Lo lanza check-bots-ia.yml cada día. Exige 200, el canonical de la página (una pantalla de
 * verificación también puede llegar con 200), sin noindex, y un robots.txt sin Disallow ni Content-Signal a «no».
 * No detecta: bloqueos por IP. El User-Agent es simulado, así que un verde no prueba que entre el bot real.
 *
 * Uso: node scripts/check-bots-ia.mjs [BASE]
 */
const BASE = process.argv[2] ?? "https://anylopez.com";
const ORIGEN = "https://anylopez.com";
const PAGINAS = ["/", "/en/"];
const BOTS = {
  GPTBot: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
  ClaudeBot: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
  PerplexityBot: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  "ChatGPT-User": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot)",
  "Claude-User": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)",
};
const INTENTOS = 4;
const ESPERA = Number(process.env.BOTS_IA_ESPERA ?? 10000);

async function pedir(ruta, ua) {
  const r = await fetch(`${BASE}${ruta}`, { redirect: "manual", headers: { "user-agent": ua }, signal: AbortSignal.timeout(20000) });
  return { estado: r.status, robots: r.headers.get("x-robots-tag") ?? "", cuerpo: await r.text() };
}

async function mirar(bot, ruta) {
  const { estado, robots, cuerpo } = await pedir(ruta, BOTS[bot]);
  if (estado !== 200) return `${bot} ${ruta}: ${estado}`;
  if (ruta === "/robots.txt") {
    if (!/^\s*user-agent\s*:/im.test(cuerpo)) return `${bot} ${ruta}: no parece un robots.txt`;
    const prohibe = /^\s*(?:disallow\s*:[ \t]*[^\s#]|content-signal\s*:.*=\s*no\b).*$/im.exec(cuerpo);
    return prohibe ? `${bot} ${ruta}: «${prohibe[0].trim()}»` : null;
  }
  if (/noindex|none/i.test(robots)) return `${bot} ${ruta}: x-robots-tag: ${robots}`;
  if (/<meta[^>]+name="robots"[^>]*noindex/i.test(cuerpo)) return `${bot} ${ruta}: meta robots noindex`;
  return cuerpo.includes(`<link rel="canonical" href="${ORIGEN}${ruta}"`) ? null : `${bot} ${ruta}: 200 sin el canonical de la página`;
}

let fallos = [];
for (let i = 1; i <= INTENTOS; i++) {
  fallos = [];
  await Promise.all(Object.keys(BOTS).map(async (bot) => {
    for (const ruta of [...PAGINAS, "/robots.txt"]) {
      const fallo = await mirar(bot, ruta).catch((e) => `${bot} ${ruta}: ${e.message} ${e.cause?.message ?? ""}`);
      if (fallo) fallos.push(fallo);
    }
  }));
  if (!fallos.length) break;
  if (i < INTENTOS) await new Promise((listo) => setTimeout(listo, ESPERA));
}

if (fallos.length) {
  console.error("check-bots-ia: FALLA\n- " + fallos.join("\n- "));
  console.error("\nMira en Cloudflare Security > Settings > AI Crawler and Agent access policies (Training y Agents = Allow); si no es eso, en el origen que sirva la web.");
  process.exit(1);
}
console.log(`check-bots-ia: OK (${Object.keys(BOTS).join(", ")})`);
