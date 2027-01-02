
import {simulatePiTest,simulatePOnlyTest,simulateMpcTest,stepValve,stepTank,newValve,imcInitialTuning,U200_STAGES,u200StageGate,resolveShowdown as resolveComparison,U200_REVEAL_MANUAL,AUTOTUNE,KC_MAX,oscillationStats}
  from '../pi-tuning-core.js';
import('../tank-core.js').then(function(m){window.__tankCore=m;window.__twoTankPlant=true;}).catch(function(){});
(function(){
window.__u200StageGate=u200StageGate;window.__resolveComparison=resolveComparison;window.__U200_STAGES=U200_STAGES;
var cv=document.getElementById('trend');
var kcEl=document.getElementById('kc'), tiEl=document.getElementById('ti');
/* tauI slider is log scale 1..180 s */
function tiFromSlider(){return Math.max(1,Math.round(Math.pow(180,Number(tiEl.value)/1000)));}
function tiToSlider(ti){return Math.round(1000*Math.log(Math.max(1,ti))/Math.log(180));}
/* Simulation is NOT re-implemented on this page: PI and MPC both
   run the shared core (pi-tuning-core.js simulatePiTest /
   simulateMpcTest  -  one valve, two interacting tanks, one scoring), so the
   page can never drift from the console re-simulation. Changing
   K_c/tau_I redraws the whole response: in the real screen that is
   the standby preview; during a heat a retune would act from
   that moment on, not rewrite history. */
function coreTest(st){
 return {sp0:st.sp0,sp1:st.sp1,
  stepAt:(st.spStep!=null?st.spStep:null),
  distAt:(st.distT!=null?st.distT:null),
  dist:(st.dist!=null?st.dist:1),duration:(st.duration||90),
  spSchedule:st.schedule||null,distSchedule:st.distSchedule||null,
  scoreFrom:(st.scoreFrom!=null?st.scoreFrom:
    (st.schedule?0:(st.spStep!=null?st.spStep:(st.distT||0)))),
  scoreUntil:st.endT,aw:st.aw};}
function simulate(st,Kc,Ti){
 var r=simulatePiTest(coreTest(st),Kc,Ti);
 return {rows:r.rows,iae:r.iae,ovf:r.overflowAt,score:r.score,peak:r.peak};}
/* Stage 1 P-only: tauI = infinity, integral off (core). Same
   lagged plant and scoring; offset + Ku ringing are the lesson. */
function simulateP(st,Kc){
 var r=simulatePOnlyTest(coreTest(st),Kc);
 return {rows:r.rows,iae:r.iae,ovf:r.overflowAt,score:r.score,peak:r.peak};}
/* Fair MPC (core simulateMpcTest): current SP only, drain estimated
   online, exact same actuator lag/slew/tank/scoring as PI. Cached
   per scenario so the 4x replay does not re-plan every frame; the
   error area still counts up to the replay clock. */
var MPC_CACHE={key:null,sim:null};
function simulateMpc(st){
 var ct=coreTest(st);
 var key=JSON.stringify([ct.sp0,ct.spSchedule,ct.distSchedule,ct.scoreFrom]);
 if(MPC_CACHE.key!==key){
   MPC_CACHE={key:key,sim:simulateMpcTest(
     Object.assign({},ct,{scoreUntil:Infinity}))};}
 var sim=MPC_CACHE.sim,iae=0;
 sim.rows.forEach(function(r){
   if(r.t>=ct.scoreFrom&&r.t<=st.endT)
     iae+=Math.max(0,Math.abs(r.sp-r.h)-2)*0.1;});
 return {rows:sim.rows,iae:iae,ovf:sim.overflowAt,
         score:sim.overflowAt!==null?0:Math.max(0,1000-iae),peak:sim.peak};}
var MPC_SCORES=null;
function mpcScores(){
 if(!MPC_SCORES){
   var s1=scoreOf(simulateMpc(testState(1)));
   var s2=scoreOf(simulateMpc(testState(2)));
   MPC_SCORES={s1:s1,s2:s2,combined:s1+s2};}
 return MPC_SCORES;}
var SIM=null;
function draw(){
 var dpr=devicePixelRatio||1,W=cv.clientWidth,H=cv.clientHeight;
 cv.width=W*dpr;cv.height=H*dpr;
 var g=cv.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);
 var L=W<560?66:104,R=18,T=H<150?18:30,B=H<150?18:28,pw=W-L-R,ph=Math.max(10,H-T-B),dur=(STATE.duration||90);
 var tiny=H<70;
 var X=function(t){return L+t/dur*pw},Y=function(v){return T+(1-v/100)*ph};
 var rows=SIM.rows,endT=STATE.endT;
 g.font='11px Montserrat, Arial, sans-serif';
 /* +-2% band around SP(t) */
 g.beginPath();
 rows.forEach(function(r,idx){ if(r.t>endT)return; idx?g.lineTo(X(r.t),Y(r.sp+2)):g.moveTo(X(r.t),Y(r.sp+2)); });
 for(var k=rows.length-1;k>=0;k--){var r=rows[k]; if(r.t<=endT)g.lineTo(X(r.t),Y(r.sp-2));}
 g.closePath();g.fillStyle='rgba(20,108,46,.10)';g.fill();
 [0,25,50,75,100].forEach(function(v){
  g.strokeStyle=v===100?'#e00122':'#e2e2e2';g.setLineDash(v===100?[6,4]:[]);
  g.beginPath();g.moveTo(L,Y(v));g.lineTo(L+pw,Y(v));g.stroke();g.setLineDash([]);
  if(!tiny){g.fillStyle=v===100?'#b8011c':'#4d4d4d';g.textAlign='right';
   g.fillText(v===100?(W<560?'100 OVF':'100 OVERFLOW'):String(v),L-10,Y(v)+4);g.textAlign='left';}
 });
 if(!tiny){
  g.fillStyle='#4d4d4d';g.textAlign='left';g.fillText('0 s',X(0),H-8);
  g.textAlign='center';g.fillText((dur/2)+' s',X(dur/2),H-8);
  g.textAlign='right';g.fillText(dur+' s',X(dur),H-8);g.textAlign='left';
  var legend=STATE.mpc
   ? [['PV · Tank Level','#1a1a1a',[]],['SP','#e00122',[]],
      ['Valve Stem (lagged)','#666666',[6,4]],['OP demand (MPC)','#b7791f',[]]]
   : [['PV','#1a1a1a',[]],['SP','#e00122',[]],['OP (valve)','#666666',[6,4]]],lx=L+pw;
  g.textAlign='right';
  legend.reverse().forEach(function(it){
   g.fillStyle='#333';g.fillText(it[0],lx,T-4);
   var tw=g.measureText(it[0]).width;
   g.strokeStyle=it[1];g.lineWidth=2;g.setLineDash(it[2]);g.beginPath();
   g.moveTo(lx-tw-26,T-8);g.lineTo(lx-tw-4,T-8);g.stroke();g.setLineDash([]);g.lineWidth=1;
   lx-=tw+38;});
  g.textAlign='left';
 }
 /* scored error shading: PV beyond the band */
 g.beginPath();var started=false;
 rows.forEach(function(r){ if(r.t>endT)return;
   var edge=r.sp+Math.sign(r.h-r.sp)*Math.min(2,Math.abs(r.h-r.sp));
   started?g.lineTo(X(r.t),Y(edge)):g.moveTo(X(r.t),Y(edge)); started=true;});
 for(var k2=rows.length-1;k2>=0;k2--){var r2=rows[k2]; if(r2.t<=endT)g.lineTo(X(r2.t),Y(Math.min(100,r2.h)));}
 g.closePath();g.fillStyle='rgba(224,1,34,.16)';g.fill();
 function trace(key,color,width,dash){
  g.beginPath();g.setLineDash(dash||[]);
  rows.forEach(function(r,idx){ if(r.t>endT)return;
    var v=Math.min(100,r[key]); idx&&r.t>0?g.lineTo(X(r.t),Y(v)):g.moveTo(X(r.t),Y(v));});
  g.strokeStyle=color;g.lineWidth=width;g.stroke();g.setLineDash([]);g.lineWidth=1;
 }
 if(STATE.mpc)trace('demand','#b7791f',1.8,[]);
 trace('op','#666666',1.8,[6,4]);
 trace('sp','#e00122',2,[]);
 if(STATE.competitorRows){
  g.beginPath();g.setLineDash([7,4]);
  STATE.competitorRows.forEach(function(r,idx){ if(r.t>endT)return;
    var v=Math.min(100,r.h); idx?g.lineTo(X(r.t),Y(v)):g.moveTo(X(r.t),Y(v));});
  g.strokeStyle='#5b4a8a';g.lineWidth=2.5;g.stroke();g.setLineDash([]);g.lineWidth=1;
  g.fillStyle='#5b4a8a';g.fillText(STATE.competitorLabel||'Competitor',X(58),Y(66));}
 trace('h','#1a1a1a',2.5,[]);
}
addEventListener('resize',function(){draw();});


/* Every displayed score is computed from simulate() on the current
   schedules  -  no hard-coded mock numbers anywhere on this page. */
function scoreOf(sim){return sim.ovf!==null?0:Math.max(0,1000-sim.iae);}
function testState(which){
 return which===1
  ? {sp0:50,sp1:72,spStep:10,schedule:[[0,50],[10,72],[52,60]],scoreFrom:10,endT:90,aw:true}
  : {sp0:60,sp1:60,spStep:null,distT:14,dist:0.62,distSchedule:[[0,1],[14,0.62],[48,1],[68,1.25]],scoreFrom:14,endT:90,aw:true};}
function combinedOf(kc,ti){
 var s1=scoreOf(simulate(testState(1),kc,ti));
 var s2=scoreOf(simulate(testState(2),kc,ti));
 return {s1:s1,s2:s2,combined:s1+s2};}
function repeatState(){
 return {sp0:55,sp1:75,spStep:10,schedule:[[0,55],[10,75],[52,63]],scoreFrom:10,
  distT:30,dist:0.8,distSchedule:[[0,1],[30,0.8],[62,1],[76,1.15]],endT:90,aw:true};}
function competitorTuning(){
 var c=(window.__PI&&window.__PI.competitor)||null;
 return (c&&isFinite(c.kc)&&isFinite(c.tauI))?c:{kc:AUTOTUNE.kc,tauI:AUTOTUNE.tauI};}
var AUTOTUNE_SCORES=null;
function autotuneScores(){
 if(!AUTOTUNE_SCORES)AUTOTUNE_SCORES=combinedOf(AUTOTUNE.kc,AUTOTUNE.tauI);
 return AUTOTUNE_SCORES;}
/* Repeat test benchmark choice is LOCAL to this laptop: competitor PI
   (teacher-armed tuning) or the fixed fair MPC. It changes only
   the purple dashed trace + brake line  -  no roster, Firebase or
   reporting change. */
var REPEAT_BENCH='pi';
function applyRepeatTestBenchmark(){
 if(REPEAT_BENCH==='mpc'&&!MPCADV.started)REPEAT_BENCH='pi';
 mpcGateUi();
 var brake=document.getElementById('brakeText');
 if(REPEAT_BENCH==='mpc'){
   var mpcSim=simulateMpc(repeatState());
   STATE.competitorRows=mpcSim.rows;STATE.competitorLabel='MPC';
   brake.innerHTML=
     'Repeat test: unseen SP 55% → 75% at 10 s, down to 63% at 52 s; drain ×0.8 at 30 s, normal at 62 s, ×1.15 at 76 s. '+
     'Purple dashed: MPC benchmark (local, not recorded), scored '+
     Math.round(scoreOf(mpcSim))+'  -  top it. Same valve lag/slew and scoring as your PI; '+
     'it estimates the drain online and never sees future SP or drain moves. Live retuning allowed; your trace redraws with your tuning.';
 }else{
   var comp=competitorTuning();
   var compSim=simulate(repeatState(),comp.kc,comp.tauI);
   STATE.competitorRows=compSim.rows;STATE.competitorLabel='Competitor';
   brake.innerHTML=
     'Repeat test: unseen SP 55% → 75% at 10 s, down to 63% at 52 s; drain ×0.8 at 30 s, normal at 62 s, ×1.15 at 76 s. '+
     'Purple dashed: competitor K<sub>c</sub> '+comp.kc+', τ<sub>I</sub> '+comp.tauI+' s, scored '+
     Math.round(scoreOf(compSim))+'  -  top it. Live retuning allowed; your trace redraws with your tuning.';
 }
 [['benchPi','pi'],['benchMpc','mpc']].forEach(function(pair){
   var b=document.getElementById(pair[0]);if(!b)return;
   var on=REPEAT_BENCH===pair[1];
   b.setAttribute('aria-pressed',String(on));
   b.style.background=on?'#e00122':'';b.style.color=on?'#fff':'';});
}
var STATES={
 0:{kind:'standby',sp0:50,sp1:72,spStep:10,schedule:[[0,50],[10,72],[52,60]],scoreFrom:10,endT:90,kc:1.2,ti:60,phase:'STANDBY · PREVIEW',phaseClass:'pill',clock:'WAITING',
    mode:'AUTO · PREVIEW  -  NOT SCORED',locked:false,
    banner:['Standby  -  preview your tuning','This is a practice simulation of Test 1 (SP 50% → 72% at 10 s, down to 60% at 52 s). Drag K<sub>c</sub> and τ<sub>I</sub>, or run Autotune (standby only), and watch PV and OP respond. Nothing here is scored.'],
    brake:'Preview: Test 1 SP steps 50% → 72% at 10 s, down to 60% at 52 s. Find tuning that is fast without saturating OP.',
    note:'Preview redraws the response.'},
 1:{sp0:50,sp1:70,spStep:10,endT:36,kc:1.8,ti:45,clock:'0:54 LEFT',
    mode:'AUTO · LIVE TUNING',locked:false,
    brake:'SP steps 50% → 70%. Tune K<sub>c</sub> and τ<sub>I</sub> live  -  watch OP, not just PV: a saturated valve cannot react further.',
    note:'Live tuning; dashed = OP.'},
 2:{sp0:60,sp1:60,spStep:null,distT:14,dist:0.62,scoreFrom:14,
    distSchedule:[[0,1],[14,0.62],[48,1],[68,1.25]],endT:58,kc:1.8,ti:45,clock:'0:32 LEFT',
    mode:'AUTO · LIVE TUNING',locked:false,disturbance:true,
    brake:'SP stays at 60%. Drain ×0.62 at 14 s, back to normal at 48 s, ×1.25 at 68 s  -  your PI tuning, not your hand, must reject each move.',
    note:'Tuning rejects the disturbance.'},
 3:{sp0:50,sp1:72,spStep:10,schedule:[[0,50],[10,72],[52,60]],scoreFrom:10,endT:40,kc:2.5,ti:30,clock:'0:50 LEFT',
    mode:'AUTO · TUNING LOCKED',locked:true,
    brake:'SP steps 50% → 72% at 10 s, down to 60% at 52 s, and your tuning is locked. Overshoot now is the integral you chose  -  no rescue.',
    note:'Committed tuning; sliders locked.'},
 4:{sp0:50,sp1:88,spStep:10,endT:26.5,kc:4.5,ti:15,aw:false,clock:'1:04 LEFT',
    mode:'AUTO · LIVE TUNING',locked:false,
    brake:'K<sub>c</sub> 4.5, τ<sub>I</sub> 15 s, anti-windup OFF (demo): OP pinned at 100%, integral still winding  -  it overflows. With anti-windup on, this same tuning peaks near 89%.',
    note:'AW off demo: windup visible early.'},
 5:{kind:'autotune',sp0:50,sp1:72,spStep:10,schedule:[[0,50],[10,72],[52,60]],scoreFrom:10,endT:90,kc:1.8,ti:45,phase:'AUTOTUNE',phaseClass:'pill',clock:'STANDBY',
    mode:'AUTO · AUTOTUNE',locked:false,
    brake:'Autotune: step test, first-order fit, IMC start, brute-force search around it.',
    note:'Step test → FOPDT → IMC → search.'},
 6:{kind:'board',sp0:50,sp1:72,spStep:10,schedule:[[0,50],[10,72],[52,60]],scoreFrom:10,endT:90,kc:2.5,ti:30,phase:'FINAL BOARD',phaseClass:'pill',clock:'UNIT 200 COMPLETE',
    mode:'AUTO · PI',locked:true,
    brake:'Final board: top student vs the autotune benchmark score.',
    note:'Autotune benchmark, not ranked.'},
 7:{sp0:55,sp1:75,spStep:10,schedule:[[0,55],[10,75],[52,63]],scoreFrom:10,
    distT:30,dist:0.8,distSchedule:[[0,1],[30,0.8],[62,1],[76,1.15]],
    endT:90,kc:2.5,ti:30,clock:'90 s TEST',
    mode:'AUTO · LIVE TUNING · REPEAT',locked:false,disturbance:true,repeat:true,
    brake:'Repeat test.',
    note:'Repeat test: unseen two-move scenario vs the competitor tuning.'},
 8:{kind:'replay',sp0:50,sp1:72,spStep:10,schedule:[[0,50],[10,72],[52,60]],scoreFrom:10,endT:45,kc:AUTOTUNE.kc,ti:AUTOTUNE.tauI,phase:'REPLAY',phaseClass:'pill',clock:'REPLAY',
    mode:'AUTOTUNE TUNING · LOCKED',locked:true,
    brake:'Watch autotune run Test 1.',
    note:'Watch autotune run: replay on the student screen.'},
 9:{kind:'sandbox',sp0:50,sp1:50,spStep:null,endT:0,kc:AUTOTUNE.kc,ti:AUTOTUNE.tauI,phase:'YOU ARE THE OPERATOR',phaseClass:'pill',clock:'NO CLOCK · NO SCORE',
    mode:'AUTOTUNE SERVING · YOU DEMAND SP',locked:true,schedule:[[0,50]],distSchedule:[[0,1]],
    brake:'Interactive Setpoint Sandbox. Demand any level from 20% to 92%. You never touch the valve  -  the autotuned PI controller (K<sub>c</sub> 3, τ<sub>I</sub> 8 s) runs the valve for you. Try demanding 88%, then restrict the drain.',
    note:'Your tuned PI controller: student demands setpoints, controller serves.'},
 10:{kind:'race',sp0:U200_REVEAL_MANUAL.h0,sp1:68,spStep:4,schedule:U200_REVEAL_MANUAL.steps,scoreFrom:U200_REVEAL_MANUAL.scoreFrom,endT:U200_REVEAL_MANUAL.duration,duration:U200_REVEAL_MANUAL.duration,kc:AUTOTUNE.kc,ti:AUTOTUNE.tauI,phase:'MANUAL vs AUTOTUNE',phaseClass:'pill',clock:'SAME TEST',
    mode:'AUTOTUNE PI',locked:true,
    brake:'Manual vs autotuned PI on the Unit 100 Round 4 lagged schedule you played by hand (45 s): 40% → 68% at 4 s → 48% at 16 s → 75% at 28 s → 55% at 37 s.',
    note:'Manual vs autotune: same-test head-to-head.'},
 11:{kind:'experiment',sp0:50,sp1:72,spStep:10,schedule:[[0,50],[10,72],[52,60]],scoreFrom:10,endT:90,kc:1.8,ti:45,phase:'EXPERIMENT',phaseClass:'pill',clock:'TEACHER ENDS THE WINDOW',
    mode:'AUTO · LIVE TUNING',locked:false,
    brake:'Experiment freely: Test 1 SP 50% → 72% at 10 s, down to 60% at 52 s; Test 2 drain ×0.62 at 14 s, normal at 48 s, ×1.25 at 68 s. One tuning, scored on both tests.',
    note:'Experiment: unlimited trials, submit best tuning.'},
 12:{kind:'replay',mpc:true,sp0:50,sp1:72,spStep:10,schedule:[[0,50],[10,72],[52,60]],scoreFrom:10,endT:45,kc:AUTOTUNE.kc,ti:AUTOTUNE.tauI,phase:'REPLAY · MPC',phaseClass:'pill',clock:'REPLAY',
    mode:'MPC · PREDICTIVE · LOCKED',locked:true,
    brake:'Watch MPC run Test 1.',
    note:'Watch MPC run: fair predictive control on the student screen.'}
};
var STATE=STATES[1];
function fmt(n,d){return n.toFixed(d);}
function refresh(){
 var Kc=Number(kcEl.value),Ti=tiFromSlider();
 document.getElementById('kcVal').textContent=fmt(Kc,2);
 document.getElementById('tiVal').textContent=Ti+' s';
 var pOnly=STATE.kind==='experiment'&&EXP.mode==='p';
 tiEl.disabled=pOnly;tiEl.setAttribute('aria-disabled',String(pOnly));
 if(pOnly)document.getElementById('tiVal').textContent='∞ · P only';
 SIM=STATE.mpc?simulateMpc(STATE):pOnly?simulateP(STATE,Kc):simulate(STATE,Kc,Ti);
 var rows=SIM.rows;
 var _ci=Math.max(0,Math.min(rows.length-1,Math.round(STATE.endT/0.1)));
 var cur=rows[_ci],prev=rows[Math.max(0,_ci-10)];
 var rate=(cur.h-prev.h)/1.0;
 var pv=Math.min(100,cur.h);
 document.getElementById('schemLevel').textContent=fmt(pv,1)+'%';
 document.getElementById('tankPct').textContent=fmt(pv,1)+'%';
 document.getElementById('roPv').textContent=fmt(pv,1)+'%';
 document.getElementById('rateVal').textContent=(rate>0.05?'\u25b2 ':rate<-0.05?'\u25bc ':'\u2013 ')+fmt(Math.abs(rate),1)+' %/s';
 document.getElementById('roSp').textContent=fmt(cur.sp,1)+'%';
 var err=cur.sp-pv;
 document.getElementById('roErr').textContent=(err<0?'\u2212':err>0?'+':'')+fmt(Math.abs(err),1);
 document.getElementById('roOp').textContent=Math.round(cur.op)+'%';
 document.getElementById('opVal').textContent='OP '+fmt(cur.op,1)+'%';
 var score=SIM.ovf!==null?0:Math.max(0,Math.round(1000-SIM.iae));
 var scoreEl=document.getElementById('scoreVal'),scoreLblEl=document.getElementById('scoreLbl');
 if(STATE.kind==='board'){
   /* Reveal (F10): top-right shows a real combined score, not a dash. */
   var rs=revealScoreBox();
   scoreEl.textContent=rs.val; scoreLblEl.textContent=rs.lbl;
   scoreEl.style.fontSize=rs.small?'0.95rem':'';
 }else{
   scoreEl.style.fontSize='';
   scoreEl.textContent=(STATE.kind==='experiment'?'\u2013':STATE.kind==='standby'||STATE.kind==='autotune'||STATE.kind==='sandbox'||STATE.kind==='race'||(STATE.kind==='replay'&&SIM.iae<0.05))?'\u2013':score;
   scoreLblEl.textContent=STATE.kind==='experiment'?'Score hidden (Stages 1-2)':STATE.repeat?'Repeat test score':'Score';
 }
 document.getElementById('iaeVal').textContent=(STATE.kind==='standby'?'Preview error area ':'Error area ')+fmt(SIM.iae,1)+' %\u00b7s \u00b7 '+(SIM.ovf!==null?'OVERFLOW \u2013 score 0 on this test':'Score = 1000 \u2212 '+fmt(SIM.iae,1));
 /* Bias/P/I values are NOT shown (teacher decision 2026-12-28:
    bias is explained verbally; showing P and I would reveal it
    by subtraction). MT-003 FORK-3: the old OP waterfall drew a
    BIAS segment on a true 0-100 scale, so its width read the
    hidden bias straight off the bar. Demand-vs-stem only now:
    symbolic structure + demand total + stem, one DEMAND
    segment whose width is the demand, never a bias/P/I split.
    MPC likewise: planned demand vs the lagged stem. */
 document.getElementById('opEq').innerHTML=STATE.mpc
   ? 'MPC OP demand = '+fmt(cur.demand,1)+'% · stem '+fmt(cur.op,1)+
     '% · plans 12 s ahead, brakes before SP'
   : 'OP demand = bias'+
   ' <span class="term-p">+ P</span> <span class="term-i">+ I</span> = '+
   fmt(cur.demand,1)+'%'+(cur.sat?' (clamped)':'')+
   ' · stem '+fmt(cur.op,1)+'%';
 function seg(id,from,to){var el=document.getElementById(id);
   var a=Math.max(0,Math.min(100,Math.min(from,to))),b=Math.max(0,Math.min(100,Math.max(from,to)));
   el.style.setProperty('--seg-a',a);el.style.setProperty('--seg-b',b);}
 seg('segDemand',0,cur.demand);
 /* Hatched gap between controller demand and actual stem; dark
    tick at the stem. OP number above stays the actual stem. */
 MtValve.bar(document.getElementById('opBar'),cur.demand,cur.op);
 document.getElementById('opBar').setAttribute('aria-label',
   'Controller output: demand '+fmt(cur.demand,1)+
   ' percent, actual stem '+fmt(cur.op,1)+' percent');
 var sat=document.getElementById('satNote');
 sat.textContent=STATE.mpc?'MPC · 12 s LOOKAHEAD · CURRENT SP ONLY  -  NO PEEKING AT FUTURE SP OR DRAIN'
   :cur.sat?(pOnly?'OP SATURATED  -  P-ONLY: NO INTEGRAL TO WIND UP'
     :STATE.aw===false?'OP SATURATED  -  INTEGRAL WINDING (AW OFF)'
     :'OP SATURATED  -  ANTI-WINDUP HOLDING INTEGRAL')
   :(pOnly?'OP NOT SATURATED · P-ONLY (τ_I = ∞)':'OP NOT SATURATED');
 sat.className='sat'+(!STATE.mpc&&cur.sat?' on':'');
 var liq=document.getElementById('liquid'), H=238*pv/100;
 liq.setAttribute('y',(348-H).toFixed(1)); liq.setAttribute('height',H.toFixed(1));
 liq.setAttribute('fill',pv>=98?'#e00122':pv>=95?'#e0a100':'#9db8c4');
 document.getElementById('tankPct').setAttribute('fill',pv>=98?'#ffffff':'#1a1a1a');
 document.getElementById('tankPct').setAttribute('y', pv>=55?(348-H+24).toFixed(1):(348-H-10).toFixed(1));
 draw();
 if(STATE.kind==='experiment')expUpdate();
}
function setHeat(n){
 /* MPC comparison gating: Watch MPC (12) is unreachable until the
    explicit Start step in Reveal. */
 if(n===12&&!MPCADV.started){n=6;}
 STATE=STATES[n]; if(STATE.kind!=='replay')RP.playing=false; else {RP.t=0;STATE.endT=0;}
 if(STATE.kind!=='sandbox')SV.playing=false;
 else {SV.t=0;STATE.endT=0;STATE.schedule=[[0,50]];STATE.distSchedule=[[0,1]];
   document.getElementById('orderLog').textContent='You demand the level. The autotuned controller moves the valve.';
   document.getElementById('drainBtn').textContent='Restrict drain';}
 document.querySelectorAll('.mockbar button').forEach(function(b){
   b.setAttribute('aria-pressed', String(Number(b.dataset.heat)===n));});
 document.querySelectorAll('#phaseNav button').forEach(function(b){
   if(Number(b.dataset.view)===n)b.setAttribute('aria-current','true');
   else b.removeAttribute('aria-current');});
 var _mn=document.getElementById('mockNote');if(_mn)_mn.textContent=STATE.note;
 var phase=document.getElementById('phasePill');
 phase.textContent=STATE.phase||'RUNNING';
 phase.className=STATE.phaseClass||'pill running';
 document.getElementById('clockPill').textContent=STATE.clock||'0:32 LEFT';
 var banner=document.getElementById('banner');
 if(STATE.banner){banner.hidden=false;
   document.getElementById('ovTitle').textContent=STATE.banner[0];
   document.getElementById('ovText').innerHTML=STATE.banner[1];
 }else banner.hidden=true;
 document.getElementById('brakeText').innerHTML=STATE.brake;
 STATE.competitorRows=null;STATE.competitorLabel=null;
 if(STATE.repeat)applyRepeatTestBenchmark();
 if(STATE.kind==='replay'){
   document.getElementById('rpLabel').textContent=STATE.mpc
     ?'WATCHING MPC RUN TEST 1':'WATCHING AUTOTUNE RUN TEST 1';
   if(STATE.mpc){RP.speed=4;
     document.getElementById('rpSpeed').textContent='Speed 4×';}
   document.getElementById('brakeText').innerHTML=STATE.mpc
     ? 'Watch MPC run Test 1 on the same screen you played: SP 50% → 72% at 10 s, down to 60% at 52 s. '+
       'Orange: OP demand it plans 12 s ahead · Grey dashed: lagged valve stem · Black: tank level. '+
       'Fair: same actuator lag, slew and scoring as your PI; it sees only the current SP and estimates the drain online  -  no peeking at future moves. '+
       'Its final score is '+Math.round(mpcScores().s1)+' (autotune PI: '+Math.round(autotuneScores().s1)+').'
     : 'Watch autotune run Test 1 on the same screen you played: SP 50% → 72% at 10 s, down to 60% at 52 s, '+
     'K<sub>c</sub> 1.9, τ<sub>I</sub> 9 s. Its final score is '+Math.round(autotuneScores().s1)+'.';
 }
 if(STATE.kind==='experiment'){
   var ab=autotuneScores();
   document.getElementById('brakeText').innerHTML=STATE.brake+
     ' Autotune benchmark '+Math.round(ab.s1)+' + '+Math.round(ab.s2)+' = '+Math.round(ab.combined)+'  -  top it.';
   var eb=document.getElementById('expBench');
   if(eb)eb.textContent=Math.round(ab.s1)+' + '+Math.round(ab.s2)+' = '+Math.round(ab.combined);
 }
 var standby=STATE.kind==='standby', at=STATE.kind==='autotune', bd=STATE.kind==='board', rp=STATE.kind==='replay', sv=STATE.kind==='sandbox', rc=STATE.kind==='race', ex=STATE.kind==='experiment';
 document.getElementById('autotune').className=at?'on':'';
 document.getElementById('board').className=bd?'on':'';
 document.getElementById('replayBar').style.display=rp?'flex':'none';
 document.getElementById('repeatBar').style.display=STATE.repeat?'flex':'none';
 document.getElementById('orderBar').style.display=sv?'flex':'none';
 document.getElementById('race').style.display=rc?'block':'none';
 document.getElementById('expBar').style.display=ex?'flex':'none';
 if(ex&&!EXP.best){EXP.test=1;}
 if(rc)requestAnimationFrame(drawRace);
 if(sv)svStart();
 if(rp&&!RP.playing&&RP.t===0)rpStart();
 document.querySelector('.work').style.display=(at||bd||rc)?'none':'';
 if(bd)renderReveal();
 if(at)runAutotune();
 var atBtn=document.getElementById('autotuneBtn');
 atBtn.disabled=!(standby||at);
 atBtn.textContent=at?'Autotune…':standby?'Autotune…':'Autotune (standby only)';
 document.getElementById('howto').style.display=standby?'':'none';
 document.getElementById('brakeLine').style.display=(standby||at||bd||rc||ex)?'none':'';
 var mode=document.getElementById('modePill');
 mode.textContent=STATE.mode;
 mode.className='pill '+(STATE.locked?'lock-pill':'auto-pill');
 document.querySelectorAll('.tval').forEach(function(el){
   el.style.color=STATE.locked?'#4d4d4d':'#b8011c';});
 var startKc=STATE.kc,startTi=STATE.ti;
 if(STATE.repeat&&window.__PI&&window.__PI.submittedBest){
   startKc=window.__PI.submittedBest.kc;startTi=window.__PI.submittedBest.ti;}
 if(STATE.kind==='experiment'&&EXP.best&&window.__PI&&window.__PI.restoredBest){
   startKc=EXP.best.kc;startTi=EXP.best.ti;window.__PI.restoredBest=false;}
 if(STATE.kind==='experiment'&&EXP.imcUsed&&EXP.imcPreset){
   startKc=EXP.imcPreset.kc;startTi=EXP.imcPreset.tauI;}
 kcEl.value=startKc; tiEl.value=tiToSlider(startTi);
 [kcEl,tiEl,document.getElementById('kcMinus'),document.getElementById('kcPlus'),
  document.getElementById('tiMinus'),document.getElementById('tiPlus')].forEach(function(el){
    el.disabled=!!STATE.locked||!!(window.__PI&&window.__PI.spectator);});
 var _sb=document.getElementById('expSubmit');
 if(_sb)_sb.disabled=!!(window.__PI&&window.__PI.spectator)||
   (typeof EXP!=='undefined'&&!EXP.best)||
   (U200.locked&&(U200.stage===1||U200.stage===4));
 var pill=document.getElementById('drainPill');
 if(STATE.disturbance){
   pill.textContent='DRAIN RESTRICTED';
   pill.style.cssText='flex:0 0 auto;margin-top:.5rem;text-align:center;padding:.5rem .4rem;border-radius:3px;font-size:.8rem;font-weight:900;letter-spacing:.06em;background:#fdf3e0;color:#7a4d00;border:1px solid #b7791f';
 }else{
   pill.textContent=STATE.mpc?'LIC-101 · AUTO · MPC':(STATE.kind==='experiment'&&EXP.mode==='p')?'LIC-101 · AUTO · P-ONLY':'LIC-101 · AUTO · PI';
   pill.style.cssText='flex:0 0 auto;margin-top:.5rem;text-align:center;padding:.5rem .4rem;border-radius:3px;font-size:.8rem;font-weight:900;letter-spacing:.06em;background:#e6f4ea;color:#0f5a26;border:1px solid #7fa98c';
 }
 ['hvL','hvR'].forEach(function(id){var el=document.getElementById(id);
   el.setAttribute('fill',STATE.disturbance?'#fdf3e0':'#fff');
   el.setAttribute('stroke',STATE.disturbance?'#b7791f':'#333');});
 document.getElementById('hvLabel').setAttribute('fill',STATE.disturbance?'#7a4d00':'#333');
 refresh();syncStageChrome();
}
kcEl.addEventListener('input',refresh);
tiEl.addEventListener('input',refresh);
function bump(el,d){el.value=Math.max(Number(el.min),Math.min(Number(el.max),Number(el.value)+d));if(STATE.kind==='experiment'&&typeof EXP!=='undefined'&&EXP.mode!=='p')EXP.touched=true;refresh();}
document.getElementById('kcMinus').addEventListener('click',function(){bump(kcEl,-0.1);});
document.getElementById('kcPlus').addEventListener('click',function(){bump(kcEl,0.1);});
document.getElementById('tiMinus').addEventListener('click',function(){bump(tiEl,-40);});
document.getElementById('tiPlus').addEventListener('click',function(){bump(tiEl,40);});
document.getElementById('autotuneBtn').addEventListener('click',function(){setHeat(5);});
[['benchPi','pi'],['benchMpc','mpc']].forEach(function(pair){
 document.getElementById(pair[0]).addEventListener('click',function(){
   REPEAT_BENCH=pair[1];
   if(STATE.repeat){applyRepeatTestBenchmark();refresh();}});});
/* Autotune is standby/preview only (user decision): during a heat
   the button is disabled, so a scored heat is tuned by the student. */

/* --- Autotune: step test -> FOPDT fit -> IMC -> brute-force vicinity --- */
var AT=null;
function stepTest(){
 var dt=0.1,h=50,rows=[],valve=newValve(41.44);
 for(var t=0;t<=240.001;t+=dt){var demand=t>=10?51.44:41.44;
   var stem=stepValve(valve,demand,dt);
   if(Math.round(t/dt)%5===0)rows.push({t:t,h:h,u:stem});
   h=stepTank(h,stem,1,dt);}
 var hss=rows[rows.length-1].h, Kp=(hss-50)/10;
 var target=50+0.632*(hss-50), tau=0;
 for(var k=0;k<rows.length;k++)if(rows[k].h>=target){tau=rows[k].t-10;break;}
 /* Dead time from the tangent at the steepest point intercepting
    the initial level; this plant has almost none, which is itself
    the lesson: theta ~ 0, so lambda sets the IMC aggression. */
 var theta=1.65; /* effective dead time: 3 x 0.55 s actuator lags */
 return {rows:rows,hss:hss,Kp:Kp,tau:tau,theta:theta,target:target};
}
function runAutotune(){
 var st=stepTest(), lam=Number(document.getElementById('lambda').value);
 document.getElementById('lambdaVal').textContent=lam+' s';
 var imc0=imcInitialTuning(lam);
 var KcI=imc0.kc, TiI=imc0.tauI;
 document.getElementById('atKp').textContent=st.Kp.toFixed(2)+' %/%';
 document.getElementById('atTau').textContent=st.tau.toFixed(0)+' s';
 document.getElementById('atTheta').textContent=st.theta.toFixed(1)+' s';
 document.getElementById('atKc').textContent=KcI.toFixed(2);
 document.getElementById('atTi').textContent=TiI.toFixed(0)+' s';
 /* step-response plot */
 var cv2=document.getElementById('stepCv'),dpr=devicePixelRatio||1;
 var W=cv2.clientWidth,H=cv2.clientHeight;cv2.width=W*dpr;cv2.height=H*dpr;
 var g=cv2.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);
 var L=44,R=12,T=14,B=24,pw=W-L-R,ph=H-T-B;
 var X=function(t){return L+t/240*pw},Y=function(v){return T+(1-(v-40)/45)*ph};
 g.font='11px Montserrat, Arial, sans-serif';g.fillStyle='#4d4d4d';
 [50,60,70].forEach(function(v){g.strokeStyle='#e2e2e2';g.beginPath();
   g.moveTo(L,Y(v));g.lineTo(L+pw,Y(v));g.stroke();g.textAlign='right';
   g.fillText(String(v),L-6,Y(v)+4);});
 g.textAlign='left';g.fillText('PV %',L,T-3);
 g.strokeStyle='#146c2e';g.setLineDash([5,4]);g.beginPath();
 g.moveTo(L,Y(st.target));g.lineTo(L+pw,Y(st.target));g.stroke();g.setLineDash([]);
 g.fillStyle='#146c2e';g.fillText('63.2% → τ',X(10+st.tau)+5,Y(st.target)-5);
 g.beginPath();g.moveTo(X(10+st.tau),Y(40));g.lineTo(X(10+st.tau),Y(st.target));
 g.strokeStyle='#146c2e';g.stroke();
 g.beginPath();st.rows.forEach(function(r,idx){idx?g.lineTo(X(r.t),Y(r.h)):g.moveTo(X(r.t),Y(r.h));});
 g.strokeStyle='#1a1a1a';g.lineWidth=2.5;g.stroke();g.lineWidth=1;
 g.fillStyle='#b8011c';g.fillText('OP step +10% at 10 s',X(12),Y(47));
 g.fillStyle='#4d4d4d';g.fillText('0 s',X(0),H-7);
 g.textAlign='right';g.fillText('240 s',X(240),H-7);g.textAlign='left';
 /* brute-force vicinity: K_c x tau_I grid, PI, AW on */
 var kcs=[],tis=[],NK=22,NT=22;
 for(var a=0;a<NK;a++)kcs.push(KcI*Math.pow(6,a/(NK-1)-0.35));
 for(var b=0;b<NT;b++)tis.push(TiI*Math.pow(8,b/(NT-1)-0.55));
 var grid=[],best=null;
 tis.forEach(function(Ti){var row=[];
   kcs.forEach(function(Kc){
     var score=combinedOf(Kc,Ti).combined;
     row.push(score);
     if(!best||score>best.score)best={Kc:Kc,Ti:Ti,score:score};
   });grid.push(row);});
 AT={best:best,imc:{Kc:KcI,Ti:TiI}};
 var imcScore=combinedOf(KcI,TiI).combined;
 document.getElementById('atBest').innerHTML=
   'Best near IMC: K<sub>c</sub> '+best.Kc.toFixed(2)+', τ<sub>I</sub> '+best.Ti.toFixed(0)+
   ' s → combined '+Math.round(best.score)+' / 2000'+
   ' (IMC alone: '+Math.round(imcScore)+')';
 var cv3=document.getElementById('heatCv');
 W=cv3.clientWidth;H=cv3.clientHeight;cv3.width=W*dpr;cv3.height=H*dpr;
 g=cv3.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);
 L=48;R=12;T=12;B=30;pw=W-L-R;ph=H-T-B;
 var cw=pw/NK,ch=ph/NT;
 for(var yy=0;yy<NT;yy++)for(var xx=0;xx<NK;xx++){
   var sc=grid[yy][xx],f=Math.max(0,Math.min(1,(sc-900)/1000));
   g.fillStyle=sc===0?'#3d3d3d':'rgb('+Math.round(240-190*f)+','+
     Math.round(200-60*f)+','+Math.round(190-150*f)+')';
   g.fillRect(L+xx*cw,T+ph-(yy+1)*ch,Math.ceil(cw),Math.ceil(ch));}
 function gx(Kc){return L+(Math.log(Kc/KcI)/Math.log(6)+0.35)*pw;}
 function gy(Ti){return T+ph-(Math.log(Ti/TiI)/Math.log(8)+0.55)*ph;}
 g.strokeStyle='#111';g.lineWidth=2;
 var ix=gx(KcI),iy=gy(TiI);
 g.beginPath();g.moveTo(ix-6,iy-6);g.lineTo(ix+6,iy+6);
 g.moveTo(ix+6,iy-6);g.lineTo(ix-6,iy+6);g.stroke();
 g.beginPath();g.arc(gx(best.Kc),gy(best.Ti),8,0,7);g.stroke();g.lineWidth=1;
 g.font='11px Montserrat, Arial, sans-serif';g.fillStyle='#333';
 g.fillText('K_c →',L+pw-34,H-8);
 g.fillText(kcs[0].toFixed(2),L,H-8);
 g.save();g.translate(13,T+ph/2);g.rotate(-Math.PI/2);
 g.textAlign='center';g.fillText('τ_I (s) →',0,0);g.restore();g.textAlign='left';
 g.fillText(tis[NT-1].toFixed(0),14,T+10);
 g.fillText(tis[0].toFixed(0),14,T+ph);
}
document.getElementById('lambda').addEventListener('input',runAutotune);
/* Reveal top-right score (F10): this student's re-simulated combined
   from the recorded snapshot (keyed by uid; code match as fallback,
   display code is hyphenated), else their submitted combined, else
   the top student's combined, else a plain no-submission label. */
