/* Lead a Formspree y, al responder (bien, mal o a los 5 s), a WhatsApp en la misma pestaña.
 * Lo usan #contactForm, #leadForm y #dondeForm. Cada formulario trae su configuración en data-wa-*:
 *   data-wa-phone, data-wa-hello ("{name}"), data-wa-treatment ("{treatment}"), data-wa-sending,
 *   data-wa-success (id del bloque de éxito). Las <option> genéricas llevan data-generic.
 * La validación la hace cada formulario ANTES de llamar a window.waLead.send(form); si este script
 * no carga, los formularios caen al envío nativo a Formspree.
 * Redirección en la misma pestaña y no window.open: tras un await, Safari iOS bloquea el popup. */
(function () {
  var REDIRECT_MS = 5000;
  var states = new WeakMap();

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

  function showSuccess(form) {
    var box = form.dataset.waSuccess && document.getElementById(form.dataset.waSuccess);
    if (!box) return false;
    form.style.display = 'none';
    box.style.display = 'block';
    return true;
  }

  function send(form) {
    var btn = form.querySelector('button[type="submit"]');
    var st = states.get(form);
    if (!st) {
      st = { original: btn ? btn.textContent : '' };
      states.set(form, st);
      // Volver atrás desde WhatsApp restaura la página desde bfcache: si el envío falló, el formulario
      // vuelve usable; si salió bien, se queda el bloque de éxito para que no se reenvíe.
      window.addEventListener('pageshow', function (e) {
        if (!e.persisted || st.shown) return;
        if (btn) { btn.disabled = false; btn.textContent = st.original; }
        st.done = false;
      });
    }
    st.shown = false;
    st.done = false;
    if (btn) {
      btn.disabled = true;
      if (form.dataset.waSending) btn.textContent = form.dataset.waSending;
    }
    var url = 'https://wa.me/' + form.dataset.waPhone + '?text=' + encodeURIComponent(buildMessage(form));
    var name = form.dataset.formName || form.id || 'unknown';

    function go() {
      if (st.done) return;
      st.done = true;
      if (typeof window.anylopezTrack === 'function') window.anylopezTrack('whatsapp_clicked', { location: 'form-' + name });
      window.location.href = url;
    }

    // keepalive: el POST sobrevive a la navegación; a los 5 s solo se redirige, no se aborta nada.
    var timer = setTimeout(go, REDIRECT_MS);
    fetch(form.action, {
      method: 'POST',
      body: new FormData(form),
      headers: { 'Accept': 'application/json' },
      keepalive: true
    }).then(function (r) {
      if (r.ok && !st.done) st.shown = showSuccess(form);
    }, function () {}).then(function () { clearTimeout(timer); go(); });
  }

  window.waLead = { send: send };
})();
