const site = require("./site.json");

// Una sola política para el <meta> de base.njk y la cabecera de htaccess.njk.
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

// Cualquiera de estos caracteres da un 500 en toda la web al leer Apache el .htaccess.
if (/["%\\\r\n]/.test(csp)) throw new Error(`CSP con un carácter no válido para .htaccess: ${csp}`);

module.exports = csp;