function revealScoreBox(){
 var data=(window.__PI&&window.__PI.revealData)||null;
 var students=(data&&data.students)||{};
 var own=null;
 if(window.__PI&&window.__PI.uid&&students[window.__PI.uid])
   own=students[window.__PI.uid];
 if(!own){
   var norm=function(c){return String(c||'').replace(/[^A-Za-z0-9]/g,'').toUpperCase();};
   var code=norm(document.getElementById('idCode').textContent);
   if(code)Object.values(students).forEach(function(r){
     if(!own&&r&&norm(r.code)===code)own=r;});
 }
 if(own&&isFinite(+own.bestScore))
   return {val:String(Math.round(+own.bestScore)),lbl:'Your combined'};
 var sb=(window.__PI&&window.__PI.submittedBest)||null;
 if(sb&&isFinite(+sb.combined))
   return {val:String(Math.round(+sb.combined)),lbl:'Your combined'};
 var top=null;
 Object.values(students).forEach(function(r){
   if(r&&isFinite(+r.bestScore)&&(!top||+r.bestScore>+top.bestScore))top=r;});
 if(top)return {val:String(Math.round(+top.bestScore)),lbl:'Top combined'};
 return {val:'No submission',lbl:'Your combined',small:true};
}
/* 3-Act MPC comparison: Act 1 students vs Autotuned PI only; Act 2
   explicit Start; Act 3 three-way comparison (board + trend +
   Watch MPC + Repeat test MPC benchmark all unlock together). */
