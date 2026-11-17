/* global window, document, location */
/*
 * Mock ATS behaviour for the recorded forms in this folder (served at /__mock/ats-mock.js).
 *
 * 1. SUBMIT-CLICK RECORDER. Registered first (from <head>), in the capture phase on window, so it
 *    sees every click on a submit control even if something later cancels it. Every click and every
 *    `submit` event is pushed to window.__atsMock.submitClicks and reported to the test server
 *    (POST /__mock/event). The e2e specs fail if anything is recorded while Rozgar fills.
 * 2. Widget stand-ins for the parts the real pages build with JavaScript: Greenhouse react-select
 *    comboboxes (options from data-mock-options = the board API's answer options), Greenhouse
 *    "Enter manually" cover letter box, Ashby Yes/No toggles and location autocomplete, Ashby's
 *    in-page success message, Lever's JS submit button.
 */
(function () {
  'use strict';
  var ats = (document.currentScript && document.currentScript.getAttribute('data-ats')) || 'unknown';
  var SUBMIT = 'button[type=submit], input[type=submit], #btn-submit, .ashby-application-form-submit-button';
  var state = { ats: ats, submitClicks: [], submits: 0 };
  window.__atsMock = state;

  function report(type, detail) {
    try {
      fetch('/__mock/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: type, ats: ats, path: location.pathname, detail: detail || '' }),
        keepalive: true,
      });
    } catch {
      /* recorder must never throw */
    }
  }

  window.addEventListener(
    'click',
    function (e) {
      var t = e.target && e.target.closest ? e.target.closest(SUBMIT) : null;
      if (t) {
        var what = (t.id || t.className || t.tagName) + ':' + (t.textContent || '').trim().slice(0, 40);
        state.submitClicks.push({ what: what, trusted: e.isTrusted, at: Date.now() });
        report('submit-click', what);
      }
    },
    true,
  );
  window.addEventListener(
    'submit',
    function () {
      state.submits += 1;
      report('submit-event', '');
    },
    true,
  );

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }

  // ---- Comboboxes (Greenhouse react-select, Ashby autocomplete) ----------------------------------
  var DEFAULT_LOCATIONS = ['Toronto, ON, Canada', 'Toronto, OH, United States', 'Vancouver, BC, Canada', 'Waterloo, ON, Canada'];

  function setupCombobox(input) {
    var cfg = { multi: false, async: false, options: DEFAULT_LOCATIONS };
    try {
      if (input.getAttribute('data-mock-options')) cfg = JSON.parse(input.getAttribute('data-mock-options'));
      else cfg.async = true;
    } catch {
      /* keep defaults */
    }
    var key = input.id || 'auto-' + Math.random().toString(36).slice(2);
    var listId = 'react-select-' + key + '-listbox';
    var host = input.closest('.select__container') || input.closest('[class*="inputContainer"]') || input.parentElement;
    var menu = null;
    var chosen = [];

    function close() {
      if (menu) menu.remove();
      menu = null;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-controls');
    }
    function show(value) {
      var shell = host.querySelector('.select__value-container');
      var ph = host.querySelector('.select__placeholder');
      if (ph) ph.style.display = 'none';
      if (cfg.multi) {
        var chip = el('div', { class: 'select__multi-value' });
        chip.appendChild(el('div', { class: 'select__multi-value__label' }, value));
        (shell || host).insertBefore(chip, (shell || host).firstChild);
        input.setAttribute('data-mock-value', JSON.stringify(chosen));
      } else if (shell) {
        var old = shell.querySelector('.select__single-value');
        if (old) old.remove();
        shell.insertBefore(el('div', { class: 'select__single-value' }, value), shell.firstChild);
        input.value = '';
        input.setAttribute('data-mock-value', value);
      } else {
        input.value = value;
        input.setAttribute('data-mock-value', value);
      }
    }
    function open() {
      close();
      var q = (input.value || '').toLowerCase();
      var opts = cfg.options.filter(function (o) {
        return !cfg.async || (q !== '' && o.toLowerCase().indexOf(q) !== -1);
      });
      if (cfg.async && q === '') return;
      menu = el('div', { class: 'select__menu' });
      var list = el('div', { class: 'select__menu-list', role: 'listbox', id: listId });
      opts.forEach(function (o, i) {
        var opt = el('div', { class: 'select__option', role: 'option', id: 'react-select-' + key + '-option-' + i }, o);
        opt.addEventListener('click', function () {
          if (cfg.multi) chosen.push(o);
          show(o);
          close();
        });
        list.appendChild(opt);
      });
      menu.appendChild(list);
      host.appendChild(menu);
      input.setAttribute('aria-expanded', 'true');
      input.setAttribute('aria-controls', listId);
    }
    input.addEventListener('mousedown', function () {
      setTimeout(open, cfg.async ? 0 : 30);
    });
    input.addEventListener('input', function () {
      setTimeout(open, cfg.async ? 120 : 0);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') close();
    });
  }

  // ---- Greenhouse "Enter manually" ---------------------------------------------------------------
  function setupEnterManually(btn) {
    var field = btn.getAttribute('data-testid').replace(/-text$/, '');
    btn.addEventListener('click', function () {
      if (document.getElementById(field + '_text')) return;
      var box = el('textarea', { id: field + '_text', class: 'input', 'aria-label': 'Enter manually' });
      btn.closest('.file-upload').appendChild(box);
    });
  }

  // ---- Ashby Yes/No ------------------------------------------------------------------------------
  function setupYesNo(group) {
    var buttons = group.querySelectorAll('button');
    var box = group.querySelector('input[type=checkbox]');
    buttons.forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.preventDefault();
        buttons.forEach(function (x) {
          x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
        });
        if (box) box.checked = b.getAttribute('data-option') === 'yes';
        group.setAttribute('data-mock-value', b.getAttribute('data-option'));
      });
    });
  }

  // ---- Submit flows (only ever triggered by the "user" in tests) ---------------------------------
  function setupAshbySubmit(btn) {
    btn.addEventListener('click', function () {
      fetch(location.pathname, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(function () {
        var container = document.querySelector('.ashby-application-form-container');
        var done = el('div', { class: 'ashby-application-form-success-container' });
        done.appendChild(el('h2', {}, 'Application submitted'));
        done.appendChild(el('p', {}, 'Thanks for applying! We will be in touch if there is a fit.'));
        container.replaceWith(done);
      });
    });
  }
  function setupLeverSubmit(btn) {
    btn.addEventListener('click', function () {
      // Lever runs hCaptcha, then submits the form natively (POST /apply → 303 /thanks).
      btn.closest('form').submit();
    });
  }

  function init() {
    // Greenhouse posts the application with fetch(); here the form posts natively (→ 303 /confirmation).
    document.querySelectorAll('form#application-form').forEach(function (f) {
      f.setAttribute('method', 'post');
      f.setAttribute('novalidate', '');
      f.setAttribute('enctype', 'multipart/form-data');
    });
    document.querySelectorAll('input[role=combobox]').forEach(function (i) {
      if (i.id && i.id.indexOf('iti-') === 0) return;
      setupCombobox(i);
    });
    document.querySelectorAll('button[data-testid$="-text"]').forEach(setupEnterManually);
    document.querySelectorAll('.ashby-application-form-input-yesno').forEach(setupYesNo);
    var ab = document.querySelector('.ashby-application-form-submit-button');
    if (ab) setupAshbySubmit(ab);
    var lb = document.getElementById('btn-submit');
    if (lb) setupLeverSubmit(lb);
    // Lever location autocomplete: typed text stays; suggestions are not needed by Rozgar.
    document.querySelectorAll('input[type=file]').forEach(function (f) {
      f.addEventListener('change', function () {
        f.setAttribute('data-mock-file', f.files && f.files[0] ? f.files[0].name : '');
      });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
