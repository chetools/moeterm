// MoeTerm Unit 300 — distillation column dynamics/scoring/metrics.
// Pure, DOM-free. Frozen spec: UNIT300-SPEC.md.
// The CORE-BEGIN..CORE-END block below is extracted VERBATIM from
// build/unit300.html (the student page carries the same core inline);
// verify/static-checks.py pins the two copies byte-identical so they
// cannot drift. The adapter exports after CORE-END mirror the
// unit210-core.js API roster.html expects (createState/stepGame/
// metrics/statusOf/lateEntryCharge/recomputeScore) and the field
// names of unit300.html reportData() (spec S7).
/*CORE-BEGIN*/
/* Unit 300 core — frozen spec UNIT300-SPEC.md, semantics identical to
   build/simulate.py: midpoint SP, controller on pre-step PV, OP from
   integral state before adding current e*dt, actuator demand ->
   3x0.55 s lags -> 10%/s slew, stem-history channel deadtime buffers,
   post-step soft-IAE charge, trip substep charged then stop, load
   timers trip on 100th consecutive substep outside 30-100%.
   Pure: no DOM, no wall clock. */
/* Schedule density amendment 2026-12-28 (130 s kept): reverse
   80->68 s + extra shallow purity move 75/105 at 98 s. S6 award
   windows re-point to the new reverse (revT); smoothest floors kept. */
/* MT-003 FORK-1 [1B] compression: DUR and every schedule/gate below
   are PLANT (sim) seconds; dynamics and scoring in plant time are
   unchanged. The page advances the plant clock TIME_SCALE x wall
   clock: scored round 130/3 = 43.3 wall-s (was 130), step test
   record unlock 75 plant-s = 25 wall-s, auto-record 90 plant-s =
   30 wall-s. Gains at the gate are identical to pre-compression
   (same plant-time trajectory), so the 0.01 check still passes for
   honest 2dp arithmetic. joinedElapsed is plant-s (10 plant-s
   award-late line = ~3.3 wall-s). */
var DUR=130, DT=0.05, STEP_T=10, REV_T=68, EXTRA_T=98, SCORE_A=3.2, BAND=0.5;
var TIME_SCALE=3, WALL_DUR=DUR/TIME_SCALE;
var STEP_RECORD_T=75, STEP_AUTO_T=90;
var STEP_RECORD_WALL=STEP_RECORD_T/TIME_SCALE;
var STEP_AUTO_WALL=STEP_AUTO_T/TIME_SCALE;
var R0=35, S0=38, TT0=76, TB0=104;
var K=[[-0.20,0.18],[-0.15,0.22]];
var TAU=[[12,18],[22,14]], THETA=[[2,5],[7,3]];
var LAG_TAU=0.55, SLEW=10, LOAD_TAU=8, LOAD_DEN=175;
var FALLBACK=[[-0.22,0.05],[-0.05,0.22]]; /* 2027-01-01: diag 0.15->0.22 so partial measurement never scores below skipping to fallback (fallback 712, partials >=731, measured ~885) */
function clamp(v,a,b){return Math.max(a,Math.min(b,v));}
function kinv(m){var det=m[0][0]*m[1][1]-m[0][1]*m[1][0];
  return{inv:[[m[1][1]/det,-m[0][1]/det],[-m[1][0]/det,m[0][0]/det]],det:det};}