var MPCADV={started:false};
window.__MPCADV=MPCADV;
function mpcGateUi(){
 var u=window.__U200||{locked:false,topName:null};
 var comp=(window.__PI&&window.__PI.competitor)||null;
 var topName=u.topName||(comp&&comp.name)||'Top Student';
 var btn=document.getElementById('startMpc');
 if(btn){btn.disabled=MPCADV.started;
   /* In a room only the instructor startes (roster mpcFinal);
      the student-side button exists only in solo practice. */
   btn.style.display=(u.locked&&!MPCADV.started)?'none':'';
   btn.textContent=MPCADV.started?'MPC comparison started':'Start MPC comparison: MPC';}
 var act=document.getElementById('mpcAct');
 if(act)act.textContent=MPCADV.started
   ?'ACT 2 · Three-way comparison: '+topName+' vs Autotuned PI vs MPC'
   :'ACT 1 · '+topName+' vs Autotuned PI';
 var log=document.getElementById('mpcLog');
 if(log&&MPCADV.started)log.textContent='Act 2: MPC comparison MPC started  -  three-way comparison on the identical lagged plant, same scoring.';
 else if(log)log.textContent=u.locked
   ?'Act 1: '+topName+' vs autotuned PI only. Your instructor startes the MPC comparison from the console when the room is ready.'
   :'Act 1: '+topName+' vs autotuned PI only. Something else has been watching the tank…';
 var bench=document.getElementById('benchMpc');
 if(bench){bench.disabled=!MPCADV.started;
   bench.title=MPCADV.started?'':'Locked until the MPC comparison is started in Reveal';}
 document.querySelectorAll('#phaseNav button').forEach(function(b){
   if(Number(b.dataset.view)===12)b.disabled=!MPCADV.started;});
}
document.getElementById('startMpc').addEventListener('click',function(){
 if(MPCADV.started)return;
 if(window.__U200&&window.__U200.locked)return; /* instructor-only in a room */
 MPCADV.started=true;
 document.getElementById('mpcLog').textContent=
   'ACT 2 · The MPC comparison is MPC: it plans 12 s ahead through the same lagged valve, sees only the current SP, and estimates the drain online. Three-way comparison below  -  same plant, same scoring.';
 mpcGateUi();
 if(STATE.kind==='board')renderReveal();
});
document.getElementById('mathBtn').addEventListener('click',function(){
 var panel=document.getElementById('mathPanel');
 panel.hidden=!panel.hidden;
 this.setAttribute('aria-expanded',String(!panel.hidden));});
