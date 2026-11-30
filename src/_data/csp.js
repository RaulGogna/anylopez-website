const site = require("./site.json");

// Una sola política para el <meta> de base.njk y la cabecera de htaccess.njk.
// El HTML no pasa por .htaccess: al cambiarla, copia el valor en la regla «CSP anylopez.com» de Cloudflare antes de subir
// (lo comprueba scripts/check-csp-vivo.mjs tras cada despliegue).
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://anylopez-chat.anylopez.workers.dev https://cloud.umami.is",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https:",
  "media-src 'self'",
  `connect-src 'self' https://anylopez-chat.anylopez.workers.dev ${site.bookingWorker} https://formspree.io https://cloud.umami.is https://gateway.umami.is https://api-gateway.umami.dev`,
  "frame-src https://www.google.com https://calendar.google.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://formspree.io",
].join("; ") + ";";

// Rompen el .htaccess (500 en toda la web) o alteran la cabecera.
if (/["%\\\r\n]/.test(csp)) throw new Error(`CSP con un carácter no válido para .htaccess: ${csp}`);

module.exports = csp;
