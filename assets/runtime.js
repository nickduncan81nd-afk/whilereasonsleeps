/* While Reason Sleeps: a small runtime that loads the data files in /data,
   works out the derived figures and draws every [data-draw] element.
   app.js registers its calculations and drawings through window.dash. */
(function () {
  'use strict';

  var DATASETS = ['incidents', 'wire', 'voices', 'models', 'capability', 'metrics', 'adoption', 'incident_rates', 'measures', 'deaths'];
  var CHECK_EVERY_MS = 10 * 60 * 1000; // look for new data every 10 minutes

  var calcs = {};
  var draws = {};
  var store = {};
  var rawText = {};
  DATASETS.forEach(function (n) { store[n] = { status: 'loading' }; });

  function drawEl(name, el) {
    var fn = draws[name];
    if (!fn) return;
    try {
      fn(el);
    } catch (e) {
      console.error('Drawing "' + name + '" failed:', e);
    }
    var sources = (el.getAttribute('data-source') || '').split(/\s+/).filter(Boolean);
    var ready = sources.every(function (s) { return store[s] && store[s].status !== 'loading'; });
    if (ready) el.classList.remove('dash-skeleton');
  }

  function drawAll(names) {
    document.querySelectorAll('[data-draw]').forEach(function (el) {
      var name = el.getAttribute('data-draw');
      if (names && names.indexOf(name) === -1) return;
      drawEl(name, el);
    });
  }

  function computeCalcs() {
    var pending = Object.keys(calcs);
    pending.forEach(function (n) { store[n] = { status: 'loading' }; });
    var progressed = true;
    while (pending.length && progressed) {
      progressed = false;
      pending = pending.filter(function (n) {
        var c = calcs[n];
        var inputs = c.inputs || [];
        var states = inputs.map(function (i) { return store[i] || { status: 'missing' }; });
        if (states.some(function (s) { return s.status === 'loading'; })) return true;
        if (states.some(function (s) { return s.status !== 'ok'; })) {
          store[n] = { status: 'error', error: 'An input could not be loaded.' };
          progressed = true;
          return false;
        }
        try {
          store[n] = { status: 'ok', data: c.fn.apply(null, states.map(function (s) { return s.data; })) };
        } catch (e) {
          console.error('Calculation "' + n + '" failed:', e);
          store[n] = { status: 'error', error: String(e && e.message || e) };
        }
        progressed = true;
        return false;
      });
    }
    pending.forEach(function (n) { store[n] = { status: 'error', error: 'Inputs never loaded.' }; });
  }

  function load(name) {
    return fetch('data/' + name + '.json', { cache: 'no-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(function (text) {
        var changed = rawText[name] !== text;
        rawText[name] = text;
        if (changed) {
          var j = JSON.parse(text);
          store[name] = { status: 'ok', data: Array.isArray(j) ? j : (j.rows || []), meta: j.meta || [] };
        }
        return changed;
      })
      .catch(function (e) {
        console.error('Could not load data/' + name + '.json:', e);
        if (!store[name] || store[name].status !== 'ok') store[name] = { status: 'error', error: String(e && e.message || e) };
        return false;
      });
  }

  function loadAll() {
    return Promise.all(DATASETS.map(load)).then(function (flags) {
      return flags.some(Boolean);
    });
  }

  window.dash = {
    colors: ['#e5484d', '#3e9bff', '#30a46c', '#f5a524', '#8e4ec6', '#12a594', '#d6409f', '#a18072'],
    calc: function (name, opts) { calcs[name] = opts; store[name] = { status: 'loading' }; },
    // The live board ran a web search on each visit; this site reads data/wire.json,
    // which the hourly update writes, so the loader is not needed here.
    loader: function () {},
    draw: function (name, fn) {
      if (typeof fn === 'function') { draws[name] = fn; return; }
      document.querySelectorAll('[data-draw="' + name + '"]').forEach(function (el) { drawEl(name, el); });
    },
    data: function (name) { return store[name] || { status: 'missing' }; },
    refresh: function (name) {
      var names = name ? [name] : DATASETS;
      names.forEach(function (n) { delete rawText[n]; if (store[n]) store[n] = Object.assign({}, store[n], { status: 'loading' }); });
      drawAll();
      Promise.all(names.map(load)).then(function () { computeCalcs(); drawAll(); });
    },
  };

  function boot() {
    loadAll().then(function () {
      computeCalcs();
      drawAll();
      document.documentElement.classList.add('is-ready');
      setInterval(function () {
        if (document.hidden) return;
        loadAll().then(function (changed) {
          if (!changed) return;
          computeCalcs();
          drawAll();
        });
      }, CHECK_EVERY_MS);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
