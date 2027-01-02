
const params=new URLSearchParams(location.search);
if(params.get('test')==='1'){
  window.__PI.testMode=true;
  const ph=params.get('phase')||'experiment';
  const compKc=Number(params.get('competitorKc')||1.5);
  const compTauI=Number(params.get('competitorTauI')||9);
  const compName=params.get('competitorName')||null;
  const stageParam=Number(params.get('stage')||0);
  const solo=params.get('solo')==='1';
  const cfg={activeActivity:'pi-tuning',roundState:ph,roundId:'test-round',
    competitorKc:compKc,competitorTauI:compTauI,competitorName:compName,
    mpcFinal:params.get('mpcFinal')==='1',
    endKind:ph==='ended'?'finished':null};
  if(!solo&&stageParam>=1&&stageParam<=4)cfg.heat=stageParam;
  window.__PI.applyPhase(cfg);
  if(solo&&stageParam>=1&&stageParam<=4&&window.__applyU200Stage){
    window.__applyU200Stage(stageParam,false);
    if(stageParam===4&&window.__setHeat)window.__setHeat(6);
    if(params.get('mpcFinal')==='1'&&window.__setFinalMpc)
      window.__setFinalMpc(true);
  }
  if(ph==='reveal'||ph==='repeat'||ph==='ended'){
    /* Test-mode reveal seed: scores computed by the real core. */
    const core=await import('../pi-tuning-core.js');
    const mk=(name,kc,tauI)=>{const ev=core.evaluateTuning(kc,tauI);
      return {name,code:'TEST12',kc,tauI,submitted:true,
        scoreStep:ev.scoreStep,scoreDist:ev.scoreDist,bestScore:ev.combined};};
    window.__PI.revealData=compName
      ? {activity:'pi-tuning',heat:0,students:{top:mk(compName,compKc,compTauI)}}
      : {activity:'pi-tuning',heat:0,students:{
      a:mk('Preview A',1.5,9),b:mk('Preview B',1.2,14),c:mk('Preview C',0.9,20)}};
    if(window.__setHeat&&ph==='reveal')window.__setHeat(6);
  }
  document.getElementById('connStatus').textContent=window.__PI.spectator
    ? 'Spectator tab  -  Unit 200 is open in another tab on this laptop. This tab does not report.'
    : 'Test mode · phase '+ph;
  document.getElementById('idName').textContent='Preview';
  document.getElementById('idCode').textContent='TEST';
} else {
  try{
    const [{MoeFirebaseReporter,signInStudent},{DEFAULT_ROOM},{getDatabase,ref,onValue}] =
      await Promise.all([import('../firebase-reporter.js'),import('../firebase-config.js'),
        import('https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js')]);
    const room=params.get('room')||DEFAULT_ROOM;
    document.getElementById('roomChip').textContent='Room · '+room;
    const reporter=new MoeFirebaseReporter({room,activity:'pi-tuning',
      onIdentity:(id)=>{if(id){document.getElementById('idName').textContent=id.name||'Student';
        document.getElementById('idCode').textContent=reporter.displayCode;}},
      onStatus:(ok)=>{document.getElementById('connStatus').textContent=
        ok?'Reporting to the class board.':'Not connected  -  tell your instructor.';
        if(window.__PI.ackState==='reporting'){
          window.__PI.ackState=ok?'confirmed':'error';
          var log=document.getElementById('expLog');
          if(log)log.innerHTML=ok
            ?'Confirmed on class board: your best tuning is recorded. You can resubmit until the teacher closes submissions.'
            :'Reporting failed  -  not confirmed on the class board. Tell your instructor; your best is saved on this laptop.';}}});
    await reporter.init();
    window.__PI.uid=reporter.uid||null;
    if(window.__PI.config.roundId)window.__PI.restoreLocal(window.__PI.config.roundId);
    const {db}=await signInStudent();
    onValue(ref(db,`rooms/${room}/config`),(snap)=>{window.__PI.applyPhase(snap.val()||{});},
      ()=>{document.getElementById('connStatus').textContent='Config listener failed  -  reloading may help.';});
    /* Reveal data: the recorded snapshot for the current round
       (roster-readable). Re-render if the reveal view is open. */
    onValue(ref(db,`rooms/${room}/results`),(snap)=>{
      const all=snap.val()||{};
      window.__PI.allResults=all;
      const rid=window.__PI.config.roundId;
      const rec=rid?all[rid]:null;
      if(rec&&rec.activity==='pi-tuning'){
        window.__PI.revealData=rec;
        if(window.__PI.phase==='reveal'&&window.__setHeat)window.__setHeat(6);
      }},
      ()=>{});
    const getState=()=>({t:0,data:window.__PI.report()});
    reporter.start(getState);
    /* Spectator tab never reports (stop holds until we restart it
       on takeover); a null/empty report would overwrite the live
       tab's submission node. */
    let wasSpectator=false;
    setInterval(()=>{
      if(window.__PI.spectator&&!wasSpectator)reporter.stop();
      if(!window.__PI.spectator&&wasSpectator)reporter.start(getState);
      wasSpectator=!!window.__PI.spectator;
    },1000);
  }catch(e){
    document.getElementById('connStatus').textContent='Load error: reload this page.';
  }
}
