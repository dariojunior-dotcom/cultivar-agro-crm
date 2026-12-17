/* Cultivar Agro: interface offline; nunca armazena respostas de APIs. */
const CACHE='cultivar-shell-v14-oportunidades1';
const absolute=p=>new URL(p,self.registration.scope).href;
const CORE=['index.html','offline.js'].map(absolute);
const OPTIONAL=['manifest.webmanifest','icons/cultivar.svg','icons/cultivar-apple.png','Cultivar_logo.png'].map(absolute);
const LIBS=['https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js','https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js','https://unpkg.com/leaflet@1.9.4/dist/leaflet.js','https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'];
async function store(c,url){const r=await network(new Request(url,{cache:'reload'}),8000);if(!r.ok)throw Error('HTTP '+r.status+' '+url);await c.put(url,r);}
self.addEventListener('install',e=>e.waitUntil((async()=>{const c=await caches.open(CACHE);await Promise.all(CORE.map(u=>store(c,u)));await Promise.allSettled([...OPTIONAL,...LIBS].map(u=>store(c,u)));await self.skipWaiting()})()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
async function cached(c,key){return await c.match(key,{ignoreSearch:true})||await caches.match(key,{ignoreSearch:true});}
async function network(req,ms=12000){const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),ms);try{return await fetch(req,{signal:controller.signal})}finally{clearTimeout(timer)}}
self.addEventListener('fetch',e=>{const req=e.request;if(req.method!=='GET')return;const u=new URL(req.url);const local=u.origin===self.location.origin;
if(local&&req.mode==='navigate'&&[absolute(''),absolute('index.html')].some(p=>new URL(p).pathname===u.pathname)){e.respondWith((async()=>{const c=await caches.open(CACHE);try{const r=await network(new Request(req,{cache:'no-store'}));if(r.ok&&r.headers.get('content-type')?.includes('text/html')){await c.put(CORE[0],r.clone());return r}if(r.ok)return r;}catch{}return await cached(c,CORE[0])||Response.error()})());return;}
const key=[...CORE,...OPTIONAL,...LIBS].find(p=>{const a=new URL(p);return a.origin===u.origin&&a.pathname===u.pathname});if(!key)return;
e.respondWith((async()=>{const c=await caches.open(CACHE);const hit=await cached(c,key);if(hit)return hit;try{const r=await network(req);if(r.ok||r.type==='opaque')await c.put(key,r.clone());return r}catch{return Response.error()}})());
});
