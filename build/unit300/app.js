
(function(){
"use strict";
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
function matrixError(m){ /* relative Frobenius vs true (Closest Matrix) */
  var num=0,den=0;
  for(var i=0;i<2;i++)for(var j=0;j<2;j++){
    num+=(m[i][j]-K[i][j])*(m[i][j]-K[i][j]);den+=K[i][j]*K[i][j];
  }
  return Math.sqrt(num/den);
}
/*CORE-END*/

/* ---- UI ---- */
function $(id){return document.getElementById(id);}
function fmt(v,d){return v.toFixed(d===undefined?1:d);}
function signed(v,d){d=d===undefined?1:d;if(Math.abs(v)<Math.pow(10,-d)/2)v=0;
  return(v>=0?"+":"−")+Math.abs(v).toFixed(d);}
function esc(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;");}
var stage=1; /* 1,2,"step",3 */
var phase="locked"; /* locked|standby|countdown|running|finished|tripped|ended;
   step-test substates live in stepState.phase (ready|running|entry|complete) */
var game=null, series=[], lastSample=0, lastReportSample=0, raf=null,
    stepStamp=0, liveMsgAt=0, saveTimer=0;
var matrixState=null; /* {entered,used,source,error,clamped,intervened} */
var stepState=null; /* {test:0|1, st, phase, columns:[null,null], retests:[0,0]} */
var advanceToken=0;
/* Classroom wiring state (Unit 210 pattern). */
var params=new URLSearchParams(location.search);
var TEST=params.get("test")==="1";
var config={}, roundKey=null, enteredRound=null;
var reporter=null, reporterOk=null, reporterReady=false, spectator=false, uid=null;
var serverOffset=null, offsetWarned=false;
var tabId=Math.random().toString(36).slice(2)+Date.now().toString(36);
function serverNow(){return Date.now()+(serverOffset||0);}
function elapsedNow(){return isFinite(+config.startAt)?
  (serverNow()-+config.startAt)/1000:-Infinity;} /* WALL seconds */
/* MT-003: plant clock runs TIME_SCALE x wall. Countdown and the
   step-test activity timeout use wall; advancing/charging the game
   and the step-test plant use plant seconds. */
function simElapsedNow(){return elapsedNow()*TIME_SCALE;}
function controlsLive(){return phase==="running"&&!spectator&&
  (stage==="step"||(game&&!game.done));}
function stepDuration(){var d=+config.duration;
  return isFinite(d)&&d>=60?d:360;} /* spec S3: 6-minute activity timeout */
var TRIP_NAMES={TOP_HIGH:"Top temperature trip — heavy breakthrough above 82 °C",
  BOTTOM_LOW:"Bottom temperature trip — lights lost to bottoms below 98 °C",
  BOTTOM_HIGH:"Bottom temperature trip — degradation above 112 °C",
  FLOODING:"Flooding trip — column load above 100% for 5 plant-seconds",
  WEEPING:"Weeping trip — column load below 30% for 5 plant-seconds"};
var STANDBY={
 1:{title:"Round 1 · Manual — you are both controllers",
   text:"Top <b>76 → 74 → 76 → 75 °C</b>, bottom <b>104 → 106 → 104 → 105 °C</b> (steps near 10, 68 and 98 plant-seconds, ±4). <b>Valves are locked at 35/38% until the first step</b> — hold steady, doing nothing is correct until then. Every valve moves <b>both</b> temperatures. Brake early: actuator lag means the stem starts slowly, gathers speed, eases in (max 10% per plant-second).",
   details:"<b>~43 real seconds</b> (plant clock 3×, 130 plant-seconds) · score top /500 + bottom /500, soft IAE outside ±0.5 °C<br><b>Trips:</b> top &gt;82 · bottom &lt;98 / &gt;112 °C · load outside 30–100% for 5 plant-seconds<br>Finishers rank above trips (trips by survival); entering late charges the missed error area, over 10 plant-seconds (~3 real seconds) late loses awards. No pausing.<br><b>Awards</b> Winner · Both Ends · Smoothest Valves · Fastest Settle · Best Recovery<br><b>Keys</b> Q/A reflux · P/L steam · Shift = coarse"},
 2:{title:"Round 2 · Independent PI: two loops, tuned as if alone",
   text:"TIC-301 (reflux → top, <b>reverse-acting</b>: top too hot → more reflux) and TIC-302 (steam → bottom) start at single-loop tuning. Watch them <b>fight</b>: each correction disturbs the other end. Tune K<sub>c</sub>/τ<sub>I</sub> live — changes are bumpless, OP = bias + P + I, anti-windup freezes the integral under saturation. Same targets as Round 1.",
   details:"<b>~43 real seconds</b> (130 plant-seconds at 3×) · identical targets, steps near 10 / 68 / 98 plant-seconds (±4)<br><b>Trips:</b> top &gt;82 · bottom &lt;98 / &gt;112 °C · load outside 30–100% for 5 plant-seconds<br>Finishers rank above trips; late entry charges missed error area, over 10 plant-seconds (~3 real seconds) late loses awards. No pausing.<br><b>Awards</b> Winner · Both Ends · Fastest Settle · Best Recovery<br>τ<sub>I</sub> = reset time, plant-seconds per repeat (glossary)"},
 3:{title:"Round 3 · Auto decoupled — structure outscores fighting",
   text:"Two virtual-demand PI loops ask for temperature corrections v<sub>top</sub>/v<sub>bot</sub>; the decoupler allocates both valves at once from the <b>fixed decoupler matrix</b> (supplied by the system; there is no step test and nothing to measure). Same targets again. If a valve clamps at 0/100%, decoupling is broken until demand returns in range — the screen says so.",
   details:"<b>~43 real seconds</b> (130 plant-seconds at 3×) · identical targets, steps near 10 / 68 / 98 plant-seconds (±4, re-drawn)<br><b>Trips:</b> top &gt;82 · bottom &lt;98 / &gt;112 °C · load outside 30–100% for 5 plant-seconds<br>Finishers rank above trips; late entry charges missed error area, over 10 plant-seconds (~3 real seconds) late loses awards. No pausing.<br><b>Awards</b> Winner · Both Ends · Fastest Settle · Best Recovery · Best Decoupler (measured matrix only)<br>K<sub>c</sub> here is °C demand per °C error (0–1.5)"}
};
function stageLabel(){return stage==="step"?"STEP TEST" :"ROUND "+stage;}
function showBanner(title,text,details,trip){
  var b=$("banner");b.hidden=false;b.className="banner"+(trip?" trip":"");
  $("bannerTitle").innerHTML=title;$("bannerText").innerHTML=text;
  $("bannerDetails").innerHTML=details||"";
}
function hideBanner(){$("banner").hidden=true;}
function announce(msg){$("liveRegion").textContent=msg;}
/* Valve slider: shared component (valve-slider.css/js). */
function stemWrap(cls,inputHtml,style){
  return "<span class='valve-wrap "+cls+"'"+(style?" style='"+style+"'":"")+">"+
   "<span class='stem-track'><span class='stem-fill'></span>"+
   "<span class='stem-gap'></span></span>"+
   "<span class='stem-edge'></span>"+inputHtml+"</span>";
}
function setShade(el,cmd,stem){
  if(!el)return;var w=el.closest(".valve-wrap");if(!w)return;
  cmd=clamp(cmd,0,100);stem=clamp(stem,0,100);
  MtValve.set(w,cmd,stem);
  el.setAttribute("aria-valuetext","demand "+Math.round(cmd)+
   " percent, stem "+Math.round(stem)+" percent");
}
function sliderBlock(o){
  return "<div class='ctl-block'><div class='ctl-head'><span class='name "+o.cls+"'>"+
   o.name+" <span class='unit'>"+o.unit+"</span></span>"+
   "<span class='cval "+o.cls+"' id='"+o.id+"Val'>"+o.val+"</span></div>"+
   "<div class='ctl-row'><button class='step-btn' data-step='"+o.id+":-1' aria-label='Decrease "+o.aria+"'>−</button>"+
   stemWrap(o.cls,"<input type='range' class='"+o.cls+" valve' id='"+o.id+"' min='0' max='100' step='1' value='"+o.value+"' aria-label='"+o.aria+"'>",
     "--cmd:"+o.value+";--stem:"+o.value)+
   "<button class='step-btn' data-step='"+o.id+":1' aria-label='Increase "+o.aria+"'>+</button></div>"+
   "<div class='ctl-scale'><span>0% shut</span><span>thumb demand · solid stem · hatched gap</span><span>100% open</span></div></div>";
}
function tuneBlock(o){
  return "<div class='ctl-block "+o.cls+"'><div class='ctl-head'><span class='name "+o.cls+"'>"+o.name+"</span>"+
   "<span class='cval "+o.cls+"' id='"+o.id+"Out'>"+o.out+"</span></div>"+
   "<div class='ctl-row tune-row'><span style='font-weight:900;font-size:.85rem;width:52px;flex:0 0 auto'>K<sub>c</sub></span>"+
   "<input type='range' class='"+o.cls+"' id='"+o.id+"Kc' min='0' max='"+o.kcMax+"' step='"+o.kcStep+"' value='"+o.kc+"' aria-label='"+o.aria+" controller gain K c'>"+
   "<b id='"+o.id+"KcVal' style='width:52px;text-align:right'>"+o.kcTxt+"</b></div>"+
   "<div class='ctl-row tune-row'><span style='font-weight:900;font-size:.85rem;width:52px;flex:0 0 auto'>τ<sub>I</sub></span>"+
   "<input type='range' class='"+o.cls+"' id='"+o.id+"Ti' min='0' max='1000' step='1' value='"+o.tiPos+"' aria-label='"+o.aria+" tau I, seconds per repeat, log scale 3 to 60'>"+
   "<b id='"+o.id+"TiVal' style='width:52px;text-align:right'>"+o.ti+" s</b></div>"+
   "<div class='pi-wrap'><div class='pi-line'><span class='eq' id='"+o.id+"PiEq'>OP = bias + P + I</span>"+
   "<span class='sat' id='"+o.id+"Sat'>Saturated · integral frozen</span>"+
   "<span class='pi-legend'>grey bias (fixed) · bright P · dark I · hatched = negative</span></div>"+
   "<div class='mt-bar' aria-hidden='true'><div class='mt-seg pi-bias' id='"+o.id+"SegBias'></div>"+
   "<div class='mt-seg pi-p' id='"+o.id+"SegP'></div><div class='mt-seg pi-i' id='"+o.id+"SegI'></div></div></div></div>";
}
function tiToPos(ti){return Math.round(1000*Math.log(ti/3)/Math.log(60/3));}
function posToTi(pos){return 3*Math.pow(60/3,pos/1000);}
function valveBarsNote(alloc){
  /* AUTO: driven (disabled) valve sliders — shading shows stem vs demand. */
  return "<span class='eq'>Valves — thumb demand · solid stem · hatched gap</span>"+
   "<span class='valve-pair'><span class='valve-lbl cold' id='refluxBarLbl'>REFLUX OP 35%</span>"+
   stemWrap("cold mini","<input type='range' class='cold valve' id='refluxBar' min='0' max='100' step='0.1' value='35' disabled aria-label='Reflux valve demand (automatic)'>","--cmd:35;--stem:35")+"</span>"+
   "<span class='valve-pair'><span class='valve-lbl hot' id='steamBarLbl'>STEAM OP 38%</span>"+
   stemWrap("hot mini","<input type='range' class='hot valve' id='steamBar' min='0' max='100' step='0.1' value='38' disabled aria-label='Steam valve demand (automatic)'>","--cmd:38;--stem:38")+"</span>"+
   (alloc?"<span id='allocSat'></span>":"<span>OP number lives at the valve in the schematic.</span>");
}
function matrixTable(m,title,cls){
  function c(v){return (v>=0?"+":"−")+Math.abs(v).toFixed(2);}
  return "<div><span class='m-title'>"+title+"</span><table class='ws'>"+
   "<tr><th></th><th>Reflux</th><th>Steam</th></tr>"+
   "<tr><th>Top</th><td>"+c(m[0][0])+"</td><td>"+c(m[0][1])+"</td></tr>"+
   "<tr><th>Bottom</th><td>"+c(m[1][0])+"</td><td>"+c(m[1][1])+"</td></tr></table></div>";
}
function matrixPairTable(ms){
  function c(v){return (v>=0?"+":"\u2212")+Math.abs(v).toFixed(2);}
  function cell(i,j){var e=ms.entered[i][j],u=ms.used[i][j];
    var mark=ms.clamped&&ms.clamped[i][j]?" (clamped)":"";
    return (Math.abs(e-u)<0.0005?c(e):c(e)+" \u2192 "+c(u))+mark;}
  return "<div><span class='m-title'>Decoupler matrix (fixed, supplied)"+(ms.intervened?
    " entered \u2192 used (guardrails)":" (entered = used)")+"</span><table>"+
   "<tr><th></th><th>Reflux</th><th>Steam</th></tr>"+
   "<tr><th>Top</th><td>"+cell(0,0)+"</td><td>"+cell(0,1)+"</td></tr>"+
   "<tr><th>Bottom</th><td>"+cell(1,0)+"</td><td>"+cell(1,1)+"</td></tr></table></div>";
}
function buildControls(){
  var grid=$("ctlGrid"),note=$("ctlNote");
  note.className="ctl-note";
  if(stage===1){
    $("ctlTitle").textContent="Reflux and steam valves — you move both";
    $("ctlMode").textContent="MANUAL · EVERY VALVE MOVES BOTH TEMPERATURES";
    grid.innerHTML=
     sliderBlock({id:"refluxValve",cls:"cold",name:"Reflux FV-301",unit:"keys Q/A",aria:"Reflux valve demand percent",value:35,val:"OP 35%"})+
     sliderBlock({id:"steamValve",cls:"hot",name:"Steam FV-302",unit:"keys P/L",aria:"Steam valve demand percent",value:38,val:"OP 38%"});
    note.innerHTML="<span class='eq'>Demand vs stem:</span><span>Thumb is demand; solid shading and the OP number are the actual stem, hatched gap is travel still to come. Actuator lag + 10%/s slew — brake early, especially before the reverse step.</span>";
    bindManual();
  }else if(stage===2){
    $("ctlTitle").textContent="Paired PI loops — tune them live";
    $("ctlMode").textContent="AUTO PAIRED · TIC-301 REVERSE-ACTING · LOOPS INTERACT";
    grid.innerHTML=
     tuneBlock({id:"tic301",cls:"cold",name:"TIC-301 · Top → reflux (reverse-acting)",out:"OP 35%",kcMax:15,kcStep:0.1,kc:5,kcTxt:"5.0",ti:18,tiPos:tiToPos(18),aria:"TIC 301"})+
     tuneBlock({id:"tic302",cls:"hot",name:"TIC-302 · Bottom → steam",out:"OP 38%",kcMax:15,kcStep:0.1,kc:5.3,kcTxt:"5.3",ti:22,tiPos:tiToPos(22),aria:"TIC 302"});
    note.innerHTML=valveBarsNote(false);
    bindTuning();
  }else if(stage===3){
    var ms=fallbackMatrixState(); /* MT-007 Option A: fixed matrix readout */
    $("ctlTitle").textContent="Decoupled PI — virtual demands, allocated valves";
    $("ctlMode").textContent="AUTO DECOUPLED · "+ms.source+" MATRIX";
    grid.innerHTML=
     tuneBlock({id:"tic301",cls:"cold",name:"TIC-301 · Top → v<sub>top</sub> (°C demand)",out:"v +0.0 °C",kcMax:1.5,kcStep:0.01,kc:0.8,kcTxt:"0.80",ti:20,tiPos:tiToPos(20),aria:"TIC 301 virtual"})+
     tuneBlock({id:"tic302",cls:"hot",name:"TIC-302 · Bottom → v<sub>bot</sub> (°C demand)",out:"v +0.0 °C",kcMax:1.5,kcStep:0.01,kc:0.8,kcTxt:"0.80",ti:20,tiPos:tiToPos(20),aria:"TIC 302 virtual"});
    var inv=kinv(ms.used).inv;
    note.className="ctl-note matrix";
    note.innerHTML=matrixPairTable(ms)+
     "<div class='alloc'><span class='dec-eq'>ΔReflux = "+signed(inv[0][0])+"·v<sub>top</sub> "+signed(inv[0][1])+"·v<sub>bot</sub> &nbsp; ΔSteam = "+signed(inv[1][0])+"·v<sub>top</sub> "+signed(inv[1][1])+"·v<sub>bot</sub></span>"+
     valveBarsNote(true)+"</div>";
    bindTuning();
  }else{
    buildStepControls();
  }
}
function fallbackMatrixState(){
  var gr=guardrail(K);
  return{entered:[[K[0][0],K[0][1]],[K[1][0],K[1][1]]],used:gr.matrix,
    source:"FIXED",intervened:gr.intervened,clamped:gr.clamped,
    error:null};
}
function setControlsEnabled(on){
  document.querySelectorAll("#ctlGrid input,#ctlGrid button").forEach(function(el){
    el.disabled=!on;});
  /* AUTO valve bars are driven displays, never inputs. */
  ["refluxBar","steamBar"].forEach(function(id){if($(id))$(id).disabled=true;});
  /* Round 1 pre-step lock overrides a blanket enable. */
  applyManualLock();
}
function applyManualLock(){
  /* MT-002: Round 1 valves used to look live before the first setpoint
     step, then snap back. Disable sliders + steppers until stepT with
     a locked label (step-test lock pattern); renderAll re-applies this
     every frame, so crossing stepT re-enables them. AUTO rounds and
     the step test have no manual sliders and are unaffected. */
  if(stage!==1||!game)return;
  var locked=game.t<game.stepT;
  var live=phase==="running"&&!spectator&&!game.done;
  [["refluxValve","Reflux valve demand percent"],
   ["steamValve","Steam valve demand percent"]].forEach(function(pair){
    var id=pair[0],base=pair[1];
    var els=[{el:$(id),label:base}];
    document.querySelectorAll("[data-step^='"+id+":']").forEach(function(btn){
      els.push({el:btn,label:(btn.dataset.step.split(":")[1]==="-1"?
        "Decrease ":"Increase ")+base});
    });
    els.forEach(function(item){
      var el=item.el;if(!el)return;
      el.disabled=locked||!live;
      var label=item.label+(locked?" (locked until first step)":"");
      if(el.getAttribute("aria-label")!==label)
        el.setAttribute("aria-label",label);
      var title=locked?"Locked until first step":"";
      if(el.title!==title)el.title=title;
    });
  });
}
function syncTuningControls(){
  if(!game||!game.loops)return;
  ["tic301","tic302"].forEach(function(id,idx){
    if(!$(id+"Kc"))return;
    var loop=game.loops[idx];
    $(id+"Kc").value=loop.Kc;$(id+"Ti").value=tiToPos(loop.tauI);
    $(id+"KcVal").textContent=stage===3?loop.Kc.toFixed(2):loop.Kc.toFixed(1);
    $(id+"TiVal").textContent=fmt(loop.tauI,loop.tauI<10?1:0)+" s";
  });
}
function bindManual(){
  [["refluxValve",0],["steamValve",1]].forEach(function(pair){
    var el=$(pair[0]);if(!el)return;
    el.addEventListener("input",function(){
      if(!game||!controlsLive())return;
      if(game.t<game.stepT){el.value=[R0,S0][pair[1]];return;}
      game.manDem[pair[1]]=+el.value;renderAll();
    });
  });
  bindStepButtons();
}
function bindStepButtons(){
  document.querySelectorAll("[data-step]").forEach(function(btn){
    var parts=btn.dataset.step.split(":"),id=parts[0],dir=+parts[1];
    var timer=null;
    function once(ev){
      var el=$(id);if(!el||el.disabled||!controlsLive())return;
      var coarse=ev&&ev.shiftKey?5:1;
      el.value=clamp(+el.value+dir*coarse,0,100);
      el.dispatchEvent(new Event("input",{bubbles:true}));
    }
    btn.addEventListener("click",once);
    btn.addEventListener("pointerdown",function(ev){
      if(btn.disabled)return;
      /* Repeat interval scaled by TIME_SCALE: same % per plant-second
         as before compression. */
      timer=setTimeout(function(){timer=setInterval(function(){once(ev);},90/TIME_SCALE);},420);
    });
    ["pointerup","pointerleave","pointercancel"].forEach(function(t){
      btn.addEventListener(t,function(){if(timer){clearTimeout(timer);clearInterval(timer);timer=null;}});
    });
  });
}
function bindTuning(){
  [["tic301",0],["tic302",1]].forEach(function(pair){
    var id=pair[0],idx=pair[1];
    function apply(){
      if(!game||!game.loops||!controlsLive())return;
      var kc=+$(""+id+"Kc").value, ti=posToTi(+$(id+"Ti").value);
      game.loops[idx].setTuning(kc,ti);
      $(id+"KcVal").textContent=stage===3?kc.toFixed(2):kc.toFixed(1);
      $(id+"TiVal").textContent=fmt(ti,ti<10?1:0)+" s";
      saveLocal();renderAll();
    }
    $(id+"Kc").addEventListener("input",apply);
    $(id+"Ti").addEventListener("input",apply);
  });
}

/* ---- Classroom lifecycle (Unit 210 pattern) ----
   Activity "distillation", unit 300. Heats: 1 MANUAL, 2 AUTO PAIRED,
   2.5 step-test stage (unscored, 360 s), 3 AUTO DECOUPLED; scored
   heats 130 plant-s = ~43 wall-s at TIME_SCALE 3 (MT-003); step
   test gates 75/90 plant-s = 25/30 wall-s. Teacher arms/starts via room config; synchronized
   countdown from server startAt; practice re-run is config.practiceRun
   (default re-run), scored re-run supersedes console-side under a new
   roundId — this page simply enters the new round fresh. */
function stageOfConfig(cfg){
  var h=cfg.heat;
  if(h===2.5||h==="2.5"||h==="step"||h==="steptest"||cfg.stage==="step"||
     cfg.heatId==="steptest")return 3; /* MT-007 Option A: no step-test stage; the former step slot is Round 3 */
  h=+h;return [1,2,3].indexOf(h)>=0?h:1;
}
function validJitter300(raw){
  var list=null;
  if(Array.isArray(raw))list=raw;
  else if(raw&&typeof raw==="object")
    list=[0,1,2].map(function(i){return raw["j"+i];});
  if(!list||list.length!==3)return [0,0,0];
  return list.map(function(v){return clamp(isFinite(+v)?+v:0,-4,4);});
}
function configJitter(){
  return validJitter300(config.jitter300||config.jitter);
}
/* Retroactive late-entry charge (spec S4): soft/raw IAE as if PVs had
   stayed at start values under the (jittered) schedule to join time. */
function lateEntryCharge(jitter,entry){
  var end=clamp(isFinite(entry)?entry:0,0,DUR);
  var stepT=STEP_T+jitter[0],revT=REV_T+jitter[1],extraT=EXTRA_T+jitter[2];
  var soft=[0,0],raw=[0,0];
  for(var t=0;t<end-1e-9;t+=DT){
    var dt=Math.min(DT,end-t),sp=spsAt(t+dt/2,stepT,revT,extraT);
    soft[0]+=Math.max(0,Math.abs(TT0-sp[0])-BAND)*dt;
    soft[1]+=Math.max(0,Math.abs(TB0-sp[1])-BAND)*dt;
    raw[0]+=Math.abs(TT0-sp[0])*dt;
    raw[1]+=Math.abs(TB0-sp[1])*dt;
  }
  return{entry:end,soft:soft,raw:raw};
}
function applyLateEntry(g,entry){
  var c=lateEntryCharge(g.jitter||[0,0,0],entry);
  g.joinedElapsed=c.entry;g.lateSoft=c.soft;g.lateRaw=c.raw;
  g.soft[0]+=c.soft[0];g.soft[1]+=c.soft[1];
  g.raw[0]+=c.raw[0];g.raw[1]+=c.raw[1];
  g.t=Math.max(g.t,c.entry);
  if(c.entry>=DUR){g.done=true;g.survived=DUR;g.settledAtEnd=false;}
  return g;
}
function recomputeLateEntry(g,corrected){
  var c=lateEntryCharge(g.jitter||[0,0,0],corrected);
  g.soft[0]+=c.soft[0]-(g.lateSoft?g.lateSoft[0]:0);
  g.soft[1]+=c.soft[1]-(g.lateSoft?g.lateSoft[1]:0);
  g.raw[0]+=c.raw[0]-(g.lateRaw?g.lateRaw[0]:0);
  g.raw[1]+=c.raw[1]-(g.lateRaw?g.lateRaw[1]:0);
  g.joinedElapsed=c.entry;g.lateSoft=c.soft;g.lateRaw=c.raw;
  return g;
}
function freshGame(heat,jitter){
  var g=makeGame(heat,{jitter:jitter,
    matrix:K,matrixSource:"FIXED"}); /* MT-007 Option A: fixed decoupler matrix */
  g.jitter=jitter.slice();g.joinedElapsed=0;
  g.lateSoft=[0,0];g.lateRaw=[0,0];g.entryProvisional=false;
  return g;
}
function resetPreview(st){
  stage=st;
  if(stage==="step"){
    if(!stepState)stepState=newStepState();
    game=null;
  }else{
    game=freshGame(stage,[0,0,0]);
  }
  series=[{t:0,top:TT0,bot:TB0,spTop:TT0,spBot:TB0}];
  lastSample=0;lastReportSample=0;
  buildControls();syncTuningControls();setControlsEnabled(false);
  $("ctlNote").style.display="";
  renderAll();
}
function showStandby(locked){
  phase=locked?"locked":"standby";
  cancelAnimationFrame(raf);advanceToken++;
  var st=locked?stage:stageOfConfig(config);
  if(st==="step"&&stepState&&stepState.phase==="complete"&&!locked){
    /* Armed again after completing: fresh activity for the re-run. */
    stepState=newStepState();
  }
  resetPreview(st);
  var sb=STANDBY[stage];
  showBanner(sb.title,sb.text,sb.details,false);
  $("brakeLine").innerHTML=locked?
    "Unit 300 is not armed yet — wait for your instructor. Keep this tab open; it will start when the round is armed.":
    "Armed — waiting for your instructor to press Start. Controls unlock at the start; the round clock runs whether this tab is visible or not."+
    (config.practiceRun?" <b>Practice re-run</b> — shown live, not counted in standings or awards.":"");
  $("hubLink").hidden=false;
  renderAll();
}
/* ---- persistence (reload resume per roundId; matrix per student) ---- */
function saveKey(rid){return "moeterm-u300:"+(uid||"anon")+":"+rid;}
function matrixKey(){return "moeterm-u300-matrix:"+(uid||"anon");}
function saveMatrix(){
  if(TEST||!matrixState)return;
  try{localStorage.setItem(matrixKey(),JSON.stringify(matrixState));}
  catch(e){/* quota/blocked: matrix lives for this page only */}
}
function loadMatrix(){
  /* MT-007 Option A: Round 3 uses the fixed decoupler matrix;
     no student-measured matrix is loaded. */
  return null;
}
var GAME_FIELDS=["t","stepT","revT","extraT","manDem","dem","allocDem","sp",
  "soft","raw","cause","done","survived","floodSteps","weepSteps",
  "peakLoad","minLoad","peakTop","peakBot","minBot","amber","recovered",
  "purPeakLoad","purMinLoad","purPeakTop","purPeakBot","purMinBot","amberT",
  "settleStart","lastSettleStart","settleEnd","inBandSince","allocSat","v",
  "matrixUsed","matrixEntered","matrixSource","guardrailFlag","jitter",
  "joinedElapsed","lateSoft","lateRaw","entryProvisional","settledAtEnd",
  "_unlockedMsg"];
function serializeGame(g){
  var out={heat:g.heat};
  GAME_FIELDS.forEach(function(f){out[f]=g[f];});
  out.plant={dem:g.plant.dem,lag:g.plant.lag,stem:g.plant.stem,
    x:g.plant.x,buf:g.plant.buf,load:g.plant.load,travel:g.plant.travel,
    top:g.plant.top,bot:g.plant.bot};
  out.loops=g.loops?g.loops.map(function(l){return{Kc:l.Kc,tauI:l.tauI,
    I:l.I,e:l.e};}):null;
  return out;
}
function restoreGame(saved){
  if(!saved||[1,2,3].indexOf(saved.heat)<0)return null;
  var g=freshGame(saved.heat,validJitter300(saved.jitter));
  GAME_FIELDS.forEach(function(f){if(saved[f]!==undefined)g[f]=saved[f];});
  g.t=clamp(+g.t||0,0,DUR);
  if(saved.plant){
    var p=g.plant,sp=saved.plant;
    ["dem","stem"].forEach(function(f){
      if(Array.isArray(sp[f]))p[f]=sp[f].map(function(v){
        return clamp(isFinite(+v)?+v:0,0,100);});});
    if(Array.isArray(sp.lag))p.lag=sp.lag;
    if(Array.isArray(sp.x))p.x=sp.x;
    if(Array.isArray(sp.buf)&&sp.buf.length===2&&
       sp.buf.every(function(r,i){return Array.isArray(r)&&r.length===2&&
         r.every(function(c,j){return Array.isArray(c)&&
           c.length===Math.round(THETA[i][j]/DT);});}))p.buf=sp.buf;
    p.load=clamp(+sp.load||0,0,200);p.travel=Math.max(0,+sp.travel||0);
    p.top=TT0+p.x[0][0]+p.x[0][1];p.bot=TB0+p.x[1][0]+p.x[1][1];
    p.dem=g.dem.slice();
  }
  if(g.loops&&Array.isArray(saved.loops)){
    g.loops.forEach(function(loop,i){
      var sl=saved.loops[i];if(!sl)return;
      loop.Kc=clamp(+sl.Kc||loop.Kc,0,stage===3?1.5:15);
      loop.tauI=clamp(+sl.tauI||loop.tauI,3,60);
      loop.I=clamp(+sl.I||0,-1000,1000);loop.e=+sl.e||0;
      loop.P=loop.sign*loop.Kc*loop.e;
      loop.raw=loop.bias+loop.P+loop.I;
      loop.op=clamp(loop.raw,loop.lo,loop.hi);
    });
  }
  if(g.heat===3&&g.matrixUsed)g.kinv=kinv(g.matrixUsed).inv;
  return g;
}
function saveLocal(){
  if(TEST||spectator||!roundKey)return;
  if(phase==="locked"||phase==="standby")return;
  try{
    localStorage.setItem(saveKey(roundKey),JSON.stringify({
      stage:stage,
      game:stage==="step"?null:serializeGame(game),
      step:stage==="step"?serializeStep(stepState):null,
      matrixState:matrixState,
      series:series.slice(-700),savedAt:Date.now()}));
  }catch(e){/* quota/blocked: round continues, resume just won't */}
}
function loadLocal(rid){
  try{
    var raw=JSON.parse(localStorage.getItem(saveKey(rid))||"null");
    if(!raw)return null;
    return raw;
  }catch(e){return null;}
}
addEventListener("visibilitychange",function(){
  if(document.hidden)saveLocal();});
addEventListener("beforeunload",saveLocal);
/* ---- round entry / tick ---- */
function enterRound(){
  stage=stageOfConfig(config);
  roundKey=config.roundId;
  var saved=loadLocal(roundKey);
  var elapsed=elapsedNow();
  if(saved&&saved.matrixState&&!matrixState)matrixState=saved.matrixState;
  if(stage==="step"){
    game=null;
    var restored=saved&&saved.stage==="step"?restoreStep(saved.step):null;
    stepState=restored||newStepState();
    series=saved&&Array.isArray(saved.series)&&saved.series.length?
      saved.series:[{t:0,top:TT0,bot:TB0,spTop:TT0,spBot:TB0}];
    lastSample=stepState.st.t;lastReportSample=stepState.st.t;
    stepStamp=performance.now()-stepState.st.t*1000/TIME_SCALE;
  }else{
    var rg=saved&&saved.stage===stage?restoreGame(saved.game):null;
    if(rg&&rg.heat===stage){
      game=rg;
      series=saved&&Array.isArray(saved.series)&&saved.series.length?
        saved.series:[{t:0,top:TT0,bot:TB0,spTop:TT0,spBot:TB0}];
    }else{
      game=freshGame(stage,configJitter());
      series=[{t:0,top:TT0,bot:TB0,spTop:TT0,spBot:TB0}];
      if(elapsed>0)applyLateEntry(game,Math.min(elapsed*TIME_SCALE,DUR));
      game.entryProvisional=serverOffset===null;
    }
    lastSample=game.t;lastReportSample=game.t;
  }
  enteredRound=roundKey;
  buildControls();syncTuningControls();
  $("ctlNote").style.display="";
  if(stage!=="step"&&game.done){finishHeat();return;}
  if(stage==="step"&&stepState.phase==="complete"){
    phase="running";setControlsEnabled(false);
    showBanner(matrixState&&matrixState.source==="MEASURED"?
        "Your measured matrix":"Matrix in",
      "Round 3's decoupler will be built from your used matrix. "+
      "Wait for your instructor to arm Round 3.",
      "<b>Source</b> "+(matrixState?matrixState.source:"FALLBACK"),false);
    $("hubLink").hidden=false;renderAll();return;
  }
  if(elapsed<0){
    phase="countdown";setControlsEnabled(false);
    showBanner("Get ready — "+stageLabel()+
      (config.practiceRun?" · PRACTICE RE-RUN":""),
      stage===1?"Valves locked at 35/38% until the first setpoint step. Hold steady — doing nothing is correct until then.":
      stage===2?"Controls unlock at the start. Tuning starts at the defaults; no presets.":
      stage===3?"Controls unlock at the start. The decoupler uses your measured matrix.":
      "Step test: press Step +20 in the worksheet when the activity starts. Not scored.",
      stage==="step"?"<b>Budget</b> about 2 minutes · activity timeout 6 minutes":
      "<b>Duration</b> ~43 real s (130 plant-s at 3×) · steps near 10 / 68 / 98 plant-s (±4)<br><b>Trips</b> top &gt;82 · bottom &lt;98 / &gt;112 °C · load outside 30–100% for 5 plant-s",false);
    cancelAnimationFrame(raf);raf=requestAnimationFrame(tick);
    renderAll();
  }else beginRunning();
}
function beginRunning(){
  phase="running";hideBanner();$("hubLink").hidden=true;
  if(stage==="step"){
    stepStamp=performance.now()-stepState.st.t*1000/TIME_SCALE;
    $("brakeLine").innerHTML=stepState.phase==="complete"?
      "Matrix in. Wait for your instructor to arm Round 3.":
      stepState.phase==="entry"?
      "Recorded. Enter each gain to 2 decimal places: gain = ΔT ÷ 20, sign included.":
      stepState.phase==="running"?
      "Test "+(stepState.test+1)+" running — sliders locked, other valve held. Record unlocks when settled or at 75 plant-seconds (25 real seconds).":
      "Press <b>Step "+(stepState.test===0?"reflux":"steam")+" +20</b> in the worksheet when ready. Not scored."+
      (config.practiceRun?" <b>Practice re-run.</b>":"");
    buildControls();
  }else{
    $("brakeLine").innerHTML=(stage===1?
      "Valves locked until the setpoints move — then you are both controllers. <kbd>Q</kbd>/<kbd>A</kbd> reflux · <kbd>P</kbd>/<kbd>L</kbd> steam · Shift = coarse.":
      stage===2?"Loops are fighting — tune K<sub>c</sub>/τ<sub>I</sub> live. Bumpless: sliders change behaviour, not valve position.":
      "Decoupler allocating both valves from your matrix. Tune the virtual loops live.")+
      (config.practiceRun?" <b>Practice re-run — not counted.</b>":"");
  }
  setControlsEnabled(controlsLive());
  if(stage==="step")applyStepControlState();
  cancelAnimationFrame(raf);raf=requestAnimationFrame(tick);
  renderAll();
}
function tick(now){
  if(phase==="countdown"){
    var left=Math.ceil(-elapsedNow());
    $("phasePill").textContent="STARTING "+Math.max(left,0);
    if(elapsedNow()>=0)beginRunning();
    else{raf=requestAnimationFrame(tick);return;}
    return;
  }
  if(phase!=="running")return;

  /* Wall-clock integration in fixed substeps: a hidden/backgrounded
     tab does not pause the process; catch-up runs missed substeps
     with demand held. */
  advanceTo(clamp(simElapsedNow(),game.t,DUR));
  renderAll();
  if(Date.now()-saveTimer>2000){saveTimer=Date.now();saveLocal();}
  if(game.done){finishHeat();return;}
  raf=requestAnimationFrame(tick);
}
function sampleSeries(t,top,bot,spTop,spBot){
  if(t-lastSample>=0.25-1e-9){
    lastSample=t;
    series.push({t:t,top:top,bot:bot,spTop:spTop,spBot:spBot});
  }
  /* Reporter series at 0.5 plant-s: 260 points/series over a 130 plant-s heat. */
  if(reporter&&!spectator&&t-lastReportSample>=0.5-1e-9){
    lastReportSample=t;
    reporter.sample({pvTop:+top.toFixed(2),pvBot:+bot.toFixed(2),
      spTop:spTop,spBot:spBot},t);
  }
}
function advanceTo(target){
  /* Fixed 0.05 s substeps only: score is frame-rate/chunk independent. */
  while(!game.done&&game.t+DT<=target+1e-9){
    stepGame(game,DT);
    if(game.t-lastSample>=0.25-1e-9||game.done)
      sampleSeries(game.t,game.plant.top,game.plant.bot,
        game.sp[0],game.sp[1]);
  }
}
function finishHeat(){
  phase=game.cause?"tripped":"finished";
  $("ctlNote").style.display="none";
  setControlsEnabled(false);
  var sc=scores(game);
  var settle=settleMetric(game),rec=recoveryMetric(game);
  var awardBits=(game.cause?"<b>Awards:</b> finisher-only — not eligible. ":"")+
    "<b>Both Ends</b> min "+fmt(sc.minSub,0)+
    " · <b>Fastest Settle</b> "+(settle===null?"no settle-and-hold":fmt(settle,1)+" plant-s")+
    " · <b>Best Recovery</b> "+(rec===null?(game.amber?"amber, no recovery":"never amber"):"recovered "+fmt(rec,2))+
    (stage===1?"<br><b>Smoothest Valves</b> travel "+fmt(game.plant.travel,0)+"%"+
      (!game.cause&&game.settledAtEnd&&sc.total>=700&&sc.minSub>=320?" · qualifies":" · needs settled at end, total ≥700, min ≥320"):"")+
    (stage===3?"<br><b>Best Decoupler</b> fixed decoupler matrix: every Round 3 run uses the same decoupler":"");
  /* MT-002 WHY+WHAT: name the end that lost more of its 500 and the
     lever that moves it most; both valves move both ends, so the fix
     is earlier, smaller, braked moves (or a better matrix in R3). */
  var lossTop=500-sc.sTop,lossBot=500-sc.sBot;
  var worstTop=lossTop>=lossBot;
  var whyWhat;
  if(game.cause){
    whyWhat={
      TOP_HIGH:"<b>Why:</b> the top ran past 82 °C. <b>What next time:</b> cool the top earlier — favour reflux over steam (reflux moves the top most), in smaller moves, braking well before 82 °C; both valves move both ends, so watch the bottom.",
      BOTTOM_LOW:"<b>Why:</b> the bottom fell below 98 °C. <b>What next time:</b> heat the bottom earlier — favour steam over reflux (steam moves the bottom most), in smaller moves, braking well before 98 °C; both valves move both ends, so watch the top.",
      BOTTOM_HIGH:"<b>Why:</b> the bottom ran past 112 °C. <b>What next time:</b> back the steam off earlier (it moves the bottom most) and favour reflux, in smaller moves, braking well before 112 °C; both valves move both ends, so watch the top.",
      FLOODING:"<b>Why:</b> column load stayed above 100% for 5 plant-seconds — both valves were too open together. <b>What next time:</b> do not drive reflux and steam up together for long; ease off as load nears the 90% amber mark and use smaller moves.",
      WEEPING:"<b>Why:</b> column load stayed below 30% for 5 plant-seconds — both valves were too shut together. <b>What next time:</b> bring steam and reflux back up gradually, in smaller moves, keeping load above 30%; both valves move both ends, so recheck both temperatures as load recovers."
    }[game.cause]||"";
  }else if(stage===3&&(game.matrixSource==="FALLBACK"||
      game.matrixSource==="PARTIAL")){
    whyWhat="<b>Why:</b> the "+(worstTop?"top":"bottom")+" lost more ("+
      fmt(worstTop?lossTop:lossBot,0)+" of 500), and the decoupler was working from a "+
      String(game.matrixSource).toLowerCase()+" matrix, so its valve allocation was only approximate. "+
      "<b>What next time:</b> measure both step-test columns and wait for Record to unlock (settled or 75 plant-seconds) so the matrix is accurate; reflux moves the top most, steam the bottom most, and both interact — smaller, earlier moves brake the overshoot.";
  }else if(worstTop){
    whyWhat="<b>Why:</b> the top lost more ("+fmt(lossTop,0)+" of 500 vs "+
      fmt(lossBot,0)+" at the bottom). <b>What next time:</b> reflux moves the top most — "+
      (stage===1?"move it earlier in smaller steps and brake before the top reaches target":
       "give the top loop the first, smaller tuning change")+
      "; steam also heats the top, so ease it as you add reflux. Both valves move both ends.";
  }else{
    whyWhat="<b>Why:</b> the bottom lost more ("+fmt(lossBot,0)+" of 500 vs "+
      fmt(lossTop,0)+" at the top). <b>What next time:</b> steam moves the bottom most — "+
      (stage===1?"move it earlier in smaller steps and brake before the bottom reaches target":
       "give the bottom loop the first, smaller tuning change")+
      "; reflux also cools the bottom, so ease it as you add steam. Both valves move both ends.";
  }
  var nextText=config.practiceRun?
    " Practice re-run: shown live, not counted in standings or awards.":
    stage===1?" Next: Round 2 lets two paired PI loops do the juggling — and fight.":
    stage===2?" Next: Round 3 keeps the same two loops and adds a decoupler built on the fixed decoupler matrix.":
    " Compare Round 2 vs Round 3 — identical targets; the gap is the structure (and your matrix).";
  if(game.cause){
    showBanner(TRIP_NAMES[game.cause]+" · round ended",
      "No total for a failed round: finishers rank above failures, failures by survival time. Subscores at trip are shown for diagnosis only. "+whyWhat+" Other students keep playing — watch the board."+nextText,
      "<b>Survived</b> "+fmt(game.survived,1)+" s · <b>Top / Bottom</b> "+fmt(game.plant.top)+" / "+fmt(game.plant.bot)+" °C · <b>Load</b> "+fmt(game.plant.load,0)+"%<br>"+awardBits,true);
  }else{
    showBanner(stageLabel()+" finished — score "+Math.round(sc.total),
      "Top "+Math.round(sc.sTop)+" / 500 + bottom "+Math.round(sc.sBot)+" / 500. "+whyWhat+nextText,
      awardBits+"<br><b>Error area (soft IAE)</b> "+fmt(game.soft[0],1)+"+"+fmt(game.soft[1],1)+" °C·s · <b>Travel (not charged)</b> "+fmt(game.plant.travel,0)+"% · <b>Peak load</b> "+fmt(game.peakLoad,0)+"%",false);
  }
  $("brakeLine").innerHTML=game.cause?
    "Round ended at "+fmt(game.survived,1)+" s. Your result is on the board; wait for your instructor.":
    "Round complete. Results and awards appear on the board and in Activities.";
  $("hubLink").hidden=false;
  announce($("bannerTitle").textContent);
  saveLocal();renderAll();
}
function applyConfig(cfg){
  config=cfg||{};
  var mine=config.activeActivity==="distillation";
  var st=mine?config.roundState:"locked";
  if(!mine||st==="locked"||!st){showStandby(true);return;}
  if(st==="armed"){enteredRound=null;roundKey=null;showStandby(false);return;}
  if(st==="countdown"||st==="running"){
    if(config.roundId&&config.roundId!==enteredRound)enterRound();
    else if(phase==="countdown"&&elapsedNow()>=0)beginRunning();
    return;
  }
  if(st==="ended"){
    if(phase==="running"||phase==="countdown"){
      cancelAnimationFrame(raf);advanceToken++;
      var terminal=stage!=="step"&&game&&game.done;
      var stepDone=stage==="step"&&stepState&&stepState.phase==="complete";
      if(!terminal&&!stepDone){
        phase="ended";setControlsEnabled(false);
        if(stage==="step")applyStepControlState();
        showBanner(config.endKind==="voided"||config.endKind==="aborted"?
            "Round discarded":"Round ended",
          config.endKind==="voided"||config.endKind==="aborted"?
            "Your instructor discarded this round — nothing recorded.":
            stage==="step"?"Your instructor ended the step test. Any complete test column is kept; a missing column uses the fallback.":
            "Your instructor ended the round. Results are on the board.",
          "",false);
        if(stage==="step"&&stepState&&stepState.phase!=="complete"&&
           config.endKind!=="voided"&&config.endKind!=="aborted")
          finishStepTest();
        $("brakeLine").textContent="Return to Activities for results and awards.";
      }
    }
    $("hubLink").hidden=false;
    renderAll();
    return;
  }
  showStandby(true);
}
/* ---- reporting (spec S7 field dictionary; exact seam names) ---- */
function r2(v){return +(+v).toFixed(2);}
function reportData(){
  var status=stage==="step"&&stepState&&stepState.phase==="complete"&&
      phase!=="locked"&&phase!=="standby"?"FINISHED":
    phase==="locked"||phase==="standby"?"STANDBY":
    phase==="countdown"?"COUNTDOWN":
    phase==="tripped"?"FAILED":
    phase==="finished"?"FINISHED":
    phase==="ended"?(game&&game.cause?"FAILED":
      game&&game.done?"FINISHED":"ENDED"):"RUNNING";
  var preStart=phase==="locked"||phase==="standby"||phase==="countdown";
  var p=currentPlant();
  var sp=stage==="step"?[TT0,TB0]:(game?game.sp:[TT0,TB0]);
  var sc=game?scores(game):{sTop:0,sBot:0,total:0,minSub:0};
  var settle=game?settleMetric(game):null;
  var rec=game?recoveryMetric(game):null;
  var data={
    heat:stage==="step"?2.5:stage,
    status:status,
    roundId:roundKey||"",
    pvTop:r2(clamp(p.top,40,140)),pvBot:r2(clamp(p.bot,40,140)),
    spTop:sp[0],spBot:sp[1],
    loadPct:r2(clamp(p.load,0,200)),
    demR:r2(clamp(game?game.dem[0]:p.dem[0],0,100)),
    demS:r2(clamp(game?game.dem[1]:p.dem[1],0,100)),
    stemR:r2(clamp(p.stem[0],0,100)),stemS:r2(clamp(p.stem[1],0,100)),
    survivedS:game?r2(game.cause?game.survived:
      (game.done?DUR:game.t)):r2(clamp(elapsedNow(),0,360)),
    softIaeTop:game?r2(clamp(game.soft[0],0,2000)):0,
    softIaeBot:game?r2(clamp(game.soft[1],0,2000)):0,
    rawIaeSum:game?r2(clamp(game.raw[0]+game.raw[1],0,4000)):0,
    subTop:preStart?0:r2(sc.sTop),subBot:preStart?0:r2(sc.sBot),
    bothEnds:preStart?0:r2(sc.minSub),
    travelPct:r2(clamp(p.travel,0,20000)),
    peakTop:game?r2(clamp(game.peakTop,40,140)):r2(clamp(p.top,40,140)),
    peakBot:game?r2(clamp(game.peakBot,40,140)):r2(clamp(p.bot,40,140)),
    minBot:game?r2(clamp(game.minBot,40,140)):r2(clamp(p.bot,40,140)),
    peakLoadPct:game?r2(clamp(game.peakLoad,0,200)):r2(clamp(p.load,0,200)),
    minLoadPct:game?r2(clamp(game.minLoad,0,200)):r2(clamp(p.load,0,200)),
    amberEntered:game&&game.amber?1:0,
    recovered:game&&game.recovered?1:0,
    settledAtEnd:game&&game.settledAtEnd?1:0,
    joinedElapsed:game?r2(game.joinedElapsed||0):0,
    practiceRun:config.practiceRun?1:0,
    /* Board sort only (tuple ranking is console-side): finisher /
       running 1000+total, tripped survival, pre-start 0. */
    rank:preStart?0:(game&&game.cause?r2(Math.min(game.survived,DUR)):
      stage==="step"?0:r2(1000+sc.total))
  };
  /* total omitted when tripped (spec S7) and before the start. */
  if(!preStart&&stage!=="step"&&!(game&&game.cause)){
    data.total=r2(sc.total);
  }
  if(game&&game.cause)data.tripCause=game.cause;
  if(settle!==null)data.settleS=r2(settle);
  if(rec!==null)data.bestRecovery=r2(rec);
  if(game&&game.loops){
    data.kc301=r2(game.loops[0].Kc);data.ti301=r2(game.loops[0].tauI);
    data.kc302=r2(game.loops[1].Kc);data.ti302=r2(game.loops[1].tauI);
  }
  var ms=matrixState||(game&&game.matrixEntered?
    {entered:game.matrixEntered,used:game.matrixUsed,
     source:game.matrixSource}:null);
  if(ms&&(stage===3||stage==="step")){
    data.matrixSource=ms.source;
    data.matrixEntered00=r2(clamp(ms.entered[0][0],-0.45,0.45));
    data.matrixEntered01=r2(clamp(ms.entered[0][1],-0.45,0.45));
    data.matrixEntered10=r2(clamp(ms.entered[1][0],-0.45,0.45));
    data.matrixEntered11=r2(clamp(ms.entered[1][1],-0.45,0.45));
    data.matrixUsed00=r2(clamp(ms.used[0][0],-0.45,0.45));
    data.matrixUsed01=r2(clamp(ms.used[0][1],-0.45,0.45));
    data.matrixUsed10=r2(clamp(ms.used[1][0],-0.45,0.45));
    data.matrixUsed11=r2(clamp(ms.used[1][1],-0.45,0.45));
    if(ms.source==="MEASURED")data.matrixError=+(matrixError(ms.entered)).toFixed(3);
  }
  if(stage==="step"&&stepState){
    data.stepTest=stepState.test+1;
    data.stepPhase=stepState.phase;
    data.stepBaseTop=r2(stepState.st.base[0]);
    data.stepBaseBot=r2(stepState.st.base[1]);
    data.stepDeltaU=20;
    var cap=stepState.captured[stepState.test];
    if(cap){data.stepFinalTop=r2(cap[0]);data.stepFinalBot=r2(cap[1]);}
  }
  var t=stage==="step"?clamp(elapsedNow(),0,360):
    (game?game.t:0);
  if(!isFinite(t))t=0;
  return{data:data,t:t};
}
function connText(){
  if(TEST)return;
  $("connStatus").textContent=spectator?
    "Spectator tab — Unit 300 is open in another tab on this laptop. This tab does not report.":
    reporterOk===false?
    "Not connected — your round keeps running; tell your instructor if this stays.":
    reporterOk===true?"Reporting to the class board.":"Connecting…";
}
/* ---- tab lock (second tab spectator, takeover when stale) ---- */
(function tabLock(){
  var KEY="moeterm-u300-tab";
  function beat(){
    try{
      var now=Date.now();
      var cur=JSON.parse(localStorage.getItem(KEY)||"null");
      var mine=cur&&cur.id===tabId;
      if(!cur||mine||now-cur.ts>4000){
        localStorage.setItem(KEY,JSON.stringify({id:tabId,ts:now}));
        if(spectator){
          spectator=false;connText();
          if(config.roundId&&(config.roundState==="running"||
              config.roundState==="countdown"))enterRound();
          else setControlsEnabled(controlsLive());
          if(reporter&&reporterReady)reporter.start(function(){return reportData();});
        }
      }else if(!spectator){
        spectator=true;connText();
        setControlsEnabled(false);
        if(stage==="step")applyStepControlState();
        if(reporter)reporter.stop();
      }
    }catch(e){/* storage blocked: single-tab assumption */}
  }
  beat();setInterval(beat,1500);
  addEventListener("beforeunload",function(){
    try{
      var cur=JSON.parse(localStorage.getItem(KEY)||"null");
      if(cur&&cur.id===tabId)localStorage.removeItem(KEY);
    }catch(e){/* ignore */}
  });
})();

/* ---- Rendering ---- */
function seg(el,from,to,lo,hi){
  if(!el)return;
  var a=clamp((Math.min(from,to)-lo)/(hi-lo)*100,0,100);
  var b=clamp((Math.max(from,to)-lo)/(hi-lo)*100,0,100);
  el.style.setProperty("--seg-a",a);el.style.setProperty("--seg-b",b);
  el.classList.toggle("pi-neg",to<from);
}
function renderPi(idx){
  var id=idx===0?"tic301":"tic302",loop=game.loops[idx];
  var dec=stage===3,unit=dec?" °C":"%";
  var label=dec?(idx===0?"v<sub>top</sub>":"v<sub>bot</sub>"):"OP";
  var eq=$(id+"PiEq");
  /* OP total only — no numeric bias/P/I decomposition (2026-12-28). */
  if(eq)eq.innerHTML=label+" "+(dec?signed(loop.op):fmt(loop.op,1))+unit+
    "  (= bias + P + I)"+
    (Math.abs(loop.raw-loop.op)>0.05?" (clamped from "+fmt(loop.raw,1)+")":"");
  var out=$(id+"Out");
  if(out)out.textContent=dec?("v "+signed(loop.op)+" °C"):("OP "+fmt(loop.op,0)+"%");
  var sat=$(id+"Sat");
  if(sat){
    var on=loop.frozen||loop.sat||loop.rateSat||(dec&&game.allocSat);
    sat.className="sat"+(on?" on":"");
    sat.textContent=dec&&game.allocSat&&!loop.sat?
      "Valve saturated · decoupling broken":
      loop.rateSat?"Rate-saturated · integral frozen":
      "Saturated · integral frozen";
  }
  seg($(id+"SegBias"),0,loop.bias,loop.lo,loop.hi);
  seg($(id+"SegP"),loop.bias,loop.bias+loop.P,loop.lo,loop.hi);
  seg($(id+"SegI"),loop.bias+loop.P,loop.bias+loop.P+loop.I,loop.lo,loop.hi);
}
function currentPlant(){
  if(stage==="step")return (stepState||(stepState=newStepState())).st.plant;
  return game?game.plant:makePlant();
}
function renderAll(){
  var p=currentPlant();
  var top=p.top,bot=p.bot;
  var sp=stage==="step"?[TT0,TB0]:(game?game.sp:[TT0,TB0]);
  document.body.dataset.phase=phase;
  /* pills + score */
  var phaseTxt=stage==="step"&&phase==="running"?
    {ready:"STEP TEST READY",running:"TEST RUNNING",entry:"ENTER GAINS",
     complete:"MATRIX IN"}[stepState.phase]||"STEP TEST":
    {locked:"LOCKED",standby:"STANDBY",countdown:"STARTING",running:"RUNNING",
     finished:"FINISHED",tripped:"TRIPPED",ended:"ENDED"}[phase]||
    phase.toUpperCase();
  var pp=$("phasePill");pp.textContent=phaseTxt;
  pp.className="pill"+(phase==="running"?" running":
    phase==="tripped"?" alarm":"");
  $("modePill").textContent=(stage===1?"ROUND 1 · MANUAL":
    stage===2?"ROUND 2 · AUTO PAIRED":
    stage===3?"ROUND 3 · AUTO DECOUPLED":"ROUND "+stage)+
    (config.practiceRun?" · PRACTICE RE-RUN":"");
  if(stage==="step"){
    var st=stepState.st;
    $("clockPill").textContent=phase==="countdown"?
      "NOT SCORED":stepState.phase==="running"?
      fmt(st.t,0)+" plant-s / 90":"NOT SCORED";
    $("scoreLbl").textContent="Step test";
    $("scoreVal").textContent="—";$("scoreVal").className="val small";
    $("subScores").innerHTML="TEST <b>"+(stepState.test+1)+"</b> / 2 · "+
      (stepState.test===0?"REFLUX":"STEAM")+" +20";
    $("scoreBox").className="score-box";
    $("iaeNote").textContent="Baseline dashed · watch both ends settle";
  }else{
    var remain=Math.max(0,(DUR-game.t)/TIME_SCALE); /* wall s left */
    $("clockPill").textContent=Math.floor(remain/60)+":"+
      String(Math.floor(remain%60)).padStart(2,"0")+" LEFT";
    var sc=scores(game);
    $("scoreBox").className="score-box"+(game.cause?" tripped":"");
    $("scoreLbl").textContent=game.cause?"Tripped":"Score";
    $("scoreVal").textContent=game.cause?"NO TOTAL":
      (phase==="locked"||phase==="standby"||phase==="countdown")?"—":
      Math.round(sc.total);
    $("scoreVal").className="val"+(game.cause?" small":"");
    /* F07: before the round starts there is no score yet — dashes,
       not a pre-filled 500/500 next to SCORE —. */
    var preStart=phase==="locked"||phase==="standby"||phase==="countdown";
    $("subScores").innerHTML=preStart?
      "TOP <b>—</b> / 500 · BOTTOM <b>—</b> / 500":
      "TOP <b>"+Math.round(sc.sTop)+"</b> / 500 · BOTTOM <b>"+
      Math.round(sc.sBot)+"</b> / 500"+(game.cause?" AT TRIP":"");
    $("iaeNote").textContent="Error area top "+fmt(game.soft[0],0)+
      " · bottom "+fmt(game.soft[1],0)+" °C·s";
  }
  /* readouts */
  $("roTopPv").textContent=fmt(top)+" °C";
  $("roBotPv").textContent=fmt(bot)+" °C";
  $("roTopSp").textContent=fmt(sp[0],0)+" °C";
  $("roBotSp").textContent=fmt(sp[1],0)+" °C";
  $("roTopErr").textContent=signed(sp[0]-top);
  $("roBotErr").textContent=signed(sp[1]-bot);
  $("roTopPvBox").className="readout temp"+(top>82?" danger":top>=79?" warn":"");
  $("roBotPvBox").className="readout temp"+
    ((bot<98||bot>112)?" danger":(bot<=101||bot>=109)?" warn":"");
  $("schemState").textContent=fmt(top)+" / "+fmt(bot)+" °C";
  $("topTempSvg").textContent=fmt(top)+" °C";
  $("botTempSvg").textContent=fmt(bot)+" °C";
  $("refluxPctSvg").textContent=Math.round(p.stem[0])+"%";
  $("steamPctSvg").textContent=Math.round(p.stem[1])+"%";
  $("floodOverlay").setAttribute("opacity",
    game&&game.cause==="FLOODING"?"1":"0");
  var loadStrip=$("loadStrip");
  loadStrip.className="load-strip"+((p.load>100||p.load<30)?" danger":
    p.load>=90?" warn":"");
  var timerTxt="";
  if(game&&!game.cause&&game.floodSteps>0)timerTxt=" · flooding in "+fmt(5-game.floodSteps*DT,1)+" s";
  if(game&&!game.cause&&game.weepSteps>0)timerTxt=" · weeping in "+fmt(5-game.weepSteps*DT,1)+" s";
  $("loadVal").textContent=fmt(p.load,0)+"% of flood"+timerTxt;
  $("loadFill").style.width=clamp(p.load/110*100,0,100)+"%";
  var mp=$("modePillSchem");
  if(game&&game.cause){mp.className="trip";mp.textContent="TRIPPED · ROUND ENDED";}
  else if(stage===1){mp.className="manual";
    mp.textContent=game&&game.t<game.stepT&&phase==="running"?
      "LOCKED · HOLD STEADY":"MANUAL · YOU ARE BOTH CONTROLLERS";}
  else if(stage==="step"){mp.className="manual";
    mp.textContent="STEP TEST · SLIDERS LOCKED";}
  else{mp.className="";mp.textContent=stage===2?
    "AUTO PAIRED · LOOPS INTERACT":"AUTO DECOUPLED · ALLOCATED VALVES";}
  /* controls live bits */
  if(stage===1&&game){
    applyManualLock();
    [["refluxValve",0],["steamValve",1]].forEach(function(pair){
      var id=pair[0],i=pair[1],el=$(id);
      if(!el)return;
      if(document.activeElement!==el)el.value=Math.round(game.manDem[i]);
      $(id+"Val").textContent="OP "+fmt(p.stem[i],0)+"%"+
        (phase==="running"&&game.t<game.stepT?" · LOCKED":"");
      setShade(el,game.manDem[i],p.stem[i]);
    });
  }
  if((stage===2||stage===3)&&game&&game.loops){
    renderPi(0);renderPi(1);
    var rb=$("refluxBar"),sb2=$("steamBar");
    if(rb){rb.value=clamp(game.dem[0],0,100);setShade(rb,game.dem[0],p.stem[0]);}
    if(sb2){sb2.value=clamp(game.dem[1],0,100);setShade(sb2,game.dem[1],p.stem[1]);}
    var rl=$("refluxBarLbl"),sl=$("steamBarLbl");
    if(rl)rl.textContent="REFLUX OP "+fmt(p.stem[0],0)+"%";
    if(sl)sl.textContent="STEAM OP "+fmt(p.stem[1],0)+"%";
    var as=$("allocSat");
    if(as){
      as.className="alloc-sat"+(game.allocSat?" bad":"");
      as.textContent=game.allocSat?
        "SATURATED — a valve is clamped, decoupling is broken until demand returns in range.":
        "No saturation — allocated = demand, decoupling intact. Clamping either valve breaks it.";
    }
  }
  if(stage===1&&game&&phase==="running"&&game.t>=game.stepT&&!game._unlockedMsg){
    game._unlockedMsg=true;
    $("brakeLine").innerHTML="Setpoints moved — valves free. Every valve moves <b>both</b> temperatures; brake early before the reverse step. <kbd>Q</kbd>/<kbd>A</kbd> reflux · <kbd>P</kbd>/<kbd>L</kbd> steam.";
    announce("Setpoints moved. Valves unlocked.");
  }
  if(spectator&&phase==="running")
    $("brakeLine").innerHTML="Spectator tab — controls are live in your other tab.";
  if(stage==="step"&&stepState.phase==="running")renderStepValves();
  drawAll();
}
/* ---- Trends ---- */
function drawTrend(cv,opts){
  var dpr=window.devicePixelRatio||1;
  var w=cv.clientWidth,h=cv.clientHeight;
  if(!w||!h)return;
  if(cv.width!==Math.round(w*dpr)||cv.height!==Math.round(h*dpr)){cv.width=w*dpr;cv.height=h*dpr;}
  var ctx=cv.getContext("2d");ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,w,h);
  var L=44,R=10,T=8,B=20,pw=w-L-R,ph=h-T-B;
  var tMax=opts.tMax,ymin=opts.ymin,ymax=opts.ymax;
  function X(t){return L+pw*t/tMax;}
  function Y(v){return T+ph*(ymax-v)/(ymax-ymin);}
  ctx.font="700 10px Arial";ctx.fillStyle="#4d4d4d";
  /* trip / amber zones */
  (opts.zones||[]).forEach(function(z){
    ctx.fillStyle=z.color;
    var y1=Y(Math.min(z.hi,ymax)),y2=Y(Math.max(z.lo,ymin));
    ctx.fillRect(L,y1,pw,Math.max(0,y2-y1));
    if(z.label&&h>=55){ctx.fillStyle="#8f0116";ctx.textAlign="right";
      ctx.fillText(z.label,L+pw-4,(y1+y2)/2+3);}
  });
  /* grid + y labels */
  ctx.strokeStyle="#e3e3e3";ctx.lineWidth=1;ctx.textAlign="right";
  var yTicks=opts.yTicks||[];if(!yTicks.length)for(var vv=opts.yStep*Math.ceil(ymin/opts.yStep);vv<=ymax;vv+=opts.yStep)yTicks.push(vv);
  yTicks.forEach(function(v){
    ctx.beginPath();ctx.moveTo(L,Y(v));ctx.lineTo(L+pw,Y(v));ctx.stroke();
    ctx.fillStyle="#4d4d4d";if(h>=55)ctx.fillText(fmt(v,0),L-5,Y(v)+3);
  });
  ctx.textAlign="center";
  for(var t=0;h>=55&&t<=tMax;t+=opts.tStep){
    ctx.fillStyle="#4d4d4d";ctx.fillText(fmt(t,0),X(t),h-6);
  }
  var s=series;if(!s.length)return;
  var key=opts.key,spKey=opts.spKey;
  var last=s[s.length-1];
  if(!opts.noScore){ /* scored band (green) + pink error */
  ctx.fillStyle="rgba(20,108,46,.16)";
  ctx.beginPath();
  s.forEach(function(pt,i){var x=X(pt.t),y=Y(pt[spKey]+BAND);
    if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});
  ctx.lineTo(X(tMax),Y(last[spKey]+BAND));
  ctx.lineTo(X(tMax),Y(last[spKey]-BAND));
  for(var i=s.length-1;i>=0;i--)ctx.lineTo(X(s[i].t),Y(s[i][spKey]-BAND));
  ctx.closePath();ctx.fill();
  /* pink scored error: PV outside band */
  ctx.fillStyle="rgba(224,1,34,.20)";
  for(i=1;i<s.length;i++){
    var a=s[i-1],b=s[i];
    [a,b].forEach(function(pt){});
    var ea=a[key]-(a[spKey]+(a[key]>a[spKey]?BAND:-BAND));
    var eb=b[key]-(b[spKey]+(b[key]>b[spKey]?BAND:-BAND));
    if(Math.abs(a[key]-a[spKey])>BAND||Math.abs(b[key]-b[spKey])>BAND){
      ctx.beginPath();
      ctx.moveTo(X(a.t),Y(a[spKey]+(a[key]>a[spKey]?BAND:-BAND)));
      ctx.lineTo(X(b.t),Y(b[spKey]+(b[key]>b[spKey]?BAND:-BAND)));
      ctx.lineTo(X(b.t),Y(b[key]));ctx.lineTo(X(a.t),Y(a[key]));
      ctx.closePath();ctx.fill();
    }
  }
  } /* end scored shading */
  /* SP red history + dashed current ahead */
  ctx.strokeStyle="#b8011c";ctx.lineWidth=2;ctx.beginPath();
  s.forEach(function(pt,i){var x=X(pt.t),y=Y(pt[spKey]);
    if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});
  ctx.stroke();
  /* Dashed = disclosed nominal schedule ahead (exact instants
     jittered +-4 s; solid SP shows what really happened). */
  ctx.setLineDash([5,4]);ctx.beginPath();
  if(opts.spIdx!==undefined&&!opts.noScore){
    for(var tt=0;tt<=tMax;tt+=0.5){
      var spv=spsAt(tt,STEP_T,REV_T,EXTRA_T)[opts.spIdx];
      if(tt===0)ctx.moveTo(X(tt),Y(spv));else ctx.lineTo(X(tt),Y(spv));}
  }else{
    ctx.moveTo(X(last.t),Y(last[spKey]));ctx.lineTo(X(tMax),Y(last[spKey]));
  }
  ctx.stroke();ctx.setLineDash([]);
  /* PV black */
  ctx.strokeStyle="#111";ctx.lineWidth=2.4;ctx.beginPath();
  s.forEach(function(pt,i){var x=X(pt.t),y=Y(clamp(pt[key],ymin,ymax));
    if(i===0||pt.t-s[i-1].t>1)ctx.moveTo(x,y);else ctx.lineTo(x,y);});
  ctx.stroke();
  ctx.fillStyle="#111";ctx.beginPath();
  ctx.arc(X(last.t),Y(clamp(last[key],ymin,ymax)),3.4,0,7);ctx.fill();
  /* plot border inset */
  ctx.strokeStyle="#9a9a9a";ctx.lineWidth=1;ctx.strokeRect(L,T,pw,ph);
}
function drawAll(){
  var step=stage==="step";
  drawTrend($("trendTop"),{key:"top",spKey:"spTop",spIdx:0,noScore:step,tMax:step?STEP_AUTO_T:DUR,
    tStep:step?15:20,ymin:70,ymax:84,yTicks:[70,74,78,82],
    zones:[{lo:82,hi:84,color:"rgba(224,1,34,.16)",label:"TRIP >82"},
           {lo:79,hi:82,color:"rgba(183,121,31,.14)",label:""}]});
  drawTrend($("trendBot"),{key:"bot",spKey:"spBot",spIdx:1,noScore:step,tMax:step?STEP_AUTO_T:DUR,
    tStep:step?15:20,ymin:96,ymax:114,yTicks:[98,106,114],
    zones:[{lo:112,hi:114,color:"rgba(224,1,34,.16)",label:"TRIP >112"},
           {lo:109,hi:112,color:"rgba(183,121,31,.14)",label:""},
           {lo:98,hi:101,color:"rgba(183,121,31,.14)",label:""},
           {lo:96,hi:98,color:"rgba(224,1,34,.16)",label:"TRIP <98"}]});
}
/* ---- Input ---- */
function typingTarget(el){
  if(!el)return false;
  if(el.tagName==="INPUT"&&el.type==="range")return false;
  return el.tagName==="INPUT"||el.tagName==="TEXTAREA"||
    el.tagName==="SELECT"||el.isContentEditable;
}
document.addEventListener("keydown",function(ev){
  if(typingTarget(ev.target))return; /* never hijack gain entry */
  if(ev.metaKey||ev.ctrlKey||ev.altKey)return;
  /* No keyboard start/pause in the classroom competition. */
  if(ev.key===" "){
    if(ev.target.tagName!=="BUTTON")ev.preventDefault();
    return;
  }
  if(stage!==1||phase!=="running"||spectator||!game||game.done||
     game.t<game.stepT)return;
  if(/INPUT|BUTTON/.test(document.activeElement.tagName)&&
     ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].indexOf(ev.key)>=0)return;
  var k=ev.key.toLowerCase();
  var amt=ev.shiftKey?5:1,idx=null,dir=0;
  if(k==="q"){idx=0;dir=1;}else if(k==="a"){idx=0;dir=-1;}
  else if(k==="p"){idx=1;dir=1;}else if(k==="l"){idx=1;dir=-1;}
  else return;
  ev.preventDefault();
  game.manDem[idx]=clamp(game.manDem[idx]+dir*amt,0,100);
  /* MT-007 FV-302 fix: also write the slider DOM value. renderAll
     skips the focused slider, so keyboard moves on a focused
     steamValve (P/L) left the thumb behind the solver demand. */
  var kbEl=$(idx===0?"refluxValve":"steamValve");
  if(kbEl)kbEl.value=game.manDem[idx];
  renderAll();
});
var resizeT=null;
addEventListener("resize",function(){
  clearTimeout(resizeT);resizeT=setTimeout(renderAll,120);});

/* ---- boot: test seeding or live Firebase ---- */
matrixState=loadMatrix();
resetPreview(1);
showStandby(true);
if(TEST){
  var roundParam=params.get("round")||"1";
  var round=roundParam==="step"||roundParam==="2.5"?3:
    [1,2,3].indexOf(+roundParam)>=0?+roundParam:1;
  var ph=params.get("phase")||"standby";
  var tEnd=clamp(parseFloat(params.get("t")||"40"),0,round==="step"?STEP_AUTO_T:DUR);
  if(params.get("matrix")==="measured")
    matrixState={entered:[[-0.20,0.18],[-0.15,0.22]],
      used:[[-0.20,0.18],[-0.15,0.22]],source:"MEASURED",
      intervened:false,clamped:[[false,false],[false,false]],error:0};
  config={activeActivity:"distillation",
    heat:round,
    roundState:ph==="standby"?"armed":"running",
    roundId:"test-round",startAt:Date.now(),
    jitter300:{j0:"0",j1:"0",j2:"0"},
    practiceRun:params.get("practice")==="1"};
  serverOffset=0;
  if(ph==="standby"){applyConfig(config);}
  else{
    stage=round;roundKey="test-round";enteredRound="test-round";
{
      game=freshGame(round,[0,0,0]);
      series=[{t:0,top:TT0,bot:TB0,spTop:TT0,spBot:TB0}];
      lastSample=0;lastReportSample=0;buildControls();syncTuningControls();
      phase="running";$("banner").hidden=true;
      var strat=params.get("strategy")||
        (ph==="trip"?"steam-only":"coordinated");
      while(!game.done&&game.t<tEnd-1e-9){
        if(round===1&&game.t>=game.stepT){
          if(strat==="steam-only"){game.manDem=[35,100];}
          else if(strat==="reflux-only"){game.manDem=[100,38];}
          else if(strat==="nothing"){game.manDem=[35,38];}
          else if(strat==="park"){game.manDem=[65,63];}
          else{ /* coordinated: purity ss valves, return, extra move */
            game.manDem=game.t<game.revT?[82.1,79.2]:
              game.t<game.extraT?[35,38]:[58.5,58.6];
          }
        }
        var before=game.t;
        advanceTo(Math.min(game.t+0.5,tEnd));
        if(game.t===before)break;
      }
      if(game.done)finishHeat();
      else{setControlsEnabled(!spectator);renderAll();}
    }
  }
  $("idName").textContent="Preview";
  $("idCode").textContent="TEST";
  $("roomChip").textContent="Test mode";
  $("connStatus").textContent=spectator?
    "Spectator tab — Unit 300 is open in another tab on this laptop. This tab does not report.":
    "Test mode · "+(round==="step"?"Step test":"Round "+round)+" · "+ph;
  /* Test-only handle (never in live mode). */
  window.__MT300T={applyConfig:applyConfig,reportData:reportData,
    state:function(){return{phase:phase,stage:stage,
      t:game?game.t:(stepState?stepState.st.t:0),
      cause:game?game.cause:null,done:game?game.done:false,
      spectator:spectator,report:reportData()};},
    setValves:function(r,s2){if(game)game.manDem=[r,s2];},
    advance:function(sec){
      if(game){advanceTo(Math.min(DUR,game.t+sec));
        if(game.done)finishHeat();else renderAll();}
    }};
}else{
  (async function(){
    try{
      var mods=await Promise.all([
        import("../firebase-reporter.js"),import("../firebase-config.js"),
        import("https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js")]);
      var MoeFirebaseReporter=mods[0].MoeFirebaseReporter;
      var signInStudent=mods[0].signInStudent;
      var DEFAULT_ROOM=mods[1].DEFAULT_ROOM;
      var getDatabase=mods[2].getDatabase,ref=mods[2].ref,onValue=mods[2].onValue;
      var room=params.get("room")||DEFAULT_ROOM;
      $("roomChip").textContent="Room · "+room;
      $("hubLink").href="index.html?room="+encodeURIComponent(room);
      reporter=new MoeFirebaseReporter({room:room,activity:"distillation",
        schema:1,
        onIdentity:function(id){
          if(id){
            $("idName").textContent=id.name||"Student";
            $("idCode").textContent=reporter.displayCode;
            if(reporterReady&&!spectator)
              reporter.start(function(){return reportData();});
          }else{
            $("idName").textContent="Student";$("idCode").textContent="—";
            $("connStatus").textContent=
              "Not registered — return to Activities to join, then come back.";
            $("hubLink").hidden=false;
          }
        },
        onStatus:function(ok){reporterOk=ok;connText();}});
      var session=await signInStudent();
      uid=session.uid||null;
      if(!matrixState)matrixState=loadMatrix();
      var db=session.db;
      onValue(ref(db,".info/serverTimeOffset"),function(snap){
        var off=snap.val();
        if(isFinite(off)){
          var wasNull=serverOffset===null;
          serverOffset=off;
          if(wasNull&&game&&game.entryProvisional&&
             enteredRound&&phase==="running"){
            recomputeLateEntry(game,clamp(simElapsedNow(),0,DUR));
            game.entryProvisional=false;
          }
          if(config.roundId&&enteredRound!==config.roundId&&
             ["countdown","running"].indexOf(config.roundState)>=0)
            applyConfig(config);
        }
      },function(){});
      setTimeout(function(){
        if(serverOffset===null&&!offsetWarned){
          offsetWarned=true;serverOffset=0;
          $("connStatus").textContent=
            "Clock sync unavailable — using this laptop's clock; tell your instructor.";
          if(config.roundId)applyConfig(config);
        }
      },15000);
      onValue(ref(db,"rooms/"+room+"/config"),
        function(snap){applyConfig(snap.val()||{});},
        function(){$("connStatus").textContent=
          "Config listener failed — reloading may help.";});
      try{
        await reporter.init();
        uid=reporter.uid||uid;
        reporterReady=true;
        if(!matrixState)matrixState=loadMatrix();
        if(!spectator)reporter.start(function(){return reportData();});
        connText();
      }catch(e){
        reporterReady=false;
        $("connStatus").textContent=e&&e.code==="not-registered"?
          "Not registered — return to Activities to join, then come back.":
          e&&e.code==="removed"?
          "Registration removed — see your instructor.":
          "Sign-in failed — reload this page; tell your instructor if it stays.";
        $("hubLink").hidden=false;
      }
    }catch(e){
      $("connStatus").textContent="Load error: reload this page.";
    }
  })();
}
})();

