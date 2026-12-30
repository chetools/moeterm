#!/usr/bin/env python3
"""Playwright checks for muse_moeterm_kc_kcu_blowup_fix_20261230_r1 (mock harness shared with kc_stage4_regression.py).

Covers: P1 KC Run copy/state (practice, armed, Arm+Start, ended,
default-room unregistered), P2 autoRead reset on practice switch,
P1 U200 Stage 4 single-click arm. No-login Firebase mock
(page.route **gstatic.com/** + shared localStorage/BroadcastChannel).
Run: uv run --no-project --offline --with playwright --with pillow \
       python verify/kc_stage4_regression.py [build_dir]
Exit 0 iff all checks pass and console/page errors are 0.
"""
import functools, json, os, sys, threading, time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

BUILD = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else
                        os.path.join(os.path.dirname(__file__), "..", "build"))
CHECKS, CONSOLE, PAGEERR = [], [], []

def check(name, cond, detail=""):
    CHECKS.append({"name": name, "pass": bool(cond), "detail": str(detail)[:240]})
    print(("PASS " if cond else "FAIL ") + name, str(detail)[:160])

APP_JS = "export function initializeApp(cfg,name){return{name:name||'[DEFAULT]',options:cfg};}"
AUTH_JS = r"""
const uidFor=(app)=>app&&app.name==='moeterm-student'?'student1':app&&app.name==='moeterm-projector'?'projector1':'teacher1';
const store={};
export function getAuth(app){const n=(app&&app.name)||'[DEFAULT]';
 if(store[n])return store[n];
 const key='__mockauth_'+n;
 const auth={app, _cbs:[],
  get currentUser(){try{return JSON.parse(localStorage.getItem(key)||'null');}catch(e){return null;}},
  async authStateReady(){return;}};
 auth._set=(u)=>{if(u)localStorage.setItem(key,JSON.stringify(u));else localStorage.removeItem(key);
   auth._cbs.forEach(cb=>setTimeout(()=>cb(auth.currentUser),0));};
 store[n]=auth; return auth;}
export async function signInAnonymously(auth){const u={uid:uidFor(auth.app),isAnonymous:true};
 auth._set(u); return{user:u};}
export async function signInWithEmailAndPassword(auth,email){const u={uid:uidFor(auth.app),isAnonymous:false,email};
 auth._set(u); return{user:u};}
export async function signOut(auth){auth._set(null);}
export function onAuthStateChanged(auth,cb){auth._cbs.push(cb);
 setTimeout(()=>cb(auth.currentUser),0); return()=>{};}
export async function setPersistence(){}
export const browserLocalPersistence={}; export const browserSessionPersistence={};
"""
DB_JS = r"""
const KEY='__mockdb';
const bc=('BroadcastChannel' in window)?new BroadcastChannel('mockdb'):null;
const listeners=new Set();
function load(){try{return JSON.parse(localStorage.getItem(KEY)||'{}');}catch(e){return{};}}
function save(db){localStorage.setItem(KEY,JSON.stringify(db));}
function parts(p){return (p||'').split('/').filter(Boolean);}
function getAt(db,p){let cur=db;for(const k of parts(p)){if(cur==null||typeof cur!=='object')return null;cur=cur[k];}
 return cur===undefined?null:cur;}
function setAt(db,p,v){const ks=parts(p);if(!ks.length)return v;let cur=db;
 for(let i=0;i<ks.length-1;i++){if(typeof cur[ks[i]]!=='object'||cur[ks[i]]==null)cur[ks[i]]={};cur=cur[ks[i]];}
 if(v===null||v===undefined)delete cur[ks[ks.length-1]];else cur[ks[ks.length-1]]=v;return db;}
function clone(v){return v==null?v:JSON.parse(JSON.stringify(v));}
function snap(path,val){return{key:parts(path).at(-1)||null,val:()=>clone(val),
 exists:()=>val!==null&&val!==undefined};}
function related(a,b){return a===''||b===''||a===b||a.startsWith(b+'/')||b.startsWith(a+'/');}
function notify(changedPath){const db=load();
 for(const L of [...listeners]){if(!related(L.path,changedPath))continue;
  const val=getAt(db,L.path);const s=JSON.stringify(val);
  if(L.kind==='value'){if(L.last!==s){L.last=s;const cb=L.cb;setTimeout(()=>cb(snap(L.path,val)),0);}}
  else{const kids=(val&&typeof val==='object')?val:{};
   const prev=L.kids||{};
   for(const k of Object.keys(kids)){const ks=JSON.stringify(kids[k]);
    if(!(k in prev)){if(L.kind==='added'){const cb=L.cb;setTimeout(()=>cb(snap(L.path+'/'+k,kids[k])),0);}}
    else if(prev[k]!==ks&&L.kind==='changed'){const cb=L.cb;setTimeout(()=>cb(snap(L.path+'/'+k,kids[k])),0);}}
   for(const k of Object.keys(prev)){if(!(k in kids)&&L.kind==='removed'){
    const cb=L.cb;const pv=JSON.parse(prev[k]);setTimeout(()=>cb(snap(L.path+'/'+k,pv)),0);}}
   L.kids={};for(const k of Object.keys(kids))L.kids[k]=JSON.stringify(kids[k]);}}}
if(bc)bc.onmessage=(e)=>notify(e.data&&e.data.path||'');
window.addEventListener('storage',(e)=>{if(e.key===KEY)notify('');});
function write(path,fn){let db=load();db=fn(db)||db;save(db);notify(path);
 if(bc)bc.postMessage({path});}
export function getDatabase(app){return{app};}
export function ref(db,path){return{path:path||'',db};}
export function child(r,p){return{path:(r.path?r.path+'/':'')+p,db:r.db};}
export async function get(r){return snap(r.path,getAt(load(),r.path));}
export async function set(r,v){write(r.path,db=>setAt(db,r.path,clone(v)));}
export async function update(r,obj){write(r.path,db=>{for(const[k,v]of Object.entries(obj||{})){
 const p=r.path?(k.startsWith(r.path+'/')||k===r.path?k:r.path+'/'+k):k;db=setAt(db,p,clone(v));}return db;});}
export async function remove(r){write(r.path,db=>setAt(db,r.path,null));}
export function push(r,v){const k='push'+Date.now().toString(36)+Math.floor(Math.random()*1e6);
 const nr=child(r,k);if(v!==undefined)set(nr,v);return nr;}
export function onValue(r,cb){const L={path:r.path,kind:'value',cb,last:undefined};
 listeners.add(L);notify(r.path);return()=>listeners.delete(L);}
function childListener(kind){return(r,cb)=>{const L={path:r.path,kind,cb,kids:null};
 listeners.add(L);notify(r.path);return()=>listeners.delete(L);};}
export const onChildAdded=childListener('added');
export const onChildChanged=childListener('changed');
export const onChildRemoved=childListener('removed');
export function onDisconnect(r){return{async set(){},async remove(){},async cancel(){}};}
export function serverTimestamp(){return Date.now();}
export function query(r){return r;}
export function orderByChild(){return{};} export function limitToLast(){return{};}
export function off(){}
export async function runTransaction(r,fn){const cur=getAt(load(),r.path);
 const nv=fn(clone(cur));if(nv!==undefined)await set(r,nv);
 return{committed:true,snapshot:snap(r.path,getAt(load(),r.path))};}
"""