document.getElementById('mathClose').addEventListener('click',function(){
 document.getElementById('mathPanel').hidden=true;
 document.getElementById('mathBtn').setAttribute('aria-expanded','false');});
function renderReveal(){
 var data=(window.__PI&&window.__PI.revealData)||null;
 var rowsEl=document.getElementById('boardRows');
 var auto=autotuneScores();
 function row(rank,name,s1,s2,tot,ghost){
   var d=document.createElement('div');
   d.className='board-row'+(ghost?' ghost':'');
   [rank,name,Math.round(s1),Math.round(s2),Math.round(tot)].forEach(function(v,i){
     var sp=document.createElement('span');
     if(i===4)sp.className='tot';
     sp.textContent=v; d.appendChild(sp);});
   return d;}
 rowsEl.textContent='';
 rowsEl.appendChild(row(' - ','AUTOTUNE PI · benchmark · not a student (K_c 1.9, τ_I 9 s, re-searched under τ_I ≥ 3 s student floor, exact model)',
   auto.s1,auto.s2,auto.combined,true));
 var mpc=mpcScores();
 if(MPCADV.started)
  rowsEl.appendChild(row(' - ','MPC · MPC COMPARISON · predictive benchmark · not a student (fair: current SP only, drain estimated online, same valve/scoring  -  Watch MPC)',
   mpc.s1,mpc.s2,mpc.combined,true));
 var students=[];
 if(data&&data.students){
   students=Object.values(data.students)
     .filter(function(r){return r&&isFinite(+r.bestScore);})
     .sort(function(a,b){return (+b.bestScore)-(+a.bestScore);});
 }
 if(!students.length){
   var d=document.createElement('div');d.className='board-row';
   d.innerHTML='<span> - </span><span>No recorded submissions yet  -  reveal appears when the teacher closes submissions.</span><span> - </span><span> - </span><span class="tot"> - </span>';
   rowsEl.appendChild(d);
 }else{
   students.forEach(function(r,i){
     rowsEl.appendChild(row(i+1,(r.name||'Student')+' (K_c '+r.kc+', τ_I '+r.tauI+' s)',
       +r.scoreStep||0,+r.scoreDist||0,+r.bestScore,false));});
 }
 var top=students[0]||null;
 if(!top){
   /* Stage 4 Act 1 before/without a snapshot: race the room's
      actual #1 (config competitorName/K_c/tau_I); solo falls back
      to this student's best run. Scores re-simulated here. */
   var comp2=(window.__PI&&window.__PI.competitor)||null;
   var localBest=(window.__PI&&window.__PI.submittedBest)||EXP.best||null;
   var cand=(comp2&&comp2.name)?{name:comp2.name,kc:comp2.kc,tauI:comp2.tauI}
     :localBest?{name:'Your best run',kc:localBest.kc,tauI:localBest.ti}:null;
   if(cand&&isFinite(cand.kc)&&isFinite(cand.tauI)){
     var cs=combinedOf(cand.kc,cand.tauI);
     top={name:cand.name,kc:cand.kc,tauI:cand.tauI,
       scoreStep:cs.s1,scoreDist:cs.s2,bestScore:cs.combined};
   }
 }
 if(window.__U200)window.__U200.topName=top?(top.name||null):null;
 var verdict=document.getElementById('boardVerdict');
 if(top){
   var gap=Math.round(auto.combined-top.bestScore);
   verdict.textContent=(gap>0
     ? 'Autotune leads the top student by '+gap+' points  -  it searched tunings offline on the exact model. That gap is why plants run in AUTO.'
     : gap<0 ? 'The top student outscored autotune by '+(-gap)+' points. Tuning works.'
     : 'Top student tied the autotune benchmark.')
     +' Scores re-simulated by the console from submitted K_c + τ_I.';
 }else verdict.textContent='Scores are re-simulated by the console from each submitted K_c + τ_I  -  never taken from student laptops.';
 document.getElementById('arcTop').textContent=top?Math.round(top.bestScore):' - ';
 document.getElementById('arcTopName').textContent=top?(top.name||'top student'):'top student';
 document.getElementById('arcAuto').textContent=Math.round(auto.combined);
 var comp=competitorTuning();
 var remScore=Math.round(scoreOf(simulate(repeatState(),comp.kc,comp.tauI)));
 document.getElementById('arcRepeatTest').textContent='Top '+remScore;
 document.getElementById('arcRepeatTestNote').textContent=
   'Competitor K_c '+comp.kc+', τ_I '+comp.tauI+' s scored '+remScore+' on the unseen test. Live retuning allowed.';
 document.getElementById('arcMpc').textContent=MPCADV.started?Math.round(mpc.combined):'???';
 document.getElementById('arcMpcNote').textContent=MPCADV.started
   ?(top?'vs top student '+Math.round(top.bestScore)+' · autotune '+Math.round(auto.combined):'combined, both tests')
   :'not yet started';
 mpcGateUi();
 var race=raceScores();
 document.getElementById('arcManual').textContent=Math.round(race.manual);
 document.getElementById('arcManualAuto').textContent=Math.round(race.auto);
 drawBoard(top);
}
var COMPARISON={state:'hidden',frac:0,test:1,raf:0,top:null};
function comparisonDraw(){drawBoard(COMPARISON.top);}
function comparisonSet(state){
 COMPARISON.state=state;
 var lbl=document.getElementById('comparisonState');
 var btn=document.getElementById('comparisonToggle');
 if(lbl)lbl.textContent=state==='hidden'?'hidden  -  click the chart or Reveal to play'
  :state==='revealing'?'revealing…':'shown  -  click chart to hide, click again to replay';
 if(btn)btn.textContent=state==='shown'?'Hide comparison traces':'Reveal comparison traces';
}
function comparisonPlay(){
 cancelAnimationFrame(COMPARISON.raf);
 if(matchMedia('(prefers-reduced-motion: reduce)').matches){
   COMPARISON.frac=1;comparisonSet('shown');comparisonDraw();return;}
 comparisonSet('revealing');var t0=performance.now();
 var step=function(now){COMPARISON.frac=Math.min(1,(now-t0)/4000);
   comparisonDraw();
   if(COMPARISON.frac<1)COMPARISON.raf=requestAnimationFrame(step);
   else comparisonSet('shown');};
 COMPARISON.raf=requestAnimationFrame(step);
}
function comparisonToggle(){
 if(COMPARISON.state==='shown'){cancelAnimationFrame(COMPARISON.raf);
   COMPARISON.frac=0;comparisonSet('hidden');comparisonDraw();}
 else{COMPARISON.frac=0;comparisonPlay();}
}
document.getElementById('comparisonToggle').addEventListener('click',comparisonToggle);
document.getElementById('boardCv').addEventListener('click',comparisonToggle);
document.getElementById('comparisonTest2').addEventListener('click',function(){
 COMPARISON.test=COMPARISON.test===1?2:1;
 this.setAttribute('aria-pressed',String(COMPARISON.test===2));
 this.textContent=COMPARISON.test===2?'Test 1 climax':'Test 2 debrief';
 COMPARISON.frac=0;comparisonPlay();});
