
/* Student-page bridge: config phase -> view, reporting state,
   reload persistence, tab lock. Submission state is persisted per
   roundId so a reload (or a second tab) can never un-submit: the
   reporter re-reports the persisted submitted tuning until the
   teacher closes submissions. */
window.__PI={phase:'locked',config:{},submitted:false,best:null,
 competitor:null,revealData:null,restoredBest:false,spectator:false,uid:null,allResults:null,
 _tabId:Math.random().toString(36).slice(2),
 _key:function(rid){return 'moeterm-pi:'+(window.__PI.uid||'anon')+':'+rid;},
 saveLocal:function(){
  try{
   if(window.__PI.spectator)return;
   var rid=window.__PI.config.roundId; if(!rid)return;
   var b=(window.__EXP&&window.__EXP.best)||window.__PI.submittedBest||null;
   localStorage.setItem(window.__PI._key(rid),JSON.stringify({
     submitted:!!window.__PI.submitted,
     best:b?{kc:b.kc,ti:b.ti,s1:b.s1,s2:b.s2,combined:b.combined}:null,
     submittedBest:window.__PI.submittedBest||null}));
  }catch(e){}
 },
 restoreLocal:function(rid){
  try{
   var raw=localStorage.getItem(window.__PI._key(rid)); if(!raw)return;
   var saved=JSON.parse(raw);
   if(saved.best&&window.__EXP){window.__EXP.best=saved.best;
     window.__EXP.touched=true;window.__PI.restoredBest=true;}
   if(saved.submitted&&saved.submittedBest){
     window.__PI.submitted=true;
     window.__PI.submittedBest=saved.submittedBest;}
  }catch(e){}
 },
 report:function(){
  var ph=window.__PI.phase;
  var live=['experiment','submit','reveal','repeat'].includes(ph);
  var b=window.__PI.submittedBest||((window.__EXP&&window.__EXP.best)?window.__EXP.best:null);
  var kc=b?b.kc:Number(document.getElementById('kc').value);
  var ti=b?b.ti:(window.__tiFromSlider?window.__tiFromSlider():45);
  var pv=parseFloat(document.getElementById('roPv').textContent);
  var sp=parseFloat(document.getElementById('roSp').textContent);
  var submittable=!!window.__PI.submitted&&b&&b.ti>=3;
  return {kc:Math.max(0,Math.min(30,kc)),tauI:submittable?Math.min(180,ti):Math.max(3,Math.min(180,ti)),
   bestScore:b?Math.max(0,Math.min(2000,b.combined)):0,
   scoreStep:b?Math.max(0,Math.min(1000,b.s1)):0,
   scoreDist:b?Math.max(0,Math.min(1000,b.s2)):0,
   submitted:submittable,
   status:!live?'STANDBY':submittable?'SUBMITTED':'EXPERIMENT',
   pv:isFinite(pv)?Math.max(0,Math.min(100,pv)):60,
   sp:isFinite(sp)?Math.max(0,Math.min(100,sp)):60,
   heat:0,roundId:window.__PI.config.roundId||''};
 },
 applyPhase:function(cfg){
  var prevPhase=window.__PI.phase,prevRound=window.__PI.config.roundId;
  var prevActivity=window.__PI.config.activeActivity;
  if(['experiment','submit','reveal','repeat'].includes(prevPhase))
    window.__PI.wasInRound=true;
  var roomP=new URLSearchParams(location.search).get('room');
  var hubHref='index.html'+(roomP?'?room='+encodeURIComponent(roomP):'');
  window.__PI.hubHref=hubHref;
  if(!window.__PI.testMode&&window.__PI.wasInRound&&cfg&&
     (cfg.activeActivity!=='pi-tuning'&&prevActivity==='pi-tuning'||
      cfg.roundState==='locked'&&cfg.endKind==='disarmed')){
    location.href=hubHref;return;}
  var prevComp=JSON.stringify(window.__PI.competitor);
  window.__PI.config=cfg||{};
  var ph=(cfg&&cfg.activeActivity==='pi-tuning')?cfg.roundState:'locked';
  window.__PI.phase=ph;
  window.__PI.competitor=(cfg&&isFinite(+cfg.competitorKc)&&isFinite(+cfg.competitorTauI)
    &&cfg.competitorKc!==null&&cfg.competitorTauI!==null)
    ? {kc:+cfg.competitorKc,tauI:+cfg.competitorTauI,
       name:(typeof cfg.competitorName==='string'&&cfg.competitorName.trim())
         ?cfg.competitorName.trim():null} : null;
  /* Stage gate (pure core): locked only when the console armed
     heat 1-4 for pi-tuning; otherwise solo/legacy scaffold. */
  var gate=window.__u200StageGate?window.__u200StageGate(cfg||{},
      {stage:(window.__U200&&window.__U200.stage)||1,
       mpcFinal:!!(window.__MPCADV&&window.__MPCADV.started)})
    : {locked:false,solo:true,stage:1,mpcFinal:false,act:0};
  window.__PI.gate=gate;
  var gateKey=JSON.stringify([gate.locked,gate.stage,gate.mpcFinal]);
  var gateChanged=gateKey!==window.__PI._gateKey;
  window.__PI._gateKey=gateKey;
  if(cfg&&cfg.roundId&&cfg.roundId!==prevRound){
    window.__PI.submitted=false;window.__PI.submittedBest=null;
    if(window.__EXP){window.__EXP.best=null;window.__EXP.touched=false;}
    window.__PI.revealData=null;
    window.__PI.restoreLocal(cfg.roundId);
  }
  if(window.__PI.allResults&&cfg&&cfg.roundId){
    var rec=window.__PI.allResults[cfg.roundId];
    if(rec&&rec.activity==='pi-tuning')window.__PI.revealData=rec;
  }
  var compChanged=JSON.stringify(window.__PI.competitor)!==prevComp;
  if(ph===prevPhase&&cfg&&cfg.roundId===prevRound&&!compChanged&&!gateChanged)return;
  var view={locked:0,ended:0,experiment:11,submit:11,reveal:6,repeat:7}[ph];
  if(view===undefined)view=0;
  /* Armed stage wins over phase for the student view: Stages
     1-3 experiment, Stage 4 comparison board. Repeat test/ended keep
     their views (post-comparison flow). */
  if(gate.locked&&ph!=='repeat'&&ph!=='ended'&&ph!=='locked')
    view=gate.stage===4?6:11;
  if(window.__setHeat)window.__setHeat(view);
  document.querySelectorAll('#phaseNav button').forEach(function(btn){
   var v=Number(btn.dataset.view);
   var mpcOn=!!(window.__MPCADV&&window.__MPCADV.started);
   var allowed=gate.locked&&ph!=='repeat'&&ph!=='ended'
     ?(gate.stage===4?(gate.mpcFinal?[6,8,12,10,9]:[6,8,10,9]):[11])
     :ph==='locked'?[0,5]
     :ph==='ended'?(mpcOn?[0,5,6,8,12,9]:[0,5,6,8,9])
     :ph==='experiment'||ph==='submit'?[11]
     :ph==='reveal'?(mpcOn?[6,8,12,10,9]:[6,8,10,9])
     :ph==='repeat'?(mpcOn?[7,8,12,9]:[7,8,9]):[7,8,9];
   btn.disabled=!allowed.includes(v)||window.__PI.spectator;
   btn.style.opacity='';
   btn.setAttribute('aria-disabled',String(btn.disabled));
  });
  var expTitle=document.getElementById('expTitle');
  if(expTitle)expTitle.textContent=ph==='submit'
    ? 'SUBMISSIONS OPEN  -  resubmit freely'
    : 'EXPERIMENT  -  unlimited trials';
  if(window.__applyU200Stage)window.__applyU200Stage(gate.stage,gate.locked);
  /* Room: MPC visibility is exactly the instructor mpcFinal
     flag. Solo: local start state is left untouched. */
  if(gate.locked&&window.__setFinalMpc)window.__setFinalMpc(gate.mpcFinal);
  var cs=document.getElementById('connStatus');
  if(cs&&!window.__PI.testMode)cs.textContent='Phase: '+ph+
    (gate.locked?' · Stage '+gate.stage+(gate.stage===4?' · Act '+(gate.mpcFinal?2:1):''):'');
  var banner=document.getElementById('banner');
  var hub=document.getElementById('hubLink');
  if(ph==='ended'&&cfg&&cfg.activeActivity==='pi-tuning'){
    banner.hidden=false;
    document.getElementById('ovTitle').textContent=
      cfg.endKind==='voided'?'Unit 200 voided':'Unit 200 complete';
    document.getElementById('ovText').textContent=cfg.endKind==='voided'
      ? 'Your instructor discarded this competition  -  nothing recorded.'
      : 'Results are recorded. Open Reveal for the final board, or return to activities.';
    if(hub)hub.hidden=false;
    if(!window.__PI._returnTimer&&!window.__PI.testMode){
      var note=document.getElementById('ovText');
      note.textContent+=' Returning to activities in 20 s  -  ';
      var cancel=document.createElement('button');
      cancel.type='button';cancel.textContent='Stay here';
      cancel.addEventListener('click',function(){
        clearTimeout(window.__PI._returnTimer);
        window.__PI._returnTimer=null;cancel.remove();});
      note.appendChild(cancel);
      window.__PI._returnTimer=setTimeout(function(){
        location.href=window.__PI.hubHref||'index.html';},20000);}
  }else if(hub)hub.hidden=!(ph==='locked'||ph==='ended');
 }};