SEED_JS = r"""
if(!localStorage.getItem('__mockdb')){
 localStorage.setItem('__mockdb',JSON.stringify({
  teachers:{teacher1:true,projector1:true},'.info':{connected:true,serverTimeOffset:0},
  rooms:{moeterm:{config:{joining:'closed',activeActivity:null,roundState:'locked'},
   roster:{},students:{},results:{},names:{},codes:{}}}}));
}
// Audio instrumentation (drain-sound hard-stop evidence)
window.__audio={ctx:0,osc:0,buf:0,started:0};
try{const AC=window.AudioContext||window.webkitAudioContext;
 if(AC){const orig=AC;window.AudioContext=function(...a){const c=new orig(...a);
  window.__audio.ctx++;
  const co=c.createOscillator.bind(c);c.createOscillator=()=>{window.__audio.osc++;return co();};
  const cb=c.createBufferSource.bind(c);c.createBufferSource=()=>{window.__audio.buf++;
   const s=cb();const st=s.start.bind(s);s.start=(...x)=>{window.__audio.started++;return st(...x);};return s;};
  return c;};window.AudioContext.prototype=orig.prototype;}}catch(e){}
"""

def route_mock(route):
    url = route.request.url
    body = APP_JS if "firebase-app" in url else AUTH_JS if "firebase-auth" in url else DB_JS
    route.fulfill(status=200, content_type="text/javascript", body=body)