function guardrail(matrix){
  var m=[[matrix[0][0],matrix[0][1]],[matrix[1][0],matrix[1][1]]];
  var flag=false, clamped=[[false,false],[false,false]];
  var signs=[[-1,1],[-1,1]], i,j,det,minv;
  for(i=0;i<2;i++)for(j=0;j<2;j++){
    var mag=Math.abs(m[i][j]), c=clamp(mag,0.05,0.45);
    if(c!==mag||m[i][j]*signs[i][j]<0){flag=true;clamped[i][j]=true;}
    m[i][j]=signs[i][j]*c;
  }
  for(var n=0;n<50;n++){
    det=m[0][0]*m[1][1]-m[0][1]*m[1][0];
    if(Math.abs(det)>=0.008&&det<0)break;
    m[0][1]*=0.9;m[1][0]*=0.9;flag=true;
  }
  for(n=0;n<100;n++){
    det=m[0][0]*m[1][1]-m[0][1]*m[1][0];
    if(Math.abs(det)>=0.008&&det<0)break;
    m[0][0]=-Math.min(0.45,Math.abs(m[0][0])*1.1);
    m[1][1]=Math.min(0.45,Math.abs(m[1][1])*1.1);flag=true;
  }
  for(n=0;n<100;n++){
    minv=kinv(m).inv;
    if(Math.max(Math.abs(minv[0][0]),Math.abs(minv[0][1]),
                Math.abs(minv[1][0]),Math.abs(minv[1][1]))<=20)break;
    m[0][1]*=0.95;m[1][0]*=0.95;
    m[0][0]=-Math.min(0.45,Math.abs(m[0][0])*1.05);
    m[1][1]=Math.min(0.45,Math.abs(m[1][1])*1.05);flag=true;
  }
  return{matrix:m,intervened:flag,clamped:clamped};
}
function makePlant(){
  var buf=[[],[]];
  for(var i=0;i<2;i++)for(var j=0;j<2;j++){
    buf[i][j]=[];var n=Math.round(THETA[i][j]/DT);
    for(var q=0;q<n;q++)buf[i][j].push(0);
  }
  return{dem:[R0,S0],lag:[[R0,R0,R0],[S0,S0,S0]],stem:[R0,S0],
    x:[[0,0],[0,0]],buf:buf,load:(R0+S0)/LOAD_DEN*100,travel:0,
    top:TT0,bot:TB0};
}
function stepPlant(p,dt){
  var a=1-Math.exp(-dt/LAG_TAU),v,j,i;
  for(v=0;v<2;v++){
    var inp=clamp(p.dem[v],0,100);
    for(j=0;j<3;j++){p.lag[v][j]+=(inp-p.lag[v][j])*a;inp=p.lag[v][j];}
    var m=SLEW*dt, nw=p.stem[v]+clamp(p.lag[v][2]-p.stem[v],-m,m);
    p.travel+=Math.abs(nw-p.stem[v]);p.stem[v]=nw;
  }
  var u=[p.stem[0]-R0,p.stem[1]-S0];
  for(i=0;i<2;i++)for(j=0;j<2;j++){
    p.buf[i][j].push(u[j]);var ud=p.buf[i][j].shift();
    p.x[i][j]+=(K[i][j]*ud-p.x[i][j])*dt/TAU[i][j];
  }
  var raw=(p.stem[0]+p.stem[1])/LOAD_DEN*100;
  p.load+=(raw-p.load)*dt/LOAD_TAU;
  p.top=TT0+p.x[0][0]+p.x[0][1];
  p.bot=TB0+p.x[1][0]+p.x[1][1];
  return p;
}
/* PI with integral-contribution state I (OP units). Holding I across a
   tuning change is exactly the spec's bumpless definition, incl. Kc=0
   (OP=bias+I, I frozen because dI/dt = sign*Kc*e/tauI = 0). */
function makePI(bias,kc,ti,sign,lo,hi){
  return{bias:bias,Kc:kc,tauI:ti,sign:sign,lo:lo,hi:hi,I:0,P:0,
    op:bias,raw:bias,e:0,sat:false,frozen:false,rateSat:false,
    peek:function(e){return this.bias+this.sign*this.Kc*e+this.I;},
    step:function(e,stem,dt,extraFreeze){
      this.e=e;this.P=this.sign*this.Kc*e;
      this.raw=this.bias+this.P+this.I;
      this.op=clamp(this.raw,this.lo,this.hi);
      var push=this.sign*e;
      this.sat=(this.op>=this.hi&&push>0)||(this.op<=this.lo&&push<0);
      this.rateSat=false;
      if(stem!==null&&stem!==undefined&&Math.abs(this.op-stem)>5)
        this.rateSat=(this.op>stem&&push>0)||(this.op<stem&&push<0);
      this.frozen=this.sat||this.rateSat||!!extraFreeze;
      if(!this.frozen)this.I+=this.sign*this.Kc*e/this.tauI*dt;
      return this.op;
    },
    setTuning:function(kc,ti){
      /* Bumpless: I absorbs the P change so OP is continuous at the
         current e (spec S5 intent + mock/skill standard; holding I
         alone would jump OP by sign*(kc-Kc)*e). */
      this.I+=this.sign*(this.Kc-kc)*this.e;
      this.Kc=kc;this.tauI=ti;
      this.P=this.sign*kc*this.e;
      this.raw=this.bias+this.P+this.I;
      this.op=clamp(this.raw,this.lo,this.hi);
      return this.op;
    }};
}
function spsAt(t,stepT,revT,extraT){
  if(t<stepT)return[TT0,TB0];
  if(t<revT)return[74,106];
  if(t<(extraT===undefined?EXTRA_T:extraT))return[TT0,TB0];
  return[75,105];
}
/* heat: 1 manual, 2 paired, 3 decoupled. opts: {jitter:[dStep,dRev,dExtra],
   matrix: entered/used matrix for heat3 (guardrail applied here),
   matrixSource}. Manual demand in g.manDem=[r,s]. */
