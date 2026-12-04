/* =====================================================================
   Module: Firebase backup (6.8.0, Google sign-in 6.9.0)
   ---------------------------------------------------------------------
   Copies tasks + days to Firestore every time the app saves, plus one
   backup per day. Nothing visual is added; the existing status line only
   speaks up when the backup switches on, fails, or is run by hand.

   Needs NO Firebase SDK - it talks to the Firebase REST API directly
   (anonymous sign-in + Firestore), so it also works from the plain
   offline web app. Without a config the module does nothing at all.

   Config - firebase-config.json next to index.html:
     { "enabled": true, "apiKey": "...", "projectId": "...", "googleClientId": "...apps.googleusercontent.com" }
   (apiKey + projectId: Firebase console > Project settings > Your apps;
    googleClientId: Authentication > Sign-in method > Google > Web SDK configuration > Web client ID).
   Mom's copy ships its own file; the iPhone / NAS copy keeps empty values = off.

   Google sign-in (6.9.0): only offered when googleClientId is set. Settings > "Cloud backup" shows the
   Google button. The Google account is LINKED to the device's existing anonymous identity, so the uid (and its
   whitelist entry + old backups) stays the same; signing in on a second device with the same Google account
   gives that device the same uid, so every device sees the same backup.

   Where the data goes (per anonymous user):
     users/<uid>/backups/latest              newest state
     users/<uid>/backups/daily-YYYY-MM-DD    first state seen each day
   Fields: tasks (CSV text), days (CSV text), savedAt, version, device.

   By hand (browser console):
     Momentum.firebase.state()          what it is doing
     Momentum.firebase.backupNow()      upload right now
     Momentum.firebase.fetchLatest()    read the newest backup (no changes)
     Momentum.firebase.restoreLatest()  replace this device's data, reload

   Switch off on this device:  Momentum.modules.enable('firebase', false)
   ===================================================================== */