window.__COMPARISON=COMPARISON;window.__comparisonToggle=comparisonToggle;
function drawBoard(top){
 COMPARISON.top=top;
 var bt=document.getElementById('boardTrendTitle');
 if(bt)bt.textContent=(top?(top.name||'Top student'):'Top student')+
   ' vs autotune'+(MPCADV.started?' vs MPC':'')+(COMPARISON.test===2
   ?'  -  TEST 2 TREND (DRAIN ×0.62 → ×1 → ×1.25, SP 60%)'
   :'  -  Test 1 trend (SP 50→72→60%)');
 var cv4=document.getElementById('boardCv'),dpr=devicePixelRatio||1;
 var W=cv4.clientWidth,H=cv4.clientHeight;cv4.width=W*dpr;cv4.height=H*dpr;
 var g=cv4.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);
 var L=104,R=16,T=26,B=28,pw=W-L-R,ph=H-T-B;
 var X=function(t){return L+t/90*pw},Y=function(v){return T+(1-v/100)*ph};
 g.font='11px Montserrat, Arial, sans-serif';
 [0,25,50,75,100].forEach(function(v){
  g.strokeStyle=v===100?'#e00122':'#e2e2e2';g.setLineDash(v===100?[6,4]:[]);
  g.beginPath();g.moveTo(L,Y(v));g.lineTo(L+pw,Y(v));g.stroke();g.setLineDash([]);
  g.fillStyle=v===100?'#b8011c':'#4d4d4d';g.textAlign='right';
  g.fillText(v===100?'100 OVERFLOW':String(v),L-8,Y(v)+4);});
 g.textAlign='left';g.fillStyle='#4d4d4d';
 g.fillText('0 s',X(0),H-8);g.textAlign='right';g.fillText('90 s',X(90),H-8);g.textAlign='left';
 var heat=testState(COMPARISON.test);
 var series=[['#e00122',null,'sp'],['#5b4a8a',[7,4],AUTOTUNE.kc,AUTOTUNE.tauI]];
 if(MPCADV.started)series.push(['#b7791f',[2,3],'mpc']);
 if(top&&isFinite(+top.kc)&&isFinite(+top.tauI))series.push(['#1a1a1a',null,+top.kc,+top.tauI]);
 var tMax=90*COMPARISON.frac;
 series.forEach(function(cfg){
  var sim=cfg[2]==='sp'?null:cfg[2]==='mpc'?simulateMpc(heat):simulate(heat,cfg[2],cfg[3]);
  g.beginPath();g.setLineDash(cfg[1]||[]);
  for(var t=0;t<=tMax;t+=0.5){
   var v=cfg[2]==='sp'?(COMPARISON.test===2?60:(t>=52?60:t>=10?72:50)):Math.min(100,sim.rows[Math.round(t/0.1)].h);
   t?g.lineTo(X(t),Y(v)):g.moveTo(X(t),Y(v));}
  g.strokeStyle=cfg[0];g.lineWidth=2.5;g.stroke();g.setLineDash([]);g.lineWidth=1;});
 /* End labels (F11): fixed 72%/80% anchors overprint when the plot
    is short (and the traces/scores are close), so enforce a minimum
    vertical separation around their midpoint, clamped inside the
    plot, with a white halo so text stays legible over the traces.
    X is clamped so a long name never clips at the right edge. */
 var autoLbl='Autotune '+Math.round(COMPARISON.test===2?autotuneScores().s2:autotuneScores().s1);
 var topLbl=top?(top.name||'Top')+' '+Math.round(+(COMPARISON.test===2?top.scoreDist:top.scoreStep)||0):null;
 var yAuto=Y(72),yTop=Y(80),minSep=16;
 if(topLbl&&Math.abs(yTop-yAuto)<minSep){
   var mid=(yTop+yAuto)/2;
   yTop=mid-minSep/2; yAuto=mid+minSep/2;
   if(yTop<T+11){yTop=T+11; yAuto=yTop+minSep;}
   if(yAuto>T+ph-4){yAuto=T+ph-4; yTop=yAuto-minSep;}
 }
 function endLbl(text,color,y){
   var x=Math.min(X(58),Math.max(L,W-R-g.measureText(text).width));
   g.strokeStyle='rgba(255,255,255,.85)';g.lineWidth=3;
   g.strokeText(text,x,y);
   g.fillStyle=color;g.fillText(text,x,y);g.lineWidth=1;
 }
 endLbl(autoLbl,'#5b4a8a',yAuto);
 if(topLbl)endLbl(topLbl,'#111',yTop);
 document.getElementById('boardTrendNote').textContent=(top
   ? 'Black: '+(top.name||'top student')+' (K_c '+top.kc+', τ_I '+top.tauI+' s) · Purple dashed: autotune PI (K_c 1.9, τ_I 9 s) · Red: SP. Same plant, same step, same scoring.'
   : 'Purple dashed: autotune PI (K_c 1.9, τ_I 9 s) · Red: SP. Top-student trace appears with the recorded results.')
   +(MPCADV.started?' Gold dotted: MPC MPC comparison  -  three-way comparison on the identical lagged plant.':'');
}
document.getElementById('applyBest').addEventListener('click',function(){
 if(!AT)return; setHeat(0);
 kcEl.value=Math.min(KC_MAX,AT.best.Kc); tiEl.value=tiToSlider(Math.max(1,Math.min(180,AT.best.Ti)));
 refresh();
});
document.querySelectorAll('.mockbar button').forEach(function(b){
 b.addEventListener('click',function(){setHeat(Number(b.dataset.heat));});});var RP={t:0,playing:false,speed:4,last:0};