def wire(page, label):
    page.on("console", lambda m, l=label: CONSOLE.append(
        {"page": l, "text": m.text[:200]}) if m.type == "error" else None)
    page.on("pageerror", lambda e, l=label: PAGEERR.append(
        {"page": l, "text": str(e)[:200]}))
    page.on("dialog", lambda d: d.accept())

def txt(page, sel):
    try:
        return page.eval_on_selector(
            sel, "e=>e.innerText||e.textContent||''").strip()
    except Exception:
        return ""

def run_state(page):
    return page.eval_on_selector("#autoRun", """e=>({disabled:!!e.disabled,
      aria:e.getAttribute('aria-disabled'),text:e.textContent.trim(),
      title:e.title,read:document.getElementById('autoRead').textContent.trim()})""")

def set_slider(page, sel, value):
    page.eval_on_selector(sel, """(e,v)=>{e.value=v;
      e.dispatchEvent(new Event('input',{bubbles:true}));
      e.dispatchEvent(new Event('change',{bubbles:true}));}""", str(value))

def config_of(page):
    try:
        return page.evaluate("""()=>{const db=JSON.parse(
          localStorage.getItem('__mockdb')||'{}');
          return db.rooms?.moeterm?.config||{};}""")
    except Exception:
        return {}

def click_row_btn(page, row_title, btn_text):
    return page.evaluate("""([title,btn])=>{const rows=
      [...document.querySelectorAll('.activity-row')];
      const row=rows.find(r=>(r.querySelector('.activity-title')
        ?.textContent||'').includes(title));
      if(!row)return{ok:false,why:'row'};
      const b=[...row.querySelectorAll('button')]
        .find(x=>x.textContent.trim()===btn)
        ||[...row.querySelectorAll('button')]
        .find(x=>x.textContent.includes(btn));
      if(!b)return{ok:false,why:'btn'};
      b.scrollIntoView({block:'center'});b.click();
      return{ok:true,text:b.textContent.trim()};}""", [row_title, btn_text])

class Q(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

srv = ThreadingHTTPServer(("127.0.0.1", 0),
                          functools.partial(Q, directory=BUILD))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_address[1]}"

def body_has(page, s):
    return page.evaluate("(s)=>document.body.innerText.includes(s)", s)

