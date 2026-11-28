const fs=require('fs');
const W=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(require('path').join(__dirname, '..', 'web', 'leekha.wasm'))),{}).exports;
const OUT=n=>Array.from(new Int32Array(W.memory.buffer,W.out_ptr(),128).slice(0,n));
const QS=36,TD=21,suit=c=>Math.floor(c/13),rank=c=>c%13,pts=c=>c===QS?13:c===TD?10:(c>=39?1:0);
function refLegal(hand,trick,o){ if(!trick.length) return hand.slice(); const led=suit(trick[0]); let win=trick[0]; for(const c of trick) if(suit(c)===led&&rank(c)>rank(win)) win=c;
 const f=hand.filter(c=>suit(c)===led);
 if(f.length){ if(led===2&&hand.includes(QS)&&rank(win)>rank(QS)) return [QS]; if(led===1&&hand.includes(TD)&&rank(win)>rank(TD)) return [TD];
  if(o.avoid&&trick.some(c=>c===QS||c===TD)){const l=f.filter(c=>rank(c)<rank(win)); if(l.length) return l;} return f;}
 const lk=hand.filter(c=>c===QS||c===TD); if(lk.length){ if(o.qf&&lk.includes(QS)) return [QS]; return lk;} return hand.slice(); }
// brute-force minimax: value = team A (0,2) points from here; team A minimizes (solo: seat0 pts, seat0 minimizes)
function mm(h,trick,leader,turn,o,solo){
 if(h.every(x=>!x.length)) return 0;
 const L=refLegal(h[turn],trick,o); const mini = solo? turn===0 : turn%2===0; let best=mini?1e9:-1e9;
 for(const c of L){ const nh=h.map(x=>x.slice()); nh[turn]=nh[turn].filter(x=>x!==c); const nt=[...trick,c]; let v;
  if(nt.length===4){ const led=suit(nt[0]); let wi=0; nt.forEach((x,i)=>{if(suit(x)===led&&rank(x)>rank(nt[wi])) wi=i;}); const w=(leader+wi)%4;
    const p=nt.reduce((a,x)=>a+pts(x),0); const gain = solo? (w===0?p:0) : (w%2===0?p:0); v=gain+mm(nh,[],w,w,o,solo);}
  else v=mm(nh,nt,leader,(turn+1)%4,o,solo);
  best=mini?Math.min(best,v):Math.max(best,v);}
 return best;}
W.init(99); W.set_solver(0,200); let mism=0, checks=0;
for(let g=0; g<24; g++){
 const o={p:g%2?0:1, pr:1, qf:(g>>1)%2, avoid:(g>>2)%2}; const solo=!o.p;
 W.set_options(o.p,o.pr,o.qf,o.avoid); for(let s=0;s<4;s++) W.set_persona(s,60,0,1,1,.5,0); W.set_totals(0,0,0,0);
 W.start_hand(g%4); W.apply_passes(...[0,1,2,3].map(s=>W.ai_pass(s)));
 while(W.get_tricks_done()<13) W.play(W.ai_move(W.get_turn()));
 const dealt=[0,1,2,3].map(s=>OUT(W.dealt_list(s))); const hist=[...Array(52)].map((_,i)=>W.history_card(i));
 for(const k of [41,44,46,49]){
  // replay in JS
  let h=dealt.map(x=>x.slice()), trick=[], leader=W.deal_leader(), turn=leader, base=0;
  for(let i=0;i<k;i++){const c=hist[i]; h[turn]=h[turn].filter(x=>x!==c); trick.push(c);
   if(trick.length===4){const led=suit(trick[0]);let wi=0;trick.forEach((x,j)=>{if(suit(x)===led&&rank(x)>rank(trick[wi]))wi=j;});const w=(leader+wi)%4;const p=trick.reduce((a,x)=>a+pts(x),0);
    if(solo?w===0:w%2===0) base+=p; trick=[];leader=w;turn=w;} else turn=(turn+1)%4;}
  const n=W.dd_analyze(k,solo?1:0,100000,0); const pairs=OUT(3*n);
  for(let i=0;i<n;i++){ const c=pairs[3*i], v=pairs[3*i+1]/10; if(pairs[3*i+2]!==0) {console.log('not exact');continue;}
    const nh=h.map(x=>x.slice()); nh[turn]=nh[turn].filter(x=>x!==c); const nt=[...trick,c]; let ref;
    if(nt.length===4){const led=suit(nt[0]);let wi=0;nt.forEach((x,j)=>{if(suit(x)===led&&rank(x)>rank(nt[wi]))wi=j;});const w=(leader+wi)%4;const p=nt.reduce((a,x)=>a+pts(x),0);
      ref=base+((solo?w===0:w%2===0)?p:0)+mm(nh,[],w,w,o,solo);} else ref=base+mm(nh,nt,leader,(turn+1)%4,o,solo);
    checks++; if(ref!==v){mism++; if(mism<5) console.log('mismatch',g,k,c,v,ref);} }
 }
}
console.log({checks,mism});
process.exit(mism?1:0);
// full-hand DD timing
for(const solo of [0,1]){ let t=Date.now(); let n=W.dd_analyze(0,solo,30000); const pr=OUT(2*n); console.log('dd k=0 solo',solo,'ms',Date.now()-t, pr.filter((_,i)=>i%2).join(','));
 t=Date.now(); let tot=0; for(let k=0;k<52;k++){ tot+=W.dd_analyze(k,solo,30000);} console.log('all 52 positions ms',Date.now()-t); }