Momentum.module({
  id: 'firebase',
  name: 'Firebase backup',
  setup(app) {
    const AUTH_KEY = 'fb.auth', CFG_KEY = 'fb.cfg', DAILY_KEY = 'fb.lastDaily', PAUSE_KEY = 'fb.paused', SYNCED = 'fb.syncUid', CLOUD_KEY = 'fb.cloudAt', MIG = 'fb.mig698';   // not ps_* on purpose: kept out of Export setup
    const DELAY = 8000, MIN_GAP = 20000, MAX_BODY = 900000;
    let cfg = null, auth = null, timer = 0, busy = false, pending = false, lastHash = '', lastUp = 0, announced = false, stopped = false;
    let st = { configured: false, signedIn: false, google: false, email: '', lastBackup: null, lastError: null };

    const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} return null; };
    const tell = t => { try { app.core.status && app.core.status(t); } catch (e) {} };
    const fail = (where, e) => { st.lastError = where + ': ' + (e && e.message || e); console.warn('[firebase]', st.lastError); };
    const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return s.length + ':' + h; };
    const dayKey = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); };
    const device = () => /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'Desktop';

    async function loadCfg() {
      let c = null;
      try { const r = await fetch('firebase-config.json?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) { c = await r.json(); ls(CFG_KEY, JSON.stringify(c)); } } catch (e) {}
      if (!c) { try { c = JSON.parse(ls(CFG_KEY) || 'null'); } catch (e) {} }   // offline: last known config
      return c && c.enabled !== false && c.apiKey && c.projectId ? c : null;
    }

    /* ---- anonymous sign-in (kept per device; refreshed with the refresh token) ---- */
    const saveAuth = a => { auth = a; ls(AUTH_KEY, JSON.stringify(a)); st.signedIn = true; st.google = !!a.google; st.email = a.email || ''; };
    async function token() {
      if (!auth) { try { auth = JSON.parse(ls(AUTH_KEY) || 'null'); } catch (e) { auth = null; } }
      if (auth && auth.idToken && auth.exp > Date.now() + 60000) return auth;
      if (auth && auth.refreshToken) {   // never sign in anew while a refresh token exists - a new identity would orphan the old backups
        const r = await fetch('https://securetoken.googleapis.com/v1/token?key=' + cfg.apiKey, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(auth.refreshToken) });
        const j = await r.json(); if (!r.ok) throw new Error('refresh ' + (j.error && j.error.message || r.status));
        saveAuth(Object.assign({}, auth, { uid: j.user_id, idToken: j.id_token, refreshToken: j.refresh_token, exp: Date.now() + (+j.expires_in || 3600) * 1000 }));
        return auth;
      }
      const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + cfg.apiKey, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }) });
      const j = await r.json(); if (!r.ok) throw new Error('sign-in ' + (j.error && j.error.message || r.status));
      saveAuth({ uid: j.localId, idToken: j.idToken, refreshToken: j.refreshToken, exp: Date.now() + (+j.expiresIn || 3600) * 1000 });
      return auth;
    }

    /* ---- Firestore REST ---- */
    const docUrl = (uid, id) => 'https://firestore.googleapis.com/v1/projects/' + cfg.projectId + '/databases/(default)/documents/users/' + uid + '/backups/' + id;
    async function put(a, id, f) {
      const at = new Date().toISOString();
      const body = JSON.stringify({ fields: {
        tasks: { stringValue: f.tasks }, days: { stringValue: f.days }, settings: { stringValue: f.settings || '' },
        savedAt: { timestampValue: at },
        version: { stringValue: String(app.core.version || '') }, device: { stringValue: device() } } });
      if (body.length > MAX_BODY) throw new Error('data too large for one Firestore document (' + Math.round(body.length / 1024) + ' KB)');
      const r = await fetch(docUrl(a.uid, id), { method: 'PATCH', keepalive: body.length < 60000,   // keepalive: lets the upload finish while the app is being closed
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + a.idToken }, body });
      if (!r.ok) { let m = r.status; try { m += ' ' + (await r.json()).error.message; } catch (e) {} throw new Error('write ' + id + ' ' + m); }
      return at;
    }

    /* 6.9.4: only the daily goal targets and the sound settings travel with the backup (language, theme, icons and the name stay on the device) */
    function settingsJson() {
      let q = {}; try { q = JSON.parse(ls('ps_settings')) || {}; } catch (e) {}
      const o = {}; if (q.dailyTarget >= 0) o.dailyTarget = q.dailyTarget; if (q.bad && q.bad.dailyTarget >= 0) o.badTarget = q.bad.dailyTarget;
      const snd = ls('progression.sound.settings'); if (snd) o.sound = snd;
      return Object.keys(o).length ? JSON.stringify(o) : '';
    }
    function applySettings(js) {
      if (!js) return; let o; try { o = JSON.parse(js); } catch (e) { return; }
      let q = {}; try { q = JSON.parse(ls('ps_settings')) || {}; } catch (e) {}
      if (o.dailyTarget >= 0) q.dailyTarget = o.dailyTarget;
      if (o.badTarget >= 0) { q.bad = q.bad || {}; q.bad.dailyTarget = o.badTarget; }
      ls('ps_settings', JSON.stringify(q));
      if (o.sound) ls('progression.sound.settings', o.sound);
    }

    async function upload(force) {
      if (stopped || !cfg || ls(PAUSE_KEY) === '1') return;   // paused = signed out of Google on purpose
      if (busy) { pending = true; return; }
      const f = { tasks: ls('ps_csv_v2') || '', days: ls('ps_days_v1') || '', settings: settingsJson() };
      if (!f.tasks) return;
      if (unsynced()) {   // 6.9.8: a device that never synced with this Google account first looks at what the cloud holds
        let ok = false; try { ok = await gate(); } catch (e) { fail('gate', e); }
        if (!ok) return;
      }
      const h = hash(f.tasks + '\u0001' + f.days + '\u0001' + f.settings), day = dayKey(), needDaily = ls(DAILY_KEY) !== day;
      if (!force && h === lastHash && !needDaily) return;
      busy = true; pending = false;
      try {
        const a = await token();
        if (force || h !== lastHash) { ls(CLOUD_KEY, await put(a, 'latest', f)); if (a.google) ls(SYNCED, a.uid); }
        if (needDaily) { await put(a, 'daily-' + day, f); ls(DAILY_KEY, day); }
        lastHash = h; lastUp = Date.now(); st.lastBackup = new Date().toISOString(); st.lastError = null;
        if (!announced) { announced = true; tell('☁ Firebase backup is on'); }
      } catch (e) {
        fail('backup', e); pending = true;
        tell('⚠ Firebase backup failed (' + (navigator.onLine ? String(e.message || e).slice(0, 60) : 'offline') + ') - will retry');
      } finally { busy = false; }
    }

    function schedule(now) {
      clearTimeout(timer);
      const wait = now ? 0 : Math.max(DELAY, lastUp + MIN_GAP - Date.now());
      timer = setTimeout(() => { timer = 0; upload(false); }, wait);
    }

    /* ---- Google sign-in (6.9.0): Google Identity Services gives an ID token, Firebase turns it into the Firebase user ---- */
    let gisP = null;
    const loadGis = () => gisP || (gisP = new Promise((res, rej) => {
      if (window.google && google.accounts && google.accounts.id) return res();
      const sc = document.createElement('script'); sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true;
      sc.onload = () => res(); sc.onerror = () => { gisP = null; rej(new Error('Google sign-in could not load (offline?)')); };
      document.head.appendChild(sc);
    }));
    const storedAuth = () => { if (auth) return auth; try { return JSON.parse(ls(AUTH_KEY) || 'null'); } catch (e) { return null; } };
    async function googleSignIn(cred) {
      const idp = extra => fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=' + cfg.apiKey, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ postBody: 'id_token=' + encodeURIComponent(cred) + '&providerId=google.com', requestUri: location.origin, returnIdpCredential: true, returnSecureToken: true }, extra)) })
        .then(async r => ({ ok: r.ok, j: await r.json() }));
      const have = storedAuth(); let res = null;
      if (have && have.refreshToken && !have.google) {   // link Google to the current anonymous identity: same uid, same whitelist entry, old backups stay
        let a = null; try { a = await token(); } catch (e) {}
        if (a) res = await idp({ idToken: a.idToken });
      }
      const good = r => !!(r && r.ok && r.j && r.j.idToken && r.j.localId && r.j.refreshToken);   // 6.9.9: a 200 answer without tokens (e.g. "needs confirmation") is not a sign-in
      if (!good(res)) res = await idp({});   // this Google account already belongs to an identity (another device): plain sign-in = that uid
      if (!good(res)) throw new Error('Google sign-in ' + (res.j && res.j.error && res.j.error.message || (res.j && res.j.needConfirmation ? 'needs confirmation' : 'incomplete answer')));
      const j = res.j;
      saveAuth({ uid: j.localId, idToken: j.idToken, refreshToken: j.refreshToken, exp: Date.now() + (+j.expiresIn || 3600) * 1000, email: j.email || '', name: j.displayName || '', google: true });
      ls(PAUSE_KEY, null); lastHash = ''; st.lastError = null;
    }
    function googleSignOut() {
      if (!confirm('Sign out of Google on this device?\n\nBacking up stops here until you sign in again. Your backups in the cloud are kept.')) return;
      ls(AUTH_KEY, null); auth = null; st.signedIn = false; st.google = false; st.email = ''; ls(PAUSE_KEY, '1'); clearTimeout(timer);
      try { window.google && google.accounts && google.accounts.id.disableAutoSelect(); } catch (e) {}
      refreshUI(); renderBtn();
    }

    /* "Cloud backup" box at the end of Settings (only when firebase-config.json has a googleClientId) */
    const $id = i => document.getElementById(i);
    function mountUI() {
      const body = $id('setbody'); if (!body || $id('fbsec')) return;
      const sec = document.createElement('details'); sec.className = 'setsec'; sec.id = 'fbsec'; sec.hidden = true;
      sec.innerHTML = '<summary>Cloud backup</summary><p class="note" id="fbmsg"></p><div id="fbgbtn" style="margin-bottom:8px"></div>'
        + '<div class="btns" style="justify-content:flex-start"><button type="button" class="btn" id="fbout" hidden>Sign out of Google</button></div>'
        + '<div class="btns" style="justify-content:flex-start"><button type="button" class="btn" id="fbrestore" hidden>Restore from cloud</button><button type="button" class="btn danger" id="fbfresh">Start fresh on this device</button></div>'
        + '<p class="note">Restore replaces the data on this device with your cloud backup. Start fresh empties this device only; the cloud copy stays.</p>'
        + '<p class="note" id="fbuid" style="user-select:all;-webkit-user-select:all;word-break:break-all"></p>';
      body.appendChild(sec); $id('fbout').onclick = googleSignOut;
      $id('fbrestore').onclick = async () => { try { await restoreLatest(); } catch (e) { fail('restore', e); tell('⚠ ' + String(e.message || e).slice(0, 60)); } };
      $id('fbfresh').onclick = startFresh;
    }
    function refreshUI(extraMsg) {
      mountUI(); const sec = $id('fbsec'); if (!sec) return;
      const on = !!(cfg && cfg.googleClientId); sec.hidden = !on; if (!on) return;
      const a = storedAuth(), g = !!(a && a.google), paused = ls(PAUSE_KEY) === '1';
      const blocked = /\b(403|PERMISSION)/i.test(st.lastError || '');
      const tt = window.T || (x => x);   // 6.9.3: language module
      $id('fbmsg').textContent = extraMsg || tt(g ? 'Signed in as ' + (a.email || 'your Google account') + '. Backups go to your account and are the same on every device you sign in on.'
        : paused ? 'Signed out. Sign in with Google to back up again.' : 'Backing up anonymously. Sign in with Google to use the same backup on every device.')
        + (blocked ? ' ' + tt('Backup is blocked: this account is not on the allowed list yet. Send the ID below to the admin.') : '');
      $id('fbout').hidden = !g; $id('fbrestore').hidden = !a;
      $id('fbuid').textContent = a && a.uid ? 'ID: ' + a.uid : '';
    }
    async function renderBtn() {
      const el = $id('fbgbtn'); if (!el) return; el.innerHTML = '';
      if (!cfg || !cfg.googleClientId || (storedAuth() || {}).google) return;
      try {
        await loadGis();
        google.accounts.id.initialize({ client_id: cfg.googleClientId, auto_select: false, callback: async r => {
          try { refreshUI('Signing in…'); await googleSignIn(r.credential); tell('☁ Signed in with Google'); refreshUI(); renderBtn(); schedule(true); checkCloud(true); }
          catch (e) { fail('google', e); refreshUI('Sign-in failed: ' + String(e.message || e).slice(0, 90)); }
        } });
        google.accounts.id.renderButton(el, { type: 'standard', theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', width: Math.min(280, el.clientWidth || 280) });
      } catch (e) { fail('google-load', e); refreshUI(String(e.message || e)); }
    }
    const bSet = document.getElementById('bSettings');
    const onSettings = () => { refreshUI(); setTimeout(renderBtn, 150); };   // after the window is open, so the button gets its width
    if (bSet) bSet.addEventListener('click', onSettings);

    /* ---- public helpers (console) ---- */
    async function fetchLatest(soft) {
      if (!cfg) throw new Error('Firebase is not configured');
      const a = await token(), r = await fetch(docUrl(a.uid, 'latest'), { headers: { Authorization: 'Bearer ' + a.idToken } });
      if (soft && r.status === 404) return null;
      if (!r.ok) throw new Error('read ' + r.status);
      const d = (await r.json()).fields || {};
      return { settings: d.settings && d.settings.stringValue || '', tasks: d.tasks && d.tasks.stringValue || '', days: d.days && d.days.stringValue || '', savedAt: d.savedAt && d.savedAt.timestampValue, version: d.version && d.version.stringValue, device: d.device && d.device.stringValue };
    }
    async function restoreLatest(skipAsk) {
      const b = await fetchLatest();
      if (!b.tasks) throw new Error('the backup is empty');
      const tt = window.T || (x => x);
      if (!skipAsk && !confirm(tt('Replace the data on this device with the backup from ' + new Date(b.savedAt).toLocaleString() + ' (' + (b.device || '?') + ')? Changes made here since then are lost.'))) return false;
      ls('ps_csv_v2', b.tasks); ls('ps_days_v1', b.days); applySettings(b.settings);
      ls(CLOUD_KEY, b.savedAt); const a = storedAuth(); if (a && a.google) ls(SYNCED, a.uid); location.reload(); return true;
    }

    /* ---- 6.9.8: a newer cloud copy (written by another device) is offered in a banner, never loaded without a tap ---- */
    const unsynced = () => { const a = storedAuth(); return !!(a && a.google) && ls(SYNCED) !== a.uid; };   // signed in with Google, but this device never backed up / restored under this account
    async function gate() {   // true = this device may upload
      const b = await fetchLatest(true);
      if (!b || !b.tasks) { const a = storedAuth(); ls(SYNCED, a.uid); return true; }   // nothing in the cloud yet: this device starts the backup
      showBanner(b, true); return false;
    }
    function showBanner(b, first) {
      if (!document.body) return;
      const old = $id('fbbanner'); if (old) old.remove();
      const tt = window.T || (x => x);
      const when = new Date(b.savedAt).toLocaleString((window.LANG && LANG.locale()) || undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const el = document.createElement('div'); el.id = 'fbbanner'; el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:8px;right:8px;top:calc(8px + env(safe-area-inset-top,0px));z-index:9999;background:#2a1f55;color:#fff;border:1px solid #8a6cff;border-radius:12px;padding:10px 12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:14px;box-shadow:0 4px 18px rgba(0,0,0,.45)';
      const t = document.createElement('span'); t.style.cssText = 'flex:1 1 200px';
      t.textContent = tt('Newer data from ' + (b.device || 'another device') + ', saved ' + when + '. Load it?');
      const mk = (label, fn) => { const x = document.createElement('button'); x.type = 'button'; x.className = 'btn'; x.textContent = tt(label); x.onclick = fn; return x; };
      el.append(t,
        mk('Load', async () => { try { await restoreLatest(first && !(ls('ps_csv_v2') || '').trim()); } catch (e) { fail('restore', e); tell('⚠ ' + String(e.message || e).slice(0, 60)); } }),
        mk(first ? 'Later' : 'Not now', () => { if (!first) ls(CLOUD_KEY, b.savedAt); el.remove(); }));
      document.body.appendChild(el);
    }
    let lastCheck = 0;
    async function checkCloud(force) {
      const a = storedAuth();
      if (stopped || !cfg || !a || !a.google || ls(PAUSE_KEY) === '1' || !navigator.onLine || busy) return;
      if (!force && Date.now() - lastCheck < 30000) return; lastCheck = Date.now();
      try {
        const b = await fetchLatest(true), first = unsynced();
        if (!b || !b.tasks || !b.savedAt) { if (first) { ls(SYNCED, a.uid); schedule(true); } return; }
        if (first) { showBanner(b, true); return; }
        const mine = ls(CLOUD_KEY);
        if (!mine) { ls(CLOUD_KEY, b.savedAt); return; }   // set up before 6.9.8: take the current cloud state as known
        if (Date.parse(b.savedAt) > Date.parse(mine) + 1000) showBanner(b, false);
      } catch (e) { fail('check', e); }
    }
    function startFresh() {
      const tt = window.T || (x => x);
      if (!confirm(tt('Delete all data on this device and start empty? The cloud backup is not touched.'))) return;
      try { Object.keys(localStorage).forEach(k => { if (/^ps_|^progression\./.test(k) && k !== 'ps_theme' && k !== 'ps_lang' && k !== 'ps_name' && k !== 'ps_easy' && k !== 'ps_daystart') localStorage.removeItem(k); }); } catch (e) {}
      ls(CLOUD_KEY, null); ls(SYNCED, null); location.reload();
    }
    window.Momentum.firebase = {
      state: () => Object.assign({ uid: auth && auth.uid || null, pending, online: navigator.onLine, paused: ls(PAUSE_KEY) === '1' }, st),
      backupNow: async () => { await upload(true); tell(st.lastError ? '⚠ Firebase backup failed' : '☁ Firebase backup saved'); return st; },
      fetchLatest, restoreLatest, checkCloud, startFresh
    };

    /* ---- wiring ---- */
    app.on('data:saved', () => { if (cfg) schedule(false); });
    const onOnline = () => { if (pending) schedule(true); };
    const onVis = () => { if (document.hidden) { if (timer) { clearTimeout(timer); timer = 0; upload(false); } } else { if (pending) schedule(true); checkCloud(false); } };
    addEventListener('online', onOnline); document.addEventListener('visibilitychange', onVis);
    loadCfg().then(c => { if (stopped) return; cfg = c; st.configured = !!c; { const x = storedAuth(); if (x && x.google && !(x.uid && x.refreshToken)) { ls(AUTH_KEY, null); auth = null; } }   // 6.9.9: drop a broken half sign-in so the Google button comes back
       document.documentElement.classList.toggle('cloud', !!(c && c.googleClientId));   // cloud build: the NAS upload button is hidden
       const a0 = storedAuth(); if (a0) { st.signedIn = true; st.google = !!a0.google; st.email = a0.email || ''; } if (c) {
        if (!ls(MIG)) { ls(MIG, '1'); if (a0 && a0.google && ls('fb.lastDaily')) ls(SYNCED, a0.uid); }   // one-time: a device that already backed up with Google before 6.9.8 counts as synced
        schedule(false); checkCloud(true);
      } refreshUI(); });   // first upload ~8 s after start (also takes the daily backup)

    return () => { stopped = true; clearTimeout(timer); removeEventListener('online', onOnline); document.removeEventListener('visibilitychange', onVis); if (bSet) bSet.removeEventListener('click', onSettings); const fs = document.getElementById('fbsec'); if (fs) fs.remove(); delete window.Momentum.firebase; };
  }
});