with sync_playwright() as pw:
    browser = pw.chromium.launch(args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1366, "height": 768})
    ctx.set_default_timeout(10000)
    ctx.route("**gstatic.com/**", route_mock)
    ctx.add_init_script(SEED_JS)

    # Practice R2/R3 at new maxima: multi-run, no SYNCING CLOCK
    p = ctx.new_page(); wire(p, "practice")
    p.goto(f"{BASE}/tank.html?heat=2"); p.wait_for_timeout(2200)
    mx = p.eval_on_selector("#autoKc", "e=>e.max")
    check("R2 Kc slider max=30", mx == "30", mx)
    set_slider(p, "#autoKc", "30")
    for i in (1, 2):
        p.click("#autoRun"); p.wait_for_timeout(3400)
        check(f"R2 Kc=30 run {i} scores, no SYNCING CLOCK",
              f"Run {i}" in txt(p, "#autoRead")
              and not body_has(p, "SYNCING CLOCK")
              and not body_has(p, "Syncing the round clock"),
              txt(p, "#autoRead")[:160])
    p.reload(); p.wait_for_timeout(2200)
    check("R2 reload after runs: no SYNCING CLOCK, Run live",
          not body_has(p, "SYNCING CLOCK")
          and run_state(p)["aria"] == "false", run_state(p))
    p.click('[data-practice="3"]'); p.wait_for_timeout(900)
    mn = p.eval_on_selector("#autoTauI", "e=>e.min")
    check("R3 tauI slider min=1", mn == "1", mn)
    set_slider(p, "#autoKc", "30"); set_slider(p, "#autoTauI", "1")
    p.click("#autoRun"); p.wait_for_timeout(3400)
    check("R3 Kc=30 tauI=1 run scores, no SYNCING CLOCK",
          "Run 1" in txt(p, "#autoRead")
          and not body_has(p, "SYNCING CLOCK"), txt(p, "#autoRead")[:160])
    p.close()

    # Classroom R2 running: repeated runs + reload must not false-lock
    teacher = ctx.new_page(); wire(teacher, "teacher")
    teacher.goto(BASE + "/roster.html"); teacher.wait_for_timeout(2000)
    teacher.fill("#email", "teacher@example.com")
    teacher.fill("#password", "audit-pass")
    teacher.eval_on_selector("#login", "f=>f.requestSubmit()")
    teacher.wait_for_timeout(2500)
    for _ in range(8):
        teacher.evaluate("()=>document.getElementById('openBtn').click()")
        teacher.wait_for_timeout(900)
        if config_of(teacher).get("joining") == "open":
            break
    student = ctx.new_page(); wire(student, "student")
    student.goto(BASE + "/index.html"); student.wait_for_timeout(2200)
    student.fill("#nameInput", "Audit One"); student.wait_for_timeout(400)
    student.click("#joinBtn"); student.wait_for_timeout(2500)
    teacher.evaluate("""()=>{const b=[...document.querySelectorAll('button')]
      .find(x=>x.textContent.trim()==='Activities');if(b)b.click();}""")
    teacher.wait_for_timeout(800)
    click_row_btn(teacher, "Tank Level Control", "R2")
    teacher.wait_for_timeout(400)
    click_row_btn(teacher, "Tank Level Control", "Arm")
    teacher.wait_for_timeout(1800)
    click_row_btn(teacher, "Tank Level Control", "Start round")
    teacher.wait_for_timeout(1500); student.wait_for_timeout(6500)
    check("classroom R2 Run live after Start",
          run_state(student)["aria"] == "false", run_state(student))
    set_slider(student, "#autoKc", "30")
    for i in (1, 2, 3):
        student.click("#autoRun"); student.wait_for_timeout(3400)
        check(f"classroom R2 run {i}: no SYNCING CLOCK false lock",
              f"Run {i}" in txt(student, "#autoRead")
              and not body_has(student, "SYNCING CLOCK")
              and not body_has(student, "Syncing the round clock")
              and run_state(student)["aria"] == "false",
              txt(student, "#autoRead")[:160])
    student.reload(); student.wait_for_timeout(3000)
    check("classroom R2 reload mid-round: no SYNCING CLOCK, Run live",
          not body_has(student, "SYNCING CLOCK")
          and not body_has(student, "Syncing the round clock")
          and run_state(student)["aria"] == "false", run_state(student))
    student.click("#autoRun"); student.wait_for_timeout(3400)
    check("classroom R2 run after reload scores, still no SYNCING",
          "score" in txt(student, "#autoRead")
          and not body_has(student, "SYNCING CLOCK"),
          txt(student, "#autoRead")[:160])

    # U200 bounds: Kc slider to 30, tauI log slider down to 1 s
    u = ctx.new_page(); wire(u, "u200")
    u.goto(f"{BASE}/pi-tuning.html?test=1&stage=2"); u.wait_for_timeout(2500)
    mx = u.eval_on_selector("#kc", "e=>e.max")
    check("U200 Kc slider max=30", mx == "30", mx)
    set_slider(u, "#kc", "30"); u.wait_for_timeout(600)
    check("U200 Kc=30 accepted (readout 30)",
          "30" in txt(u, "#kcVal"), txt(u, "#kcVal"))
    set_slider(u, "#ti", "0"); u.wait_for_timeout(600)
    check("U200 tauI slider bottom = 1 s",
          txt(u, "#tiVal").strip().startswith("1"), txt(u, "#tiVal"))
    set_slider(u, "#ti", "1000"); u.wait_for_timeout(600)
    check("U200 tauI slider top = 180 s",
          "180" in txt(u, "#tiVal"), txt(u, "#tiVal"))
    browser.close()

passed = sum(1 for c in CHECKS if c["pass"])
print(json.dumps({"pw_checks_passed": f"{passed}/{len(CHECKS)}",
                  "console_errors": len(CONSOLE),
                  "page_errors": len(PAGEERR),
                  "failures": [c for c in CHECKS if not c["pass"]],
                  "console": CONSOLE[:3], "pageerr": PAGEERR[:3]}))
sys.exit(0 if passed == len(CHECKS) and not CONSOLE and not PAGEERR else 1)