function makeGame(heat,opts){
  opts=opts||{};
  var jit=opts.jitter||[0,0,0];
  var g={heat:heat,t:0,stepT:STEP_T+(jit[0]||0),revT:REV_T+(jit[1]||0),
    extraT:EXTRA_T+(jit[2]||0),
    plant:makePlant(),manDem:[R0,S0],dem:[R0,S0],allocDem:[R0,S0],
    sp:[TT0,TB0],soft:[0,0],raw:[0,0],cause:null,done:false,
    survived:0,floodSteps:0,weepSteps:0,peakLoad:0,minLoad:1e9,
    peakTop:TT0,peakBot:TB0,minBot:TB0,amber:false,recovered:false,
    purPeakLoad:0,purMinLoad:1e9,purPeakTop:TT0,purPeakBot:TB0,purMinBot:TB0,
    purPeakLoad:0,purMinLoad:1e9,purPeakTop:TT0,purPeakBot:TB0,purMinBot:TB0,
    amberT:0,settleStart:null,lastSettleStart:null,inBandSince:null,
    allocSat:false,v:[0,0],loops:null,matrixUsed:null,matrixEntered:null,
    matrixSource:opts.matrixSource||null,guardrailFlag:false};
  g.peakLoad=g.plant.load;g.minLoad=g.plant.load;
  if(heat===2)g.loops=[makePI(R0,5.0,18,-1,0,100),
                       makePI(S0,5.3,22,1,0,100)];
  if(heat===3){
    var entered=opts.matrix||FALLBACK;
    var gr=guardrail(entered);
    g.matrixEntered=[[entered[0][0],entered[0][1]],
                     [entered[1][0],entered[1][1]]];
    g.matrixUsed=gr.matrix;g.guardrailFlag=gr.intervened;
    g.kinv=kinv(gr.matrix).inv;
    g.loops=[makePI(0,0.80,20,1,-10,10),makePI(0,0.80,20,1,-10,10)];
    if(!g.matrixSource)g.matrixSource=opts.matrix?"MEASURED":"FALLBACK";
  }
  return g;
}
function stepGame(g,dt){
  if(g.done)return g;
  dt=dt||DT;
  var p=g.plant, sp=spsAt(g.t+dt/2,g.stepT,g.revT,g.extraT);
  g.sp=sp;
  var dem;
  if(g.heat===1){
    dem=(g.t<g.stepT)?[R0,S0]:[clamp(g.manDem[0],0,100),
                              clamp(g.manDem[1],0,100)];
    g.allocDem=dem.slice();
  }else if(g.heat===2){
    dem=[g.loops[0].step(sp[0]-p.top,p.stem[0],dt),
         g.loops[1].step(sp[1]-p.bot,p.stem[1],dt)];
    g.allocDem=dem.slice();
  }else{
    var e=[sp[0]-p.top,sp[1]-p.bot],i,j;
    var vPeek=[g.loops[0].peek(e[0]),g.loops[1].peek(e[1])];
    var demPeek=[R0+g.kinv[0][0]*vPeek[0]+g.kinv[0][1]*vPeek[1],
                 S0+g.kinv[1][0]*vPeek[0]+g.kinv[1][1]*vPeek[1]];
    for(i=0;i<2;i++){
      var freeze=false;
      for(j=0;j<2;j++){
        if(demPeek[j]>100&&g.kinv[j][i]*e[i]>0)freeze=true;
        if(demPeek[j]<0&&g.kinv[j][i]*e[i]<0)freeze=true;
      }
      g.v[i]=g.loops[i].step(e[i],null,dt,freeze);
      g.loops[i].allocFreeze=freeze;
    }
    g.allocDem=[R0+g.kinv[0][0]*g.v[0]+g.kinv[0][1]*g.v[1],
                S0+g.kinv[1][0]*g.v[0]+g.kinv[1][1]*g.v[1]];
    dem=[clamp(g.allocDem[0],0,100),clamp(g.allocDem[1],0,100)];
    g.allocSat=(dem[0]!==g.allocDem[0]||dem[1]!==g.allocDem[1]);
  }
  g.dem=dem;p.dem=dem;
  stepPlant(p,dt);
  g.t+=dt;
  g.soft[0]+=Math.max(0,Math.abs(p.top-sp[0])-BAND)*dt;
  g.soft[1]+=Math.max(0,Math.abs(p.bot-sp[1])-BAND)*dt;
  g.raw[0]+=Math.abs(p.top-sp[0])*dt;
  g.raw[1]+=Math.abs(p.bot-sp[1])*dt;
  g.peakLoad=Math.max(g.peakLoad,p.load);
  g.minLoad=Math.min(g.minLoad,p.load);
  g.peakTop=Math.max(g.peakTop,p.top);
  g.peakBot=Math.max(g.peakBot,p.bot);
  g.minBot=Math.min(g.minBot,p.bot);
  /* Award metrics (spec S6), purity phase = step..reverse (10..68 nominal). */
  var inBands=Math.abs(p.top-sp[0])<=BAND&&Math.abs(p.bot-sp[1])<=BAND;
  if(g.t>=g.stepT&&g.t<g.revT){
    g.purPeakLoad=Math.max(g.purPeakLoad,p.load);
    g.purMinLoad=Math.min(g.purMinLoad,p.load);
    g.purPeakTop=Math.max(g.purPeakTop,p.top);
    g.purPeakBot=Math.max(g.purPeakBot,p.bot);
    g.purMinBot=Math.min(g.purMinBot,p.bot);
    if(p.load>=95||p.load<=35||p.top>=79||p.bot<=101||p.bot>=109){
      if(!g.amber){g.amber=true;g.amberT=g.t;}
    }
    if(inBands){
      if(g.inBandSince===null)g.inBandSince=g.t-dt;
      if(g.amber&&g.t-g.inBandSince>=5-1e-9)g.recovered=true;
    }else g.inBandSince=null;
  }
  /* Fastest Settle: final continuous both-bands period before the
     reverse at revT (68 nominal), sustained >=5 s and still in band
     at revT-5. Track candidate
     start; validate at finish from recorded segments. */
  if(g.t>=g.stepT&&g.t<g.revT){
    if(inBands){
      if(g.settleStart===null)g.settleStart=g.t-dt;
      g.lastSettleStart=g.settleStart;
      g.settleEnd=g.t;
    }else g.settleStart=null;
  }
  g.floodSteps=p.load>100?g.floodSteps+1:0;
  g.weepSteps=p.load<30?g.weepSteps+1:0;
  if(p.top>82)g.cause="TOP_HIGH";
  else if(p.bot>112)g.cause="BOTTOM_HIGH";
  else if(p.bot<98)g.cause="BOTTOM_LOW";
  else if(g.floodSteps>=100)g.cause="FLOODING";
  else if(g.weepSteps>=100)g.cause="WEEPING";
  if(g.cause||g.t>=DUR-1e-9){
    g.done=true;g.survived=g.cause?g.t:DUR;
    g.settledAtEnd=inBands;
  }
  return g;
}
function scores(g){
  var sTop=Math.max(0,500-SCORE_A*g.soft[0]);
  var sBot=Math.max(0,500-SCORE_A*g.soft[1]);
  return{sTop:sTop,sBot:sBot,total:sTop+sBot,
    minSub:Math.min(sTop,sBot)};
}
function settleMetric(g){
  /* Valid only if final in-band segment (before reverse) lasted >=5 s
     and was still in band at revT-5. Segment end = settleEnd. */
  if(g.lastSettleStart===null||g.lastSettleStart===undefined)return null;
  if(g.settleEnd-g.lastSettleStart<5-1e-9)return null;
  if(g.settleEnd<g.revT-5-1e-9)return null;
  return Math.max(0,g.lastSettleStart-g.stepT);
}
function recoveryMetric(g){
  if(!g.amber||!g.recovered||g.cause)return null;
  var r=Math.max((g.purPeakLoad-95)/5,(35-g.purMinLoad)/5,
    (g.purPeakTop-79)/3,(101-g.purMinBot)/3,(g.purPeakBot-109)/3);
  return Math.min(1,Math.max(0,r));
}
/* ---- Step-test activity core (spec S3) ---- */
function makeStepTest(valve){ /* valve 0 reflux, 1 steam */
  var p=makePlant();
  return{valve:valve,plant:p,t:0,started:false,recorded:false,
    base:[TT0,TB0],final:null,hist:[{t:0,top:TT0,bot:TB0}],
    deltaU:20,settled:false};
}
function stepStepTest(st,dt){
  dt=dt||DT;
  if(st.recorded)return st;
  var dem=[R0,S0];
  if(st.started)dem[st.valve]+=20;
  st.plant.dem=dem;
  stepPlant(st.plant,dt);
  st.t+=dt;
  st.hist.push({t:st.t,top:st.plant.top,bot:st.plant.bot});
  if(st.hist.length>4000)st.hist.splice(0,1000);
  st.settled=stepTestSettled(st);
  if(st.started&&st.t>=STEP_AUTO_T-1e-9)recordStepTest(st);
  return st;
}
function avgWindow(st,seconds){
  var t1=st.t,t0=t1-seconds,top=0,bot=0,n=0;
  for(var i=st.hist.length-1;i>=0;i--){
    var h=st.hist[i];
    if(h.t<t0-1e-9)break;
    top+=h.top;bot+=h.bot;n++;
  }
  if(!n)return[st.plant.top,st.plant.bot];
  return[top/n,bot/n];
}
function stepTestSettled(st){
  if(!st.started||st.t<10)return false;
  var past=null;
  for(var i=st.hist.length-1;i>=0;i--){
    if(st.hist[i].t<=st.t-10+1e-9){past=st.hist[i];break;}
  }
  if(!past)return false;
  var dtv=st.t-past.t;
  return Math.abs((st.plant.top-past.top)/dtv)<0.008&&
         Math.abs((st.plant.bot-past.bot)/dtv)<0.008;
}
function recordStepTest(st){
  if(st.recorded)return st;
  st.final=avgWindow(st,5);
  st.recorded=true;st.recordT=st.t;
  return st;
}
/* Validate entered gains for one test column against captured data.
   Returns {ok, errors:[...], expected:[gTop,gBot]}. */
