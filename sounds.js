/* =====================================================================
   Progression System - "Hearth" task sounds
   ---------------------------------------------------------------------
   Soft, muffled ocarina + a warm low hum one octave below.
   Works for any task with 1..10 (or more) required checks.

   Usage (call AFTER the check was counted):
       ProgressionSound.check(current, total);
         current = checks done after this click (1..total)
         total   = checks required to complete the task

   Optional:
       ProgressionSound.bonus();                // extra check after the daily goal
       ProgressionSound.bad();                  // a bad treat was completed
       ProgressionSound.checkin();              // a day was checked in
       ProgressionSound.undo();                 // soft "step back" sound
       ProgressionSound.settings({volume:0.8, muffle:0.5, room:0.25, muted:false});
       ProgressionSound.toggleMute();          // returns new muted state

   Story mapping for a task with N checks:
       N = 1      -> finale only
       check 1    -> "spark"  (quick lift up)
       middle     -> "tired"  (notes sink, slow down and droop the closer you get)
       last-but-1 -> "last push" (one low drooping note)  [only if N >= 4]
       check N    -> "finale" (three notes rising into a warm held ending)
   ===================================================================== */
(function () {
  'use strict';

  var KEY = 'progression.sound.settings';
  var S = { volume: 0.75, muffle: 0.5, room: 0.25, muted: false };
  try { var saved = JSON.parse(localStorage.getItem(KEY) || 'null'); if (saved) for (var k in saved) S[k] = saved[k]; } catch (e) {}

  var C = null, master = null, roomIn = null, roomGain = null;

  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
  function cutoff() { return 2200 - S.muffle * 1700; }          // muffle 0 = 2200 Hz, 1 = 500 Hz

  function ctx() {
    if (!C) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      C = new AC();
      var comp = C.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.connect(C.destination);
      master = C.createGain();
      master.connect(comp);
      // small, short room
      roomIn = C.createConvolver();
      var len = Math.floor(C.sampleRate * 0.8), ir = C.createBuffer(2, len, C.sampleRate);
      for (var ch = 0; ch < 2; ch++) {
        var d = ir.getChannelData(ch);
        for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
      }
      roomIn.buffer = ir;
      var roomLp = C.createBiquadFilter(); roomLp.type = 'lowpass'; roomLp.frequency.value = 1200;
      roomGain = C.createGain();
      roomIn.connect(roomLp); roomLp.connect(roomGain); roomGain.connect(master);
      applyLevels();
    }
    if (C.state !== 'running') { try { C.resume(); } catch (e) {} }
    return C;
  }

  function applyLevels() {
    if (!C) return;
    master.gain.value = S.muted ? 0 : S.volume * 0.8;
    roomGain.gain.value = S.room * 1.2;
  }

  // iOS: audio may only start after a user gesture, and by default the silent (ring/mute) switch
  // mutes Web Audio. Switch the audio session to "playback" and keep re-unlocking on every
  // gesture until the context really runs (it can also be suspended/interrupted again later).
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
  var tag = null;
  function silentTag() {                       // looping silent <audio> = iOS treats the page as media playback
    if (tag) return;
    try {
      var n = 800, w = new Uint8Array(44 + n), dv = new DataView(w.buffer), t = 'RIFF';
      for (var i = 0; i < 4; i++) w[i] = t.charCodeAt(i);
      dv.setUint32(4, 36 + n, true); 'WAVEfmt '.split('').forEach(function (c, i) { w[8 + i] = c.charCodeAt(0); });
      dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
      dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
      'data'.split('').forEach(function (c, i) { w[36 + i] = c.charCodeAt(0); }); dv.setUint32(40, n, true);
      for (i = 44; i < 44 + n; i++) w[i] = 128;
      var bin = ''; for (i = 0; i < w.length; i++) bin += String.fromCharCode(w[i]);
      tag = new Audio('data:audio/wav;base64,' + btoa(bin)); tag.loop = true; tag.volume = 0.01;
      tag.setAttribute('playsinline', '');
    } catch (e) { tag = null; return; }
  }
  function unlock() {
    var c = ctx(); if (!c) return;
    silentTag(); try { if (tag && tag.paused) { var p = tag.play(); if (p && p.catch) p.catch(function () {}); } } catch (e) {}
    try { var b = c.createBuffer(1, 1, 22050), s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start(0); } catch (e) {}
    if (c.state === 'suspended' || c.state === 'interrupted') { try { c.resume(); } catch (e) {} }
  }
  ['touchstart', 'touchend', 'pointerdown', 'click', 'keydown'].forEach(function (ev) { window.addEventListener(ev, unlock, true); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && C && C.state !== 'running') { try { C.resume(); } catch (e) {} } });

  // ---- one voice -------------------------------------------------------
  function tone(f, start, dur, o) {
    o = o || {};
    var n = C.currentTime + start;
    var osc = C.createOscillator(), lp = C.createBiquadFilter(), g = C.createGain();
    osc.type = o.type || 'triangle';
    osc.frequency.setValueAtTime(f, n);
    if (o.sag) osc.frequency.exponentialRampToValueAtTime(f * o.sag, n + dur);
    if (o.vib) {                                    // gentle ocarina vibrato
      var lfo = C.createOscillator(), lg = C.createGain();
      lfo.frequency.value = 5; lg.gain.value = f * o.vib;
      lfo.connect(lg); lg.connect(osc.frequency);
      lfo.start(n); lfo.stop(n + dur + 0.05);
    }
    lp.type = 'lowpass'; lp.Q.value = 0.3;
    lp.frequency.value = o.lp || cutoff();
    var att = o.att || 0.035;
    g.gain.setValueAtTime(0.0001, n);
    g.gain.exponentialRampToValueAtTime(o.vol || 0.25, n + att);
    g.gain.exponentialRampToValueAtTime(0.0001, n + dur);
    osc.connect(lp); lp.connect(g); g.connect(master); g.connect(roomIn);
    osc.start(n); osc.stop(n + dur + 0.05);
  }

  // ocarina phrase + hearth hum underneath
  function phrase(notes, p) {
    notes.forEach(function (f, i) {
      var last = i === notes.length - 1;
      tone(f, i * p.gap, last ? (p.finale ? 0.75 : 0.32) : 0.2,
           { vol: p.vol, vib: 0.004, sag: last ? p.sag : null });
    });
    tone(notes[0] / 2, 0, p.hum, { type: 'sine', vol: p.humVol, att: 0.03, lp: 400 });
  }

  // D minor-ish ladder, high -> low (the "tired" path walks down this)
  var LADDER = [440, 392, 349, 330, 294, 262, 247, 220];

  var SPARK  = { notes: [294, 440], gap: 0.09, vol: 0.28, hum: 0.7, humVol: 0.22 };
  var PUSH   = { notes: [247],      gap: 0,    vol: 0.18, hum: 1.0, humVol: 0.22, sag: 0.97 };
  var FINALE = { notes: [294, 370, 440], gap: 0.13, vol: 0.26, hum: 1.5, humVol: 0.30, finale: true };

  function tired(p) {                    // p: 0 = fresh .. 1 = exhausted
    var idx = Math.round(1 + p * 4);     // walks LADDER[1..5]
    return {
      notes: [LADDER[idx], LADDER[idx + 1]],
      gap: 0.14 + 0.08 * p,
      vol: 0.24 - 0.05 * p,
      hum: 0.7 + 0.3 * p,
      humVol: 0.18 + 0.03 * p,
      sag: p > 0.5 ? 0.97 : null
    };
  }

  // Pick the right chapter for check `cur` of `total`
  function chapter(cur, total) {
    if (cur >= total) return FINALE;
    if (cur === 1) return SPARK;
    if (total >= 4 && cur === total - 1) return PUSH;
    var first = 2, lastMid = total >= 4 ? total - 2 : total - 1;
    var p = lastMid > first ? (cur - first) / (lastMid - first) : 0.5;
    return tired(p);
  }

  window.ProgressionSound = {
    check: function (current, total) {
      if (S.muted || !ctx()) return;
      total = Math.max(1, total | 0);
      current = Math.min(Math.max(1, current | 0), total);
      var ch = chapter(current, total);
      phrase(ch.notes, ch);
    },
    // extra check after the daily goal is reached: one small warm echo of the finale
    bonus: function () {
      if (S.muted || !ctx()) return;
      tone(440, 0, 0.3, { vol: 0.16, vib: 0.004 });
      tone(220, 0, 0.6, { type: 'sine', vol: 0.14, att: 0.03, lp: 400 });
    },
    // a bad treat reached its limit: the finale turned upside down, low and sinking
    bad: function () {
      if (S.muted || !ctx()) return;
      [330, 277, 220].forEach(function (f, i) {
        var last = i === 2;
        tone(f, i * 0.16, last ? 0.7 : 0.22, { vol: 0.22, vib: 0.004, sag: last ? 0.95 : null });
      });
      tone(110, 0, 1.3, { type: 'sine', vol: 0.28, att: 0.03, lp: 400 });
    },
    // day check-in: the "spark" alone
    checkin: function () {
      if (S.muted || !ctx()) return;
      phrase(SPARK.notes, SPARK);
    },
    undo: function () {
      if (S.muted || !ctx()) return;
      tone(330, 0, 0.18, { vol: 0.16, sag: 0.94 });
      tone(165, 0, 0.4, { type: 'sine', vol: 0.12, lp: 400 });
    },
    settings: function (o) {
      if (o) { for (var k in o) S[k] = o[k]; save(); applyLevels(); }
      return S;
    },
    toggleMute: function () { S.muted = !S.muted; save(); applyLevels(); return S.muted; }
  };
})();