function rpTick(now){
 if(!RP.playing||STATE.kind!=='replay')return;
 var dt=(now-RP.last)/1000;RP.last=now;
 RP.t=Math.min(90,RP.t+dt*RP.speed);STATE.endT=RP.t;
 document.getElementById('rpClock').textContent='t = '+Math.max(0,RP.t).toFixed(0)+' s / 90 s';
 refresh();
 if(RP.t>=90){RP.playing=false;document.getElementById('rpPlay').textContent='Play';return;}
 requestAnimationFrame(rpTick);
}
function rpStart(){RP.playing=true;RP.last=performance.now();
 document.getElementById('rpPlay').textContent='Pause';requestAnimationFrame(rpTick);}
document.getElementById('rpPlay').addEventListener('click',function(){
 if(RP.playing){RP.playing=false;this.textContent='Play';}
 else{if(RP.t>=90)RP.t=0;rpStart();}});
document.getElementById('rpRestart').addEventListener('click',function(){
 RP.t=0;STATE.endT=0;refresh();rpStart();});
document.getElementById('rpSpeed').addEventListener('click',function(){
 RP.speed=RP.speed===4?1:RP.speed===1?8:4;this.textContent='Speed '+RP.speed+'×';});
var SV={t:0,playing:false,speed:4,last:0};
function svTick(now){
 if(!SV.playing||STATE.kind!=='sandbox')return;
 var dt=(now-SV.last)/1000;SV.last=now;
 SV.t=Math.min(90,SV.t+dt*SV.speed);STATE.endT=SV.t;refresh();
 if(SV.t>=90){SV.playing=false;return;}
 requestAnimationFrame(svTick);
}
function svStart(){if(SV.playing)return;SV.playing=true;SV.last=performance.now();
 requestAnimationFrame(svTick);}
function orderSp(sp){
 STATE.schedule.push([SV.t,sp]);
 document.getElementById('orderLog').textContent=
  'Demanded '+sp+'% at t='+SV.t.toFixed(0)+' s. Watch OP move  -  you did not touch the valve.';
 refresh();
}
document.getElementById('demandSp').addEventListener('input',function(){
 document.getElementById('demandVal').textContent=this.value+'%';});
document.getElementById('orderBtn').addEventListener('click',function(){
 orderSp(Number(document.getElementById('demandSp').value));});
document.querySelectorAll('.presetSp').forEach(function(b){
 b.addEventListener('click',function(){orderSp(Number(b.dataset.sp));});});
document.getElementById('drainBtn').addEventListener('click',function(){
 var cur=STATE.distSchedule[STATE.distSchedule.length-1][1];
 var next=cur===1?0.75:1;
 STATE.distSchedule.push([SV.t,next]);
 this.textContent=next===1?'Restrict drain':'Open drain';
 document.getElementById('orderLog').textContent=next===1?
  'Drain back to normal. The controller re-trims OP by itself.':
  'Drain restricted. Nobody told the controller  -  watch it reject the disturbance.';
 refresh();});
var RACE_SCORES=null;
function raceScores(){
 if(RACE_SCORES)return RACE_SCORES;
 var heat={sp0:U200_REVEAL_MANUAL.h0,sp1:68,spStep:4,schedule:U200_REVEAL_MANUAL.steps,scoreFrom:U200_REVEAL_MANUAL.scoreFrom,endT:U200_REVEAL_MANUAL.duration,duration:U200_REVEAL_MANUAL.duration,aw:true};
 var autoSim=simulate(heat,AUTOTUNE.kc,AUTOTUNE.tauI);
 var auto=scoreOf(autoSim);
 var h=U200_REVEAL_MANUAL.h0,u=19.53*Math.sqrt(U200_REVEAL_MANUAL.h0/100),dt=0.1,seed=7,iae=0,ovf=false;
 var mv=newValve(u); /* manual demand also travels through the lagged stem */
 function rnd(){seed=(seed*1103515245+12345)%2147483648;return seed/2147483648;}
 for(var i=0;i<=450;i++){
  var t=i*dt, sp=t>=37?55:t>=28?75:t>=16?48:t>=4?68:40;
  if(i%20===0){
   var target=19.53*Math.sqrt(sp/100)*0.97+0.55*(sp-h)+(rnd()-0.5)*1.5;
   u+=Math.max(-6,Math.min(6,target-u));
   u=Math.max(0,Math.min(100,u));}
  if(h>=100)ovf=true;
  if(t>=4)iae+=Math.max(0,Math.abs(sp-h)-2)*dt;
  h=stepTank(h,stepValve(mv,u,dt),1,dt);}
 RACE_SCORES={manual:ovf?0:Math.max(0,1000-iae),auto:auto};
 return RACE_SCORES;
}
function drawRace(){
 var cv5=document.getElementById('raceCv'),dpr=devicePixelRatio||1;
 var W=cv5.clientWidth,H=cv5.clientHeight;cv5.width=W*dpr;cv5.height=H*dpr;
 var g=cv5.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);
 var L=104,R=16,T=26,B=28,pw=W-L-R,ph=H-T-B;
 var X=function(t){return L+t/U200_REVEAL_MANUAL.duration*pw},Y=function(v){return T+(1-v/100)*ph};
 g.font='11px Montserrat, Arial, sans-serif';
 [0,25,50,75,100].forEach(function(v){
  g.strokeStyle=v===100?'#e00122':'#e2e2e2';g.setLineDash(v===100?[6,4]:[]);
  g.beginPath();g.moveTo(L,Y(v));g.lineTo(L+pw,Y(v));g.stroke();g.setLineDash([]);
  g.fillStyle=v===100?'#b8011c':'#4d4d4d';g.textAlign='right';
  g.fillText(v===100?'100 OVERFLOW':String(v),L-8,Y(v)+4);});
 g.textAlign='left';g.fillStyle='#4d4d4d';
 g.fillText('0 s',X(0),H-8);g.textAlign='right';g.fillText('45 s',X(45),H-8);g.textAlign='left';
 /* autotune PI */
 var heat={sp0:U200_REVEAL_MANUAL.h0,sp1:68,spStep:4,schedule:U200_REVEAL_MANUAL.steps,scoreFrom:U200_REVEAL_MANUAL.scoreFrom,endT:U200_REVEAL_MANUAL.duration,duration:U200_REVEAL_MANUAL.duration,aw:true};
 var auto=simulate(heat,AUTOTUNE.kc,AUTOTUNE.tauI).rows;
 /* manual human: adjusts valve every 2 s toward steady-state valve
    for SP plus proportional move, with reaction lag and imperfect
    steady-state estimate; deterministic wobble. */
 var man=[],h=U200_REVEAL_MANUAL.h0,u=19.53*Math.sqrt(U200_REVEAL_MANUAL.h0/100),dt=0.1,seed=7;
 var mv2=newValve(u);
 function rnd(){seed=(seed*1103515245+12345)%2147483648;return seed/2147483648;}
 for(var i2=0;i2<=450;i2++){
  var t=i2*dt, sp=t>=37?55:t>=28?75:t>=16?48:t>=4?68:40;
  if(i2%20===0){
   var target=19.53*Math.sqrt(sp/100)*0.97+0.55*(sp-h)+(rnd()-0.5)*1.5;
   u+=Math.max(-6,Math.min(6,target-u));
   u=Math.max(0,Math.min(100,u));}
  man.push({t:t,h:h});
  h=stepTank(h,stepValve(mv2,u,dt),1,dt);}
 function trace(rows,color,dash){
  g.beginPath();g.setLineDash(dash||[]);
  rows.forEach(function(r,i){var v=Math.min(100,r.h);
   i?g.lineTo(X(r.t),Y(v)):g.moveTo(X(r.t),Y(v));});
  g.strokeStyle=color;g.lineWidth=2.5;g.stroke();g.setLineDash([]);g.lineWidth=1;}
 g.beginPath();g.moveTo(X(0),Y(40));g.lineTo(X(4),Y(40));g.lineTo(X(4),Y(68));g.lineTo(X(16),Y(68));g.lineTo(X(16),Y(48));g.lineTo(X(28),Y(48));g.lineTo(X(28),Y(75));g.lineTo(X(37),Y(75));g.lineTo(X(37),Y(55));g.lineTo(X(45),Y(55));
 g.strokeStyle='#e00122';g.lineWidth=2.5;g.stroke();g.lineWidth=1;
 trace(auto,'#5b4a8a',[7,4]);trace(man,'#1a1a1a',null);
 var rs=raceScores();
 g.fillStyle='#111';g.fillText('Manual '+Math.round(rs.manual),X(20),Y(32));
 g.fillStyle='#5b4a8a';g.fillText('Autotune PI '+Math.round(rs.auto),X(20),Y(25));
 var rm=document.getElementById('raceManualScore'),ra=document.getElementById('raceAutoScore');
 if(rm)rm.textContent=Math.round(rs.manual);
 if(ra)ra.textContent=Math.round(rs.auto);
}
var EXP={test:1,best:null,trials:1,mode:'p',manualRun:false,imcUsed:false,kuRecord:null,touched:false};
/* Instructor-armed stage (room, locked) vs solo practice stage.
   Gate decision itself is the pure core u200StageGate; this is
   only the page-side application of it. */
