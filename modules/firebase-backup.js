/* =====================================================================
   Module: Firebase backup (6.8.0)
   ---------------------------------------------------------------------
   Copies tasks + days to Firestore every time the app saves, plus one
   backup per day. Nothing visual is added; the existing status line only
   speaks up when the backup switches on, fails, or is run by hand.

   Needs NO Firebase SDK - it talks to the Firebase REST API directly
   (anonymous sign-in + Firestore), so it also works from the plain
   offline web app. Without a config the module does nothing at all.

   Config - firebase-config.json next to index.html:
     { "enabled": true, "apiKey": "...", "projectId": "..." }
   (both values are in the Firebase console > Project settings > Your apps).
   Mom's copy ships its own file; this copy keeps empty values = off.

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
    const AUTH_KEY = 'fb.auth', CFG_KEY = 'fb.cfg', DAILY_KEY = 'fb.lastDaily';   // not ps_* on purpose: kept out of Export setup
    const DELAY = 8000, MIN_GAP = 20000, MAX_BODY = 900000;
    let cfg = null, auth = null, timer = 0, busy = false, pending = false, lastHash = '', lastUp = 0, announced = false, stopped = false;
    let st = { configured: false, signedIn: false, lastBackup: null, lastError: null };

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
    const saveAuth = a => { auth = a; ls(AUTH_KEY, JSON.stringify(a)); st.signedIn = true; };
    async function token() {
      if (!auth) { try { auth = JSON.parse(ls(AUTH_KEY) || 'null'); } catch (e) { auth = null; } }
      if (auth && auth.idToken && auth.exp > Date.now() + 60000) return auth;
      if (auth && auth.refreshToken) {   // never sign in anew while a refresh token exists - a new identity would orphan the old backups
        const r = await fetch('https://securetoken.googleapis.com/v1/token?key=' + cfg.apiKey, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(auth.refreshToken) });
        const j = await r.json(); if (!r.ok) throw new Error('refresh ' + (j.error && j.error.message || r.status));
        saveAuth({ uid: j.user_id, idToken: j.id_token, refreshToken: j.refresh_token, exp: Date.now() + (+j.expires_in || 3600) * 1000 });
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
      const body = JSON.stringify({ fields: {
        tasks: { stringValue: f.tasks }, days: { stringValue: f.days },
        savedAt: { timestampValue: new Date().toISOString() },
        version: { stringValue: String(app.core.version || '') }, device: { stringValue: device() } } });
      if (body.length > MAX_BODY) throw new Error('data too large for one Firestore document (' + Math.round(body.length / 1024) + ' KB)');
      const r = await fetch(docUrl(a.uid, id), { method: 'PATCH', keepalive: body.length < 60000,   // keepalive: lets the upload finish while the app is being closed
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + a.idToken }, body });
      if (!r.ok) { let m = r.status; try { m += ' ' + (await r.json()).error.message; } catch (e) {} throw new Error('write ' + id + ' ' + m); }
    }

    async function upload(force) {
      if (stopped || !cfg) return;
      if (busy) { pending = true; return; }
      const f = { tasks: ls('ps_csv_v2') || '', days: ls('ps_days_v1') || '' };
      if (!f.tasks) return;
      const h = hash(f.tasks + '\u0001' + f.days), day = dayKey(), needDaily = ls(DAILY_KEY) !== day;
      if (!force && h === lastHash && !needDaily) return;
      busy = true; pending = false;
      try {
        const a = await token();
        if (force || h !== lastHash) await put(a, 'latest', f);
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

    /* ---- public helpers (console) ---- */
    async function fetchLatest() {
      if (!cfg) throw new Error('Firebase is not configured');
      const a = await token(), r = await fetch(docUrl(a.uid, 'latest'), { headers: { Authorization: 'Bearer ' + a.idToken } });
      if (!r.ok) throw new Error('read ' + r.status);
      const d = (await r.json()).fields || {};
      return { tasks: d.tasks && d.tasks.stringValue || '', days: d.days && d.days.stringValue || '', savedAt: d.savedAt && d.savedAt.timestampValue, version: d.version && d.version.stringValue, device: d.device && d.device.stringValue };
    }
    async function restoreLatest() {
      const b = await fetchLatest();
      if (!b.tasks) throw new Error('the backup is empty');
      if (!confirm('Replace the data on this device with the backup from ' + new Date(b.savedAt).toLocaleString() + ' (' + (b.device || '?') + ')?')) return false;
      ls('ps_csv_v2', b.tasks); ls('ps_days_v1', b.days); location.reload(); return true;
    }
    window.Momentum.firebase = {
      state: () => Object.assign({ uid: auth && auth.uid || null, pending, online: navigator.onLine }, st),
      backupNow: async () => { await upload(true); tell(st.lastError ? '⚠ Firebase backup failed' : '☁ Firebase backup saved'); return st; },
      fetchLatest, restoreLatest
    };

    /* ---- wiring ---- */
    app.on('data:saved', () => { if (cfg) schedule(false); });
    const onOnline = () => { if (pending) schedule(true); };
    const onVis = () => { if (document.hidden) { if (timer) { clearTimeout(timer); timer = 0; upload(false); } } else if (pending) schedule(true); };
    addEventListener('online', onOnline); document.addEventListener('visibilitychange', onVis);
    loadCfg().then(c => { if (stopped) return; cfg = c; st.configured = !!c; if (c) schedule(false); });   // first upload ~8 s after start (also takes the daily backup)

    return () => { stopped = true; clearTimeout(timer); removeEventListener('online', onOnline); document.removeEventListener('visibilitychange', onVis); delete window.Momentum.firebase; };
  }
});
