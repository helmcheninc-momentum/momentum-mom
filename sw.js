// build: 6.9.17  (updated by make-mobile-zip.bat - a changed sw.js makes the phone fetch the new version)
/* Offline mode for the Progression System.
   The phone keeps a copy of every file listed below and always starts from that copy (fast, works offline).
   When the little server (a-Shell) is running, the copy is refreshed in the background: a new version shows from the next start.
   New version: raise APP_VERSION in version.js, run make-mobile-zip.bat, unzip on the phone, open the app once with the server running. */
importScripts('version.js','files.js');   // APP_VERSION + FILES (files.js is rebuilt by make-mobile-zip.bat - new icons are picked up automatically)
const VERSION='ps-offline-'+self.APP_VERSION;
const FILES=self.FILES;
self.addEventListener('install',e=>{
  e.waitUntil(caches.open(VERSION).then(c=>Promise.all(FILES.map(f=>c.add(new Request(f,{cache:'reload'})).catch(()=>{})))).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==VERSION).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',e=>{
  const r=e.request;if(r.method!=='GET')return;
  const url=new URL(r.url);
  if(url.origin!==location.origin){   // Google fonts: use the saved copy, fetch once when online
    if(!/(^|\.)(googleapis|gstatic)\.com$/.test(url.hostname)||/(firestore|identitytoolkit|securetoken)\./.test(url.hostname))return;   // 6.8.2: Firebase calls always go to the network, never into the cache
    e.respondWith(caches.open(VERSION).then(c=>c.match(r).then(hit=>hit||fetch(r).then(res=>{c.put(r,res.clone());return res}).catch(()=>new Response('',{status:504})))));
    return;
  }
  if(url.pathname.endsWith('.csv')||url.pathname.endsWith('firebase-config.json')){   // data files: always the newest copy from the server, the saved copy only when offline
    e.respondWith(fetch(r,{cache:'no-store'}).then(res=>{if(res.ok){const k=res.clone();caches.open(VERSION).then(c=>c.put(url.pathname.split('/').pop(),k))}return res}).catch(()=>caches.open(VERSION).then(c=>c.match(url.pathname.split('/').pop())).then(h=>h||new Response('',{status:504}))));
    return;
  }
  /* own files: answer at once from the saved copy (fast, and never waits for a sleeping a-Shell);
     when the server runs, the copy is refreshed in the background and used from the next start */
  e.respondWith(caches.open(VERSION).then(c=>c.match(r,{ignoreSearch:true}).then(hit=>{
    const net=fetch(r).then(res=>{if(res.ok)c.put(r,res.clone());return res}).catch(()=>null);
    if(hit){e.waitUntil(net);return hit}
    return net.then(res=>res||(r.mode==='navigate'?c.match('index.html'):new Response('',{status:504})));
  })));
});