function checkColumn(st,entered){
  var expected=[(st.final[0]-st.base[0])/20,(st.final[1]-st.base[1])/20];
  var signs=st.valve===0?[-1,-1]:[1,1];
  var errors=[];
  for(var i=0;i<2;i++){
    var v=entered[i];
    if(v===null||v===undefined||isNaN(v)){errors.push({row:i,kind:"blank"});continue;}
    if(v*signs[i]<=0){errors.push({row:i,kind:"sign"});continue;}
    if(Math.abs(v-expected[i])>0.01)errors.push({row:i,kind:"mismatch"}); /* 2027-01-01: 0.03->0.01 so a shared true matrix fails an early (50 s) record; honest 2dp arithmetic from 2dp captured temps errs <=0.006 */
  }
  return{ok:errors.length===0,errors:errors,expected:expected};
}
function matrixError(m){ /* relative Frobenius vs true (Closest Matrix) */
  var num=0,den=0;
  for(var i=0;i<2;i++)for(var j=0;j<2;j++){
    num+=(m[i][j]-K[i][j])*(m[i][j]-K[i][j]);den+=K[i][j]*K[i][j];
  }
  return Math.sqrt(num/den);
}
/*CORE-END*/

/* ---- Adapter exports (roster/console API, unit210-core pattern) ---- */
export { stepGame, scores, settleMetric, recoveryMetric, guardrail,
  makeStepTest, stepStepTest, recordStepTest, checkColumn, matrixError };
