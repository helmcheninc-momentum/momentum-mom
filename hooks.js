/* =====================================================================
   Momentum - hook + module system (6.7.0)
   ---------------------------------------------------------------------
   The core app announces what happens (a task was checked, a day was
   checked in, data was saved ...). Modules listen to those events and
   add features on top, without the core knowing about them.

   Write a module (one file in modules/, loaded from index.html):

     Momentum.module({
       id: 'my-thing',                 // unique, lower-case
       name: 'My thing',
       setup(app) {                    // runs once the app has loaded its data
         app.on('task:check', e => { ... });     // listen to an event
         return () => { ... };         // optional: clean up when switched off
       }
     });

   Events the core sends (payload in { }):
     app:ready     { }                                  data loaded, first render done
     task:check    { task, count, goal, bonus, bad }    a check was counted
     task:complete { task }                             a task reached its daily goal
     task:replay   { task }                             diamond button on a finished task
     task:undo     { task }                             one check taken back
     task:reset    { task }                             a task set back to 0 for the day
     day:checkin   { date }                             a day was checked in
     ach:click     { }                                  the Achieved Goals icon was tapped
     data:saved    { }                                  tasks + days were written to storage
     view:change   { view, prev }                       another screen / list is shown
     render        { view }                             the screen was redrawn

   Switch a module off without deleting it (takes effect at once):
     Momentum.modules.enable('sounds', false)   // remembered on this device
   ===================================================================== */
(function () {
  'use strict';
  var handlers = {}, defs = [], running = {}, ready = false, KEY = 'ps_modules';

  function on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return function () { off(ev, fn); }; }
  function off(ev, fn) { var l = handlers[ev]; if (l) { var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); } }
  function emit(ev, data) {
    var l = (handlers[ev] || []).slice();
    for (var i = 0; i < l.length; i++) { try { l[i](data || {}); } catch (e) { console.error('[Momentum hook ' + ev + ']', e); } }
  }

  function prefs() { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; } }
  function isOn(id) { var p = prefs(); return p[id] !== false; }   // modules are on unless switched off

  function start(d) {
    if (running[d.id] || !isOn(d.id)) return;
    var subs = [], api = {
      on: function (ev, fn) { var u = on(ev, fn); subs.push(u); return u; },
      emit: emit,
      core: window.Momentum.core || {}
    };
    var stop = null;
    try { stop = d.setup(api); } catch (e) { console.error('[Momentum module ' + d.id + '] setup failed', e); }
    running[d.id] = function () { subs.forEach(function (u) { u(); }); if (typeof stop === 'function') try { stop(); } catch (e) {} };
  }
  function stopMod(id) { if (running[id]) { running[id](); delete running[id]; } }

  window.Momentum = {
    hooks: { on: on, off: off, emit: emit },
    core: {},                                   // filled by index.html with a few safe helpers
    module: function (d) {
      if (!d || !d.id || typeof d.setup !== 'function') { console.error('[Momentum] a module needs an id and a setup()'); return; }
      if (defs.some(function (x) { return x.id === d.id; })) return;
      defs.push(d); if (ready) start(d);
    },
    modules: {
      list: function () { return defs.map(function (d) { return { id: d.id, name: d.name || d.id, on: isOn(d.id), running: !!running[d.id] }; }); },
      enable: function (id, yes) {
        var p = prefs(); p[id] = yes !== false; try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (e) {}
        var d = defs.filter(function (x) { return x.id === id; })[0];
        if (!d) return;
        if (yes === false) stopMod(id); else if (ready) start(d);
      }
    },
    _start: function () { if (ready) return; ready = true; defs.forEach(start); emit('app:ready'); }
  };
})();
