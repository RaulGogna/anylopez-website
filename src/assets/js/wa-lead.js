/* Lead a Formspree y, al responder (bien, mal o a los 5 s), a WhatsApp en la misma pestaña.
 * Lo usan #contactForm, #leadForm y #dondeForm. Cada formulario trae su configuración en data-wa-*:
 *   data-wa-phone, data-wa-hello ("{name}"), data-wa-treatment ("{treatment}"), data-wa-sending,
 *   data-wa-success (id del bloque de éxito). Las <option> genéricas llevan data-generic.
 * La validación la hace cada formulario ANTES de llamar a window.waLead.send(form); si este script
 * no carga, los formularios caen al envío nativo a Formspree.
 * Redirección en la misma pestaña y no window.open: tras un await, Safari iOS bloquea el popup. */
(function () {
  var REDIRECT_MS = 5000;
  // keepalive rechaza cuerpos de más de 64 KiB (y el correo se perdería en silencio): por encima se usa un fetch normal.
  var KEEPALIVE_MAX = 60000;
  var states = new WeakMap();

  function fill(tpl, key, value) {
    return String(tpl || '').replace('{' + key + '}', function () { return value; });
  }

  // encodeURIComponent lanza URIError con un surrogate suelto; sin esto el POST no saldría y el botón quedaría atascado.
  function wellFormed(s) {
    return String(s).replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, function (m) { return m.length === 2 ? m : '\uFFFD'; });
  }

  function val(form, name) {
    var el = form.elements[name];
    return el && typeof el.value === 'string' ? el.value.trim() : '';
  }

  function buildMessage(form) {
    var d = form.dataset;
    var name = [val(form, 'nombre'), val(form, 'apellidos')].filter(Boolean).join(' ');
    var opt = form.querySelector('select[name="tratamiento"] option:checked');
    // La opción genérica ("Otro / Consulta general") no es un tratamiento: se omite la frase.
    var specific = opt && opt.value !== '' && !opt.disabled && !opt.hasAttribute('data-generic');
    var treatment = specific ? opt.textContent.trim() : '';
    var treatmentEs = treatment && ((opt.dataset && opt.dataset.es) || treatment);
    var message = val(form, 'mensaje');

    var parts = [fill(d.waHello, 'name', name)];
    if (treatment) parts.push(fill(d.waTreatment, 'treatment', treatment));
    if (message) parts.push(message);
    var msg = parts.join(' ');

    // Recepción lee en español: en otros idiomas va una línea final en español, fuera de los
    // diccionarios (misma decisión que booking.js: repetir español en 7 archivos confunde al verificador de paridad).
    if (!/^es/i.test(document.documentElement.lang || 'es')) {
      msg += '\n\n— Solicitud web: ' + name + (treatmentEs ? ' · ' + treatmentEs : '');
    }
    return msg;
  }

  // El correo del formulario falló: evento de analítica y aviso al Worker (que avisa a la clínica). Sin datos personales:
  // solo el nombre del formulario. El aviso va por sendBeacon (text/plain, sin preflight) y no depende de que Umami haya cargado.
  function reportEmailFailed(name, url) {
    if (typeof window.anylopezTrack === 'function') window.anylopezTrack('form_email_failed', { location: 'form-' + name });
    if (!url) return;
    var body = JSON.stringify({ formulario: name });
    var sent = false;
    try { sent = !!(navigator.sendBeacon && navigator.sendBeacon(url, body)); } catch (e) {}
    if (!sent) {
      try { fetch(url, { method: 'POST', body: body, keepalive: true, mode: 'no-cors' }).catch(function () {}); } catch (e) {}
    }
  }

  function showSuccess(form) {
    var box = form.dataset.waSuccess && document.getElementById(form.dataset.waSuccess);
    if (!box) return false;
    form.style.display = 'none';
    box.style.display = 'block';
    box.focus();
    return true;
  }

  function bodyBytes(fd) {
    var n = 0, enc = new TextEncoder();
    fd.forEach(function (v, k) { n += enc.encode(k).length + (typeof v === 'string' ? enc.encode(v).length : v.size) + 64; });
    return n;
  }

  // Un nombre o teléfono de solo espacios pasa el `required` nativo: se vacía para que el navegador avise con su texto.
  function validate(form) {
    var ok = true;
    Array.prototype.forEach.call(form.querySelectorAll('input[required]:not([type="checkbox"])'), function (el) {
      if (typeof el.value !== 'string') return;
      if (el.value !== el.value.trim()) el.value = el.value.trim();
      if (!el.value) ok = false;
    });
    if (!ok) form.reportValidity();
    return ok;
  }

  function state(form, btn) {
    var st = states.get(form);
    if (st) return st;
    st = { original: btn ? btn.innerHTML : '', id: 0, gen: 0, busy: false, done: false, shown: false };
    states.set(form, st);
    // Volver a la página (bfcache o, con wa.me abriendo la app, la pestaña que nunca se descargó) deja el botón en
    // «Enviando…»: si el envío no salió bien, el formulario vuelve a ser usable; si salió bien, queda el bloque de éxito.
    function reset() {
      if (!st.done || st.shown) return;
      if (btn) { btn.disabled = false; btn.innerHTML = st.original; }
      st.busy = false;
      st.done = false;
      st.id++; // invalida timers y respuestas del envío anterior
    }
    window.addEventListener('pageshow', function (e) { if (e.persisted) reset(); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') reset(); });
    return st;
  }

  function busy(form) {
    var st = states.get(form);
    return !!(st && st.busy);
  }

  function send(form) {
    var btn = form.querySelector('button[type="submit"]');
    var st = state(form, btn);
    if (st.busy) return;
    if (!validate(form)) return;
    st.busy = true;
    st.shown = false;
    st.done = false;
    var id = ++st.id;
    var gen = ++st.gen; // gen solo cambia con un envío nuevo; id también al volver (invalida timers y redirecciones viejas)
    var redirected = false;
    if (btn) {
      btn.disabled = true;
      if (form.dataset.waSending) btn.textContent = form.dataset.waSending;
    }
    var url = 'https://wa.me/' + form.dataset.waPhone + '?text=' + encodeURIComponent(wellFormed(buildMessage(form)));
    var name = form.dataset.formName || form.id || 'unknown';

    // El POST lento (>5 s) no es un fallo; solo un error real de respuesta o de red, y el fetch resuelve una sola vez.
    function emailFailed() { reportEmailFailed(name, form.dataset.waFailUrl); }

    function go() {
      if (st.id !== id || st.done) return; // un envío viejo no redirige dos veces
      st.done = true;
      redirected = true;
      if (typeof window.anylopezTrack === 'function') window.anylopezTrack('whatsapp_clicked', { location: 'form-' + name });
      window.location.href = url;
    }

    // keepalive: el POST sobrevive a la navegación; a los 5 s solo se redirige, no se aborta nada.
    var body = new FormData(form);
    var timer = setTimeout(go, REDIRECT_MS);
    fetch(form.action, {
      method: 'POST',
      body: body,
      headers: { 'Accept': 'application/json' },
      keepalive: bodyBytes(body) < KEEPALIVE_MAX
    }).then(function (r) {
      // Un OK tardío sin envío nuevo sí muestra el éxito; con un envío nuevo en curso no debe tocar su formulario.
      if (r.ok) { if (st.gen === gen) st.shown = showSuccess(form); }
      else emailFailed();
    }, function () {
      // Tras redirigir (aunque se haya vuelto) un rechazo puede ser la propia descarga de la página, no un fallo de red:
      // no se cuenta. Sin redirigir el envío sigue siendo el actual: un envío nuevo exige antes haber redirigido.
      if (!redirected) emailFailed();
    }).then(function () { clearTimeout(timer); go(); });
  }

  window.waLead = { send: send, busy: busy, validate: validate, reportEmailFailed: reportEmailFailed };
})();