export const CORE_DUR = DUR, CORE_DT = DT;
export const CORE_TIME_SCALE = TIME_SCALE, CORE_WALL_DUR = WALL_DUR;
export const CORE_STEP_RECORD_T = STEP_RECORD_T;
export const CORE_STEP_AUTO_T = STEP_AUTO_T;
export const CORE_STEP_RECORD_WALL = STEP_RECORD_WALL;
export const CORE_STEP_AUTO_WALL = STEP_AUTO_WALL;
export const wallToSim = (wallS) => wallS * TIME_SCALE;
export const simToWall = (simS) => simS / TIME_SCALE;
export function validJitter(raw) {
  let list = null;
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === "object")
    list = [0, 1, 2].map((i) => raw["j" + i]);
  if (!list || list.length !== 3) return [0, 0, 0];
  return list.map((v) => clamp(Number.isFinite(+v) ? +v : 0, -4, 4));
}
// heat: 1 manual, 2 paired, 3 decoupled. opts: {matrix, matrixSource}
// for Round 3 (entered matrix; guardrail applied in makeGame).
export function createState(heat, rawJitter, opts = {}) {
  if (![1, 2, 3].includes(+heat))
    throw new Error(`unknown round ${heat}`);
  const jitter = validJitter(rawJitter);
  const g = makeGame(+heat, { jitter,
    matrix: opts.matrix || null,
    matrixSource: opts.matrixSource || null });
  g.jitter = jitter.slice();
  g.joinedElapsed = 0; g.lateSoft = [0, 0]; g.lateRaw = [0, 0];
  return g;
}
export const statusOf = (g, phase) =>
  g.cause ? "FAILED" : g.done ? "FINISHED" : phase;