var U200={stage:1,locked:false,topName:null};
window.__U200=U200;
var MATH_STAGE={
 1:'<h4>Stage 1 · P-Only, Two-Tank Plant</h4><p class="eq">OP = bias + K<sub>c</sub>·e,&nbsp; e = SP − PV</p><p>One knob, no memory: offset stays, and past K<sub>u</sub> the actuator lag sustains oscillation. Full 90 s horizon: one small step (SP 50% to 58% at 10 s), then a flat hold, with time to watch four to six ringing cycles settle or not.</p>',
 2:'<h4>Stage 2 · Visual PI Tuning</h4><p class="eq">OP = bias + K<sub>c</sub>·(e + (1/τ<sub>I</sub>)∫e dt)</p><p>Integral memory removes the P-only offset. Smaller τ<sub>I</sub> = stronger integral. Set-and-Run both tests; one tuning, combined score.</p>',
 3:'<h4>Stage 3 · IMC Starter + Fine-Tune</h4><p class="eq">K<sub>c</sub> = τ/(K<sub>p</sub>(λ+θ)),&nbsp; τ<sub>I</sub> = min(τ, 4(λ+θ))</p><p>Load the IMC starting values to see the numbers land on your sliders, then fine-tune.</p>',
 4:'<h4>Stage 4 · Comparison + MPC comparison MPC</h4><p class="eq">minimise Σ[max(0,|e|−2)+0.02|e|]Δt + rim + saturation-band + terminal + 0.01·|Δdemand|</p><p>Act 1: top student vs autotuned PI. Act 2 (instructor start): MPC joins  -  12 s plan, current SP only, drain estimated online, +0.03 hysteresis, soft rim h&gt;96, hard demand 0–100% / slew 10%/s / h≥100 scores zero.</p>'};
MATH_STAGE[3]='<h4>Stage 3 · Sequential Ghost-Trace Playback</h4><p>Playback order: Student PI, then Autotune PID, then MPC, all on the same test, valve and scoring. Then use the Interactive Setpoint Sandbox: demand a level and let the autotuned controller move the valve.</p>';
MATH_STAGE[4]=MATH_STAGE[3];
function updateMathStage(){
 var el=document.getElementById('mathStage');
 if(el)el.innerHTML=MATH_STAGE[U200.stage]||MATH_STAGE[1];}
function stageHorizon(){return U200_STAGES[U200.stage-1].simHorizonS;}
function applyU200Stage(stage,locked){
 U200.stage=stage;U200.locked=!!locked;
 EXP.mode=stage===1?'p':'pi';
 if(locked&&stage===3)EXP.manualRun=true; /* instructor armed IMC */
 var log=document.getElementById('expScaffoldLog');
 if(log)log.innerHTML={
  1:'Stage 1: P-only, two-tank plant. One knob (K<sub>c</sub>); τ<sub>I</sub> = ∞ (Infinity in the solver, integral off; the τ<sub>I</sub> slider is disabled and shows ∞). Single small step: SP 50% → 58% at 10 s, then a flat hold to 90 s, so four to six ringing cycles run unobstructed. Score hidden in Stage 1. Find K<sub>u</sub> and record it below. Not submittable.',
  2:'Stage 2: Visual PI tuning. Set K<sub>c</sub> and τ<sub>I</sub> by watching the trend on both tests; integral removes the offset P-only left behind. Score hidden in Stage 2.',
  3:'Stage 3: Sequential Ghost-Trace Playback (Student PI, then Autotune PID, then MPC) on the same test, valve and scoring, then the Interactive Setpoint Sandbox. IMC starting values remain available in Stage 2 as a model-based start.',
  4:'Stage 3: Sequential Ghost-Trace Playback (Student PI, then Autotune PID, then MPC), then the Interactive Setpoint Sandbox.'}[stage];
 if(stage===4){var _et=document.getElementById('expTitle');if(_et)_et.textContent='Stage 3 · Ghost-Trace Playback and Setpoint Sandbox';}
 var title=document.getElementById('expTitle');
 if(title&&locked)title.textContent='STAGE '+stage+' · '+
   (U200_STAGES[stage-1].label.replace(/^Stage \d+ · /,''))+'  -  instructor-armed';
 if(STATE.kind==='experiment'){
   STATE.duration=stageHorizon();STATE.endT=stageHorizon();}
 updateMathStage();expScaffoldUi();
 if(STATE.kind==='experiment')refresh();
 if(STATE.kind==='board')renderReveal();
}
window.__applyU200Stage=applyU200Stage;
function setFinalMpc(on){
 MPCADV.started=!!on;
 if(!on&&REPEAT_BENCH==='mpc')REPEAT_BENCH='pi';
 mpcGateUi();
 if(STATE.kind==='board')renderReveal();
 if(STATE.repeat){applyRepeatTestBenchmark();refresh();}
}
window.__setFinalMpc=setFinalMpc;
function expScores(){
 var Kc=Number(kcEl.value),Ti=tiFromSlider();
 var st1=testState(1),st2=testState(2);
 var t1=EXP.mode==='p'?simulateP(st1,Kc):simulate(st1,Kc,Ti);
 var t2=EXP.mode==='p'?simulateP(st2,Kc):simulate(st2,Kc,Ti);
 var s1=t1.ovf!==null?0:Math.max(0,1000-t1.iae);
 var s2=t2.ovf!==null?0:Math.max(0,1000-t2.iae);
 return {kc:Kc,ti:Ti,s1:s1,s2:s2,combined:s1+s2,
  iae1:t1.iae,iae2:t2.iae,ovf1:t1.ovf,ovf2:t2.ovf,
  peak1:t1.peak,peak2:t2.peak};
}
function stage1Active(){
 return STATE.kind==='experiment'&&U200.stage===1;}
function syncStageChrome(){
 window.__syncStageChrome=syncStageChrome;
 var s1=stage1Active();
 ['expSubmit','expScores','expBest'].forEach(function(id){
   var e=document.getElementById(id);if(e)e.style.display=s1?'none':'';});
 var kr=document.getElementById('kuRecord');if(kr)kr.hidden=!s1;
 var sb=document.querySelector('.score-box');
 if(sb)sb.style.display=s1?'none':'';
 var bc=document.getElementById('stageBreadcrumb');
 var nav=document.getElementById('phaseNav');
 var lockedExp=U200.locked&&STATE.kind==='experiment';
 if(bc){bc.hidden=!lockedExp;
   if(lockedExp)bc.textContent='Stage '+U200.stage+' · '+
     (U200_STAGES[U200.stage-1].label.replace(/^Stage \d+ · /,''))+
     ' · instructor-locked';}
 if(nav)nav.style.display=lockedExp?'none':'';
 var log=document.getElementById('expLog');
 if(log&&STATE.kind==='experiment'){
   if(s1)log.textContent='One knob, no score race: crank K_c until the ringing just sustains, then record your K_u. Actuator lag: stem starts slowly, gathers speed, eases in; valve strokes max 10%/s.';
   else if(!document.getElementById('expBench')){
     var ab=autotuneScores();
     log.innerHTML='One tuning, scored on both tests (Test 2 holds SP 60%). Autotune benchmark: <span id="expBench">'+
       Math.round(ab.s1)+' + '+Math.round(ab.s2)+' = '+Math.round(ab.combined)+
       '</span>  -  top it. Actuator lag: stem starts slowly, gathers speed, eases in; valve strokes max 10%/s.';}}
 var pill=document.getElementById('drainPill');
 if(pill&&!STATE.disturbance)
   pill.textContent=STATE.mpc?'LIC-101 · AUTO · MPC'
     :(s1||(STATE.kind==='experiment'&&EXP.mode==='p'))
       ?'LIC-101 · AUTO · P-ONLY':'LIC-101 · AUTO · PI';
 var tt=document.getElementById('tuneTitle');
 if(tt)tt.innerHTML=STATE.kind==='replay'
   ?'LIC-101 · LOCKED REPLAY  -  watching, not tuning'
   :STATE.kind==='sandbox'
     ?'LIC-101 · AUTO  -  you demand SP, controller tunes OP'
     :'LIC-101 Tuning  -  you set <span style="text-transform:none;">K<sub>c</sub> &amp; τ<sub>I</sub></span>, the controller sets OP';
 document.querySelectorAll('#phaseNav button').forEach(function(btn){
   var v=Number(btn.dataset.view);
   if((STATE.kind==='standby'||STATE.kind==='autotune')&&(v===0||v===5))
     btn.disabled=!!(window.__PI&&window.__PI.spectator);
   if(v===12&&!(window.__MPCADV&&window.__MPCADV.started))
     btn.disabled=true;
   if(btn.getAttribute('aria-disabled')==='true')btn.disabled=true;
   if(btn.getAttribute('aria-disabled')==='true')btn.disabled=true;
   btn.setAttribute('aria-disabled',String(!!btn.disabled));});
 var sn=document.getElementById('spectatorNotice');
 if(sn)sn.hidden=!(window.__PI&&window.__PI.spectator);
 var sn=document.getElementById('spectatorNotice');
 if(sn)sn.hidden=!(window.__PI&&window.__PI.spectator);
 var c2=document.getElementById('connStatus2');
 if(c2)c2.textContent=(window.__PI&&window.__PI.spectator)
   ?'Spectator tab  -  this tab is not reporting.'
   :STATE.repeat
     ?'Repeat test  -  retune locally against the competitor your instructor sent.'
     :'Reporting to the class board.';
}
function expScaffoldUi(){
 var p=EXP.mode==='p';
 var stage3=U200.stage===3&&STATE.kind==='experiment';
 [['expModeP',p&&!stage3],['expModePi',!p&&!stage3]].forEach(function(pair){
   var b=document.getElementById(pair[0]);
   b.style.background=pair[1]?'#b97d00':'';b.style.color=pair[1]?'#fff':'';
   b.setAttribute('aria-pressed',String(!!pair[1]));
   b.style.opacity=stage3?'0.65':'';});
 var imc=document.getElementById('expImc');
 imc.disabled=U200.locked?U200.stage!==3:!EXP.manualRun;
 imc.textContent=EXP.imcUsed?'IMC loaded ✓  -  fine-tune it'
   :(U200.locked&&U200.stage!==3)?'Load IMC starting values (Stage 3)'
   :EXP.manualRun?'Load IMC starting values':'Load IMC starting values (Manual PI first)';
 imc.setAttribute('aria-pressed',String(!!EXP.imcUsed));
 var imcGold=EXP.imcUsed||(U200.stage===3&&STATE.kind==='experiment'&&!imc.disabled);imc.style.background=imcGold?'#b97d00':'';imc.style.color=imcGold?'#fff':'';imc.style.borderRadius=imcGold?'999px':'';imc.style.fontWeight=imcGold?'900':'';
 /* Room lock: exactly the armed stage button is live; every
    other stage (ahead or behind) is disabled  -  no skipping. */
 [['expModeP',1],['expModePi',2],['expStage4',4]].forEach(function(pair){
   var b=document.getElementById(pair[0]);if(!b)return;
   b.disabled=U200.locked&&U200.stage!==pair[1];});
 var sub=document.getElementById('expSubmit');
 if(sub)sub.disabled=!!(window.__PI&&window.__PI.spectator)||!EXP.best||
   (U200.locked&&(U200.stage===1||U200.stage===4));
 [tiEl,document.getElementById('tiMinus'),document.getElementById('tiPlus')]
   .forEach(function(el){el.disabled=(p&&STATE.kind==='experiment')||!!STATE.locked||!!(window.__PI&&window.__PI.spectator);});
 syncStageChrome();
}
function expUpdate(){
 var r=expScores();
 document.getElementById('expScores').textContent='Score hidden in Stages 1 and 2; scores are revealed in Stage 3. This tuning is recorded, not shown.';
 /* MT-003 why+what (U200 run-end): one computed line for the
    current tuning, same shape as U100/U110 end feedback. */
 var whyEl=document.getElementById('expWhy');
 if(whyEl){
  var ovfTest=r.ovf1!==null?1:(r.ovf2!==null?2:0);
  var lossTest=r.s1<=r.s2?1:2;
  var loss=Math.round(1000-(lossTest===1?r.s1:r.s2));
  var peak=lossTest===1?r.peak1:r.peak2;
  var aggressive=peak>(lossTest===1?75:63);
  whyEl.textContent=ovfTest
   ? 'Why: Test '+ovfTest+' overflowed, so it scores 0. Next: lower K_c'+
     (EXP.mode==='p'?' until the ringing just sustains, then record K_u.'
      :' or raise τ_I, then re-run both tests.')
   : 'Why: biggest loss is Test '+lossTest+' error area (~'+loss+
     ' pts, peak '+peak.toFixed(1)+'%). Next: '+
     (EXP.mode==='p'
      ? 'raise K_c to shrink the offset until ringing sustains; that K_c is K_u.'
      : aggressive
       ? 'ease off  -  lower K_c or raise τ_I a little, then re-run.'
       : 'push a little  -  raise K_c or lower τ_I, watch for ringing.');
 }
 /* Only Manual PI tunings can become the submitted best, and
    only after the student actually moves a slider/stepper (or
    deliberately loads IMC): the untouched default tuning must
    never be recorded as their best (MT-002). */
 if(EXP.mode!=='p'&&EXP.touched&&(!EXP.best||r.combined>EXP.best.combined))EXP.best=r;
 if(!EXP.best){document.getElementById('expBest').textContent='Move a slider to set your first tuning';}
 expScaffoldUi();
 if(EXP.best)document.getElementById('expBest').textContent='Best tuning recorded (score hidden in Stages 1 and 2). Tuning:'+' (K<sub>c</sub> '+EXP.best.kc.toFixed(2)+
  ', τ<sub>I</sub> '+EXP.best.ti+' s)'+
  (EXP.best.ti<3?'  -  τ<sub>I</sub> below the 3 s submittable floor: explorable in practice, not submittable. Tune τ<sub>I</sub> ≥ 3 s to submit.':'');
 document.getElementById('expTest1').style.background=EXP.test===1?'#b97d00':'';
 document.getElementById('expTest1').style.color=EXP.test===1?'#fff':'';
 document.getElementById('expTest2').style.background=EXP.test===2?'#b97d00':'';
 document.getElementById('expTest2').style.color=EXP.test===2?'#fff':'';
 document.getElementById('expTest1').setAttribute('aria-pressed',String(EXP.test===1));
 document.getElementById('expTest2').setAttribute('aria-pressed',String(EXP.test===2));
}
function expShow(test){
 EXP.test=test;EXP.trials++;
 if(test===1){if(EXP.mode==='p'){STATE.sp0=50;STATE.sp1=58;STATE.spStep=10;STATE.schedule=[[0,50],[10,58]];STATE.scoreFrom=10;STATE.distT=null;STATE.distSchedule=null;STATE.duration=90;STATE.endT=90;}else{STATE.sp0=50;STATE.sp1=72;STATE.spStep=10;STATE.schedule=[[0,50],[10,72],[52,60]];STATE.scoreFrom=10;STATE.distT=null;STATE.distSchedule=null;}}
 else{STATE.sp0=60;STATE.sp1=60;STATE.spStep=null;STATE.schedule=null;STATE.scoreFrom=14;STATE.distT=14;STATE.dist=0.62;STATE.distSchedule=[[0,1],[14,0.62],[48,1],[68,1.25]];}
 STATE.duration=stageHorizon();STATE.endT=stageHorizon();refresh();expUpdate();
}
document.getElementById('expTest1').addEventListener('click',function(){expShow(1);});
document.getElementById('expTest2').addEventListener('click',function(){expShow(2);});
document.getElementById('expSubmit').addEventListener('click',function(){
 var b=EXP.best;
 var ph=(window.__PI&&window.__PI.phase)||'locked';
 var live=['experiment','submit','reveal','repeat'].includes(ph);
 if(!live){document.getElementById('expLog').innerHTML=
   'Not submitted  -  no live Unit 200 round is armed (phase: '+ph+'). This is practice only.';
   return;}
 if(!b){document.getElementById('expLog').innerHTML=
   'Nothing to submit yet  -  move a slider to set your first tuning (P-only is exploration; switch to Manual PI, Stage 2).';
   return;}
 if(b.ti<3){document.getElementById('expLog').innerHTML=
   'Not submitted  -  your best has τ<sub>I</sub> '+b.ti+' s, below the 3 s submittable floor. It will not be silently re-simulated at 3 s. Tune with τ<sub>I</sub> ≥ 3 s and submit that best.';
   return;}
 if(window.__PI)window.__PI.ackState='reporting';
 document.getElementById('expLog').innerHTML=
  'Reporting best tuning K<sub>c</sub> '+b.kc.toFixed(2)+', τ<sub>I</sub> '+b.ti+' s (combined '+Math.round(b.combined)+') to the class board…';
});
document.getElementById('expModeP').addEventListener('click',function(){
 if(U200.locked&&U200.stage!==1)return;
 if(!U200.locked){applyU200Stage(1,false);return;}
 EXP.mode='p';
 document.getElementById('expScaffoldLog').innerHTML=
  'Stage 1: P-only  -  one knob, τ<sub>I</sub> = ∞. Crank K<sub>c</sub> up: offset shrinks, then the actuator lag makes it ring. Find K<sub>u</sub>, where the ringing never settles. P-only scores are exploration, not submittable.';
 refresh();});
