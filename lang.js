/* Momentum language module (6.9.3).
   English is built into index.html / the scripts. Another language is one file  lang/<code>.json :
     { "_meta":    { "name": "Deutsch", "locale": "de-DE" },
       "strings":  { "English text": "Translation", ... },                    // whole texts, exact match
       "patterns": { "Complete {0} times {1}.": "{0}-mal {1} erledigen." } }   // texts with changing parts ({0} {1} ... are kept / translated on their own)
   lang/en.json lists every English text (reference / template for a new language). A new language = copy it to lang/<code>.json,
   translate the right-hand side and add the code + name to LANGS below.
   Texts the user typed (task names, categories, descriptions) are not in these files and are never translated.
   The choice is stored in localStorage "ps_lang" (part of Export setup, like the theme). Changing it applies at once.
   API: LANG.T(text) translates one text (for confirm() etc.), LANG.locale() = date locale, LANG.set(code), LANG.list, LANG.code */
(function () {
  const LANGS = [['en', 'English'], ['de', 'Deutsch']];
  const KEY = 'ps_lang';
  let code = 'en', meta = {}, S = Object.create(null), P = [];
  const TXT = new WeakMap(), ATT = new WeakMap();   // node / element -> {original, translated}
  const ATTRS = ['title', 'placeholder', 'aria-label'];
  const SKIP = 'script,style,textarea,input,.task:not(.ach) .nm,.cn1,.cn,.ccat,.cat>span:first-child,.crow,#dtName,.mtxt b,.who';   // user-typed texts
  const norm = s => s.replace(/\s+/g, ' ').trim();
  const esc = s => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');

  function build(d) {
    S = Object.create(null); P = [];
    Object.keys(d.strings || {}).forEach(k => { S[k] = d.strings[k]; });
    Object.keys(d.patterns || {}).forEach(k => {
      const parts = k.split(/\{\d+\}/), re = new RegExp('^' + parts.map(esc).join('([\\s\\S]+?)') + '$');
      P.push({ re, to: d.patterns[k], n: parts.join('').length });
    });
    P.sort((a, b) => b.n - a.n);
  }
  function tr(s) {
    if (code === 'en' || !s) return s;
    if (S[s] !== undefined) return S[s];
    for (const p of P) {
      const m = p.re.exec(s);
      if (m) return p.to.replace(/\{(\d+)\}/g, (_, i) => { const c = m[+i + 1]; return c === undefined ? '' : tr(c); });
    }
    return s;
  }
  const T = s => { if (code === 'en' || typeof s !== 'string') return s; const r = tr(s); return r !== s ? r : tr(norm(s)); };

  function doText(n) {
    const v = n.nodeValue; if (!v || !/[A-Za-z]/.test(v)) return;
    const o = TXT.get(n); if (o && v === o.t) return;
    const p = n.parentElement; if (p && p.closest(SKIP)) return;
    const eng = norm(v), t = tr(eng);
    if (t === eng) { if (o) TXT.delete(n); return; }
    const nv = v.match(/^\s*/)[0] + t + v.match(/\s*$/)[0];
    TXT.set(n, { e: v, t: nv }); n.nodeValue = nv;
  }
  function doAttr(el) {
    if (el.closest && el.closest(SKIP.replace('input,', ''))) return;
    let rec = ATT.get(el);
    ATTRS.forEach(a => {
      const v = el.getAttribute(a); if (!v) return;
      const o = rec && rec[a]; if (o && v === o.t) return;
      const eng = norm(v), t = tr(eng);
      if (t === eng) { if (o) delete rec[a]; return; }
      if (!rec) { rec = {}; ATT.set(el, rec); }
      rec[a] = { e: v, t }; el.setAttribute(a, t);
    });
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1) return;
    doAttr(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) { if (n.nodeType === 3) doText(n); else doAttr(n); }
  }
  function restore() {   // back to the English originals
    const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) {
      if (n.nodeType === 3) { const o = TXT.get(n); if (o && n.nodeValue === o.t) n.nodeValue = o.e; TXT.delete(n); }
      else { const r = ATT.get(n); if (r) { Object.keys(r).forEach(a => { if (n.getAttribute(a) === r[a].t) n.setAttribute(a, r[a].e); }); ATT.delete(n); } }
    }
  }
  let obs = null;
  function watch() {
    if (obs) return;
    obs = new MutationObserver(ms => {
      for (const m of ms) {
        if (m.type === 'childList') m.addedNodes.forEach(walk);
        else if (m.type === 'characterData') doText(m.target);
        else if (m.type === 'attributes') doAttr(m.target);
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  async function load(c) {
    if (c === 'en') return { _meta: { locale: 'en-GB' }, strings: {}, patterns: {} };
    const r = await fetch('lang/' + c + '.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('lang ' + c);
    return r.json();
  }
  async function set(c, save) {
    if (!LANGS.some(l => l[0] === c)) c = 'en';
    let d; try { d = await load(c); } catch (e) { c = 'en'; d = await load('en'); }
    restore(); code = c; meta = d._meta || {}; build(d);
    document.documentElement.lang = c;
    if (save !== false) { try { localStorage.setItem(KEY, c); } catch (e) {} }
    if (document.body) walk(document.documentElement);
    watch();
    try { if (typeof window.render === 'function' && document.body) window.render(); } catch (e) {}
    document.dispatchEvent(new CustomEvent('langchange', { detail: c }));
  }
  window.LANG = { list: LANGS, get code() { return code; }, T, set: c => set(c, true), locale: () => meta.locale || 'en-GB' };
  window.T = T;
  let stored = 'en'; try { stored = localStorage.getItem(KEY) || 'en'; } catch (e) {}
  if (stored !== 'en') {
    const go = () => set(stored, false);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  }
})();
