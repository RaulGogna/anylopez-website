/* Lead a Formspree y, al responder (bien, mal o por timeout), a WhatsApp en la misma pestaña.
 * Lo usan #contactForm, #leadForm y #dondeForm. Cada formulario trae su configuración en data-wa-*:
 *   data-wa-phone, data-wa-hello ("{name}"), data-wa-treatment ("{treatment}"), data-wa-sending.
 * La validación la hace cada formulario ANTES de llamar a window.waLead.send(form).
 * Redirección en la misma pestaña y no window.open: tras un await, Safari iOS bloquea el popup. */
(function () {
  var TIMEOUT_MS = 5000;

  function fill(tpl, key, value) {
    return String(tpl || '').replace('{' + key + '}', function () { return value; });
  }

  function val(form, name) {
    var el = form.elements[name];
    return el && typeof el.value === 'string' ? el.value.trim() : '';
  }

  function buildMessage(form) {
    var d = form.dataset;
    var name = [val(form, 'nombre'), val(form, 'apellidos')].filter(Boolean).join(' ');
    var opt = form.querySelector('select[name="tratamiento"] option:checked');
    var treatment = opt && opt.value !== '' && !opt.disabled ? opt.textContent.trim() : '';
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

  function send(form) {
    var btn = form.querySelector('button[type="submit"]');
    var original = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      if (form.dataset.waSending) btn.textContent = form.dataset.waSending;
    }
    var url = 'https://wa.me/' + form.dataset.waPhone + '?text=' + encodeURIComponent(buildMessage(form));
    var name = form.dataset.formName || form.id || 'unknown';
    var done = false;

    function go() {
      if (done) return;
      done = true;
      if (typeof window.anylopezTrack === 'function') window.anylopezTrack('whatsapp_clicked', { location: 'form-' + name });
      window.location.href = url;
    }

    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); go(); }, TIMEOUT_MS);
    var body = new FormData(form);

    fetch(form.action, {
      method: 'POST',
      body: body,
      headers: { 'Accept': 'application/json' },
      signal: ctrl ? ctrl.signal : undefined
    }).then(function () {}, function () {}).then(function () { clearTimeout(timer); go(); });

    // Volver atrás desde WhatsApp restaura la página desde bfcache con el botón aún bloqueado.
    window.addEventListener('pageshow', function (e) {
      if (!e.persisted || !btn) return;
      btn.disabled = false;
      btn.textContent = original;
      done = false;
    });
  }

  window.waLead = { send: send };
})();