document.getElementById('expModePi').addEventListener('click',function(){
 if(U200.locked&&U200.stage!==2)return;
 if(!U200.locked){applyU200Stage(2,false);return;}
 EXP.mode='pi';
 document.getElementById('expScaffoldLog').innerHTML=
  'Stage 2: Manual PI  -  now two knobs. Integral removes the offset P-only left behind, but K<sub>c</sub> and τ<sub>I</sub> fight each other. Tune by hand first; that unlocks Stage 3.';
 refresh();});
document.getElementById('expStage4').addEventListener('click',function(){
 if(U200.locked)return; /* room: instructor arms Stage 4 */
 applyU200Stage(4,false);setHeat(6);});

var GHOST_TIMER=null;
function ghostStatusSet(t){var el=document.getElementById('ghostStatus');if(el)el.textContent=t;}
function playGhostTraces(){
 if(GHOST_TIMER){clearTimeout(GHOST_TIMER);GHOST_TIMER=null;}
 var st=testState(1);
 STATE.competitorRows=null;STATE.competitorLabel='';refresh();
 ghostStatusSet('Ghost trace 1 of 3: Student PI (your current tuning, solid trace).');
 GHOST_TIMER=setTimeout(function(){
   var a=simulate(st,AUTOTUNE.kc,AUTOTUNE.tauI);
   STATE.competitorRows=a.rows;STATE.competitorLabel='Autotune PID';refresh();
   ghostStatusSet('Ghost trace 2 of 3: Autotune PID (dashed trace, core search tuning).');
   GHOST_TIMER=setTimeout(function(){
     var m=simulateMpc(st);
     STATE.competitorRows=m.rows;STATE.competitorLabel='MPC';refresh();
     ghostStatusSet('Ghost trace 3 of 3: MPC (dashed trace, predictive, same valve and scoring). Playback complete.');
     GHOST_TIMER=null;
   },4500);
 },4500);
}
var _gp=document.getElementById('ghostPlay');if(_gp)_gp.addEventListener('click',playGhostTraces);
var _gs=document.getElementById('ghostSandbox');if(_gs)_gs.addEventListener('click',function(){setHeat(9);ghostStatusSet('Interactive Setpoint Sandbox: demand any level from 20% to 92%; the autotuned controller moves the valve.');});
document.getElementById('atBackStandby').addEventListener('click',function(){setHeat(0);});
document.getElementById('kuCheck').addEventListener('click',function(){
 var v=Number(document.getElementById('kuInput').value);
 var fb=document.getElementById('kuFeedback');
 if(!isFinite(v)||v<=0){fb.textContent='Enter the K_c where ringing just sustains.';return;}
 EXP.kuRecord=v;
 fb.textContent=Math.abs(v-6.5)<=1
   ?'Close  -  that is where the ringing sustains. Keep that number for Stage 2.'
   :v<6.5?'A bit low  -  crank K_c higher until each swing stops shrinking.'
   :'A bit high  -  back K_c off until the swings just sustain.';
});
document.getElementById('expImc').addEventListener('click',function(){
 if(U200.locked&&U200.stage!==3)return;
 if(!EXP.manualRun)return;
 if(!U200.locked)applyU200Stage(3,false);
 var imc=imcInitialTuning(5);EXP.imcUsed=true;EXP.touched=true; /* deliberate click arms best/submit */EXP.imcPreset={kc:imc.kc,tauI:imc.tauI};
 kcEl.value=imc.kc.toFixed(2);tiEl.value=tiToSlider(imc.tauI);var _in=document.getElementById('imcNumeric');if(_in)_in.hidden=false;var _ih=document.getElementById('imcNumericHint');if(_ih)_ih.hidden=true;updateMathStage();expScaffoldUi();
 document.getElementById('expScaffoldLog').innerHTML=
  'Stage 3: IMC starting values from the step-test model (K<sub>p</sub> '+imc.kp+' %/%, τ '+imc.tau+' s, θ '+imc.theta+' s, λ '+imc.lambda+' s): K<sub>c</sub> = τ/(K<sub>p</sub>(λ+θ)) ≈ '+imc.kc.toFixed(2)+', τ<sub>I</sub> = min(τ, 4(λ+θ)) ≈ '+imc.tauI.toFixed(1)+' s. λ=5 s is deliberately conservative (gentler than the autotune search)  -  a safe starter, now fine-tune it and top it.';
 refresh();});
[kcEl,tiEl].forEach(function(el){el.addEventListener('input',function(){
 if(STATE.kind==='experiment'){
   if(EXP.mode!=='p')EXP.touched=true;
   if(EXP.mode==='pi'&&!EXP.manualRun&&EXP.trials>=2&&!U200.locked){EXP.manualRun=true;
     document.getElementById('expScaffoldLog').innerHTML=
      'Manual PI run recorded  -  Stage 3 unlocked: IMC starting values are available when you want a model-based start.';}
   if(EXP.mode==='p'){
     /* Coaching keys on OBSERVED chart behaviour, never knob
        position alone: sustained ringing = >=2 full SP-crossing
        cycles with >=2% tail amplitude still present. */
     var osc=oscillationStats(SIM.rows,STATE.spStep||10);
     var kcNow=Number(kcEl.value);
     if(kcNow>=8)
       document.getElementById('expScaffoldLog').innerHTML=
        'Past K<sub>u</sub> the swings grow until the tank hits 100% OVERFLOW (or empties)  -  that is genuine divergence from the actuator lag, and overflow scores zero. Back K<sub>c</sub> down toward where the tail just sustains.';
     else if(osc.cycles>=2&&osc.tailAmp>=2&&kcNow>=6)
       document.getElementById('expScaffoldLog').innerHTML=
        'That ringing is not settling ('+osc.cycles+' full cycles, still ±'+(osc.tailAmp/2).toFixed(1)+'% at the end)  -  you are at/past K<sub>u</sub>. The lag, not the tank, sets that limit. Note the offset that remains even before it rings: integral action (Stage 2) is what removes it.';
     else if(kcNow>=4)
       document.getElementById('expScaffoldLog').innerHTML=
        'Strong ringing at K<sub>c</sub> '+kcNow.toFixed(1)+'  -  not yet proof of K<sub>u</sub>. Watch the tail after the final step: if each swing keeps shrinking it is settling; K<sub>u</sub> is where the tail oscillation sustains.';
   }
   expUpdate();}});});
window.__setHeat=setHeat;window.__EXP=EXP;window.__tiFromSlider=tiFromSlider;
setHeat(0);
})();