document.querySelectorAll('#phaseNav button').forEach(function(btn){
 btn.addEventListener('click',function(){if(!btn.disabled&&window.__setHeat)window.__setHeat(Number(btn.dataset.view));});
});
var _submitBtn=document.getElementById('expSubmit');
if(_submitBtn)_submitBtn.addEventListener('click',function(){
 if(window.__PI.spectator)return;
 var ph=window.__PI.phase;
 if(!['experiment','submit','reveal','repeat'].includes(ph))return;
 var b=window.__EXP&&window.__EXP.best;
 if(!b||b.ti<3)return; /* tauI floor: never silently re-simulate */
 window.__PI.submitted=true;
 window.__PI.submittedBest=b;
 window.__PI.ackState='reporting';
 window.__PI.saveLocal();
 if(window.__PI.reportNow)window.__PI.reportNow();
 if(window.__PI.testMode)setTimeout(function(){
   window.__PI.ackState='confirmed';
   var log=document.getElementById('expLog');
   if(log)log.innerHTML='Confirmed on class board (test mode ack): best tuning K<sub>c</sub> '+
     b.kc.toFixed(2)+', τ<sub>I</sub> '+b.ti+' s. You can resubmit until the teacher closes submissions.';
 },300);});
/* Persist best-so-far as it improves (reload mid-experiment). */
['kc','ti'].forEach(function(id){
 var el=document.getElementById(id);
 if(el)el.addEventListener('input',function(){
   if(window.__PI.phase==='experiment'||window.__PI.phase==='submit')
     window.__PI.saveLocal();});});