// Tuple ranking (spec S4): finishers/running 1000+total, tripped
// survival. Board-sort scalar only, never displayed as score.
export const rankValue = (g) => g.cause
  ? Math.min(g.survived, DUR) : 1000 + scores(g).total;
// Retroactive late-entry charge (spec S4): soft/raw IAE as if PVs
// had stayed at start values under the (jittered) schedule.
export function lateEntryCharge(heat, entry, rawJitter) {
  const jitter = validJitter(rawJitter);
  const end = clamp(Number.isFinite(+entry) ? +entry : 0, 0, DUR);
  const stepT = STEP_T + jitter[0], revT = REV_T + jitter[1],
    extraT = EXTRA_T + jitter[2];
  const soft = [0, 0], raw = [0, 0];
  for (let t = 0; t < end - 1e-9; t += DT) {
    const dt = Math.min(DT, end - t), sp = spsAt(t + dt / 2, stepT, revT, extraT);
    soft[0] += Math.max(0, Math.abs(TT0 - sp[0]) - BAND) * dt;
    soft[1] += Math.max(0, Math.abs(TB0 - sp[1]) - BAND) * dt;
    raw[0] += Math.abs(TT0 - sp[0]) * dt;
    raw[1] += Math.abs(TB0 - sp[1]) * dt;
  }
  return { entry: end, softTop: soft[0], softBot: soft[1],
    rawTop: raw[0], rawBot: raw[1], rawIaeSum: raw[0] + raw[1] };
}
export function applyLateEntry(g, entry) {
  const c = lateEntryCharge(g.heat, entry, g.jitter);
  g.joinedElapsed = c.entry;
  g.lateSoft = [c.softTop, c.softBot]; g.lateRaw = [c.rawTop, c.rawBot];
  g.soft[0] += c.softTop; g.soft[1] += c.softBot;
  g.raw[0] += c.rawTop; g.raw[1] += c.rawBot;
  g.t = Math.max(g.t, c.entry);
  if (c.entry >= DUR) { g.done = true; g.survived = DUR; g.settledAtEnd = false; }
  return g;
}
// Report/snapshot metrics: field names identical to unit300.html
// reportData() (spec S7). No status/roundId — caller owns phase;
// pre-start callers must strip total/rank (F07: no prefilled score).
export function metrics(g) {
  const r2 = (v) => +(+v).toFixed(2);
  const p = g.plant, sc = scores(g);
  const settle = settleMetric(g), rec = recoveryMetric(g);
  const data = {
    heat: g.heat,
    pvTop: r2(clamp(p.top, 40, 140)), pvBot: r2(clamp(p.bot, 40, 140)),
    spTop: g.sp[0], spBot: g.sp[1],
    loadPct: r2(clamp(p.load, 0, 200)),
    demR: r2(clamp(g.dem[0], 0, 100)), demS: r2(clamp(g.dem[1], 0, 100)),
    stemR: r2(clamp(p.stem[0], 0, 100)), stemS: r2(clamp(p.stem[1], 0, 100)),
    survivedS: r2(g.cause ? g.survived : (g.done ? DUR : g.t)),
    softIaeTop: r2(clamp(g.soft[0], 0, 2000)),
    softIaeBot: r2(clamp(g.soft[1], 0, 2000)),
    rawIaeSum: r2(clamp(g.raw[0] + g.raw[1], 0, 4000)),
    subTop: r2(sc.sTop), subBot: r2(sc.sBot), bothEnds: r2(sc.minSub),
    travelPct: r2(clamp(p.travel, 0, 20000)),
    peakTop: r2(clamp(g.peakTop, 40, 140)),
    peakBot: r2(clamp(g.peakBot, 40, 140)),
    minBot: r2(clamp(g.minBot, 40, 140)),
    peakLoadPct: r2(clamp(g.peakLoad, 0, 200)),
    minLoadPct: r2(clamp(g.minLoad, 0, 200)),
    amberEntered: g.amber ? 1 : 0,
    recovered: g.recovered ? 1 : 0,
    settledAtEnd: g.settledAtEnd ? 1 : 0,
    joinedElapsed: r2(g.joinedElapsed || 0),
    rank: r2(rankValue(g)),
  };
  if (!g.cause) data.total = r2(sc.total); // no total when tripped (S7)
  if (g.cause) data.tripCause = g.cause;
  if (settle !== null) data.settleS = r2(settle);
  if (rec !== null) data.bestRecovery = r2(rec);
  if (g.loops) {
    data.kc301 = r2(g.loops[0].Kc); data.ti301 = r2(g.loops[0].tauI);
    data.kc302 = r2(g.loops[1].Kc); data.ti302 = r2(g.loops[1].tauI);
  }
  if (g.heat === 3 && g.matrixEntered) {
    data.matrixSource = g.matrixSource;
    data.matrixEntered00 = r2(clamp(g.matrixEntered[0][0], -0.45, 0.45));
    data.matrixEntered01 = r2(clamp(g.matrixEntered[0][1], -0.45, 0.45));
    data.matrixEntered10 = r2(clamp(g.matrixEntered[1][0], -0.45, 0.45));
    data.matrixEntered11 = r2(clamp(g.matrixEntered[1][1], -0.45, 0.45));
    data.matrixUsed00 = r2(clamp(g.matrixUsed[0][0], -0.45, 0.45));
    data.matrixUsed01 = r2(clamp(g.matrixUsed[0][1], -0.45, 0.45));
    data.matrixUsed10 = r2(clamp(g.matrixUsed[1][0], -0.45, 0.45));
    data.matrixUsed11 = r2(clamp(g.matrixUsed[1][1], -0.45, 0.45));
    if (g.matrixSource === "MEASURED")
      data.matrixError = +matrixError(g.matrixEntered).toFixed(3);
  }
  return data;
}
// Snapshot recomputation from primitives (console trust boundary):
// 500 - 3.2*softIAE per end, no travel charge (spec S4).
export function recomputeScore(d) {
  const subTop = Math.max(0, 500 - SCORE_A * clamp(+d.softIaeTop || 0, 0, 2000));
  const subBot = Math.max(0, 500 - SCORE_A * clamp(+d.softIaeBot || 0, 0, 2000));
  return { subTop, subBot, total: subTop + subBot,
    bothEnds: Math.min(subTop, subBot) };
}