/* Tab lock: heartbeat in localStorage; a second tab on the same
   laptop is a spectator (no reporting, controls disabled) until
   the first tab goes stale (~4 s), then it takes over. */
(function(){
 var KEY='moeterm-pi-tab';
 function beat(){
   try{
     var now=Date.now();
     var cur=JSON.parse(localStorage.getItem(KEY)||'null');
     var mine=cur&&cur.id===window.__PI._tabId;
     if(!cur||mine||now-cur.ts>4000){
       localStorage.setItem(KEY,JSON.stringify({id:window.__PI._tabId,ts:now}));
       if(window.__PI.spectator){window.__PI.spectator=false;
         document.getElementById('connStatus').textContent='Phase: '+window.__PI.phase;
         var v={locked:0,ended:0,experiment:11,submit:11,reveal:6,repeat:7}[window.__PI.phase];
         if(window.__setHeat)window.__setHeat(v===undefined?0:v);
         if(window.__PI.config)window.__PI.applyPhase(window.__PI.config);}
     }else if(!window.__PI.spectator){
       window.__PI.spectator=true;
       document.getElementById('connStatus').textContent=
         'Spectator tab  -  Unit 200 is open in another tab on this laptop. This tab does not report.';
       ['kc','ti','expSubmit'].forEach(function(id){
         var el=document.getElementById(id); if(el)el.disabled=true;});
       if(window.__syncStageChrome)window.__syncStageChrome();
     }
   }catch(e){}
 }
 beat(); setInterval(beat,1500);
 addEventListener('beforeunload',function(){
   try{var cur=JSON.parse(localStorage.getItem(KEY)||'null');
     if(cur&&cur.id===window.__PI._tabId)localStorage.removeItem(KEY);}catch(e){}});
})();
/* Bumpless tuning helper: integral rescaled on K_c change so OP is
   continuous in live sandbox/repeat use. */
window.__PI.bumpless=function(oldKc,newKc,integral){
 return newKc>0?integral*oldKc/newKc:integral;};
