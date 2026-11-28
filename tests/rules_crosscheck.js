const fs=require('fs');
const inst=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(require('path').join(__dirname, '..', 'web', 'leekha.wasm'))),{});
const W=inst.exports; const OUT=()=>new Int32Array(W.memory.buffer,W.out_ptr(),128);
const QS=36,TD=21, suit=c=>Math.floor(c/13), rank=c=>c%13;
function refLegal(hand,trick,opts){ // independent reference implementation
  if(!trick.length) return hand.slice();
  const led=suit(trick[0]); let win=trick[0]; for(const c of trick) if(suit(c)===led&&rank(c)>rank(win)) win=c;
  const follow=hand.filter(c=>suit(c)===led);
  if(follow.length){
    if(led===2&&hand.includes(QS)&&rank(win)>rank(QS)) return [QS];
    if(led===1&&hand.includes(TD)&&rank(win)>rank(TD)) return [TD];
    if(opts.avoid&&trick.some(c=>c===QS||c===TD)){const low=follow.filter(c=>rank(c)<rank(win)); if(low.length) return low;}
    return follow;
  }
  const lk=hand.filter(c=>c===QS||c===TD);
  if(lk.length){ if(opts.qf&&lk.includes(QS)) return [QS]; return lk; }
  return hand.slice();
}
const list=n=>Array.from(OUT().slice(0,n));
W.init(12345); W.set_solver(0,200); // pure heuristic playouts, as the page uses
let hands=0, mismatches=0, badPts=0, teamPts=[0,0];
const t0=Date.now();
for(let g=0; g<300; g++){
  const opts={p:g%2?1:0, pr:(g>>1)%2, qf:(g>>2)%2, avoid:(g>>3)%2};
  W.set_options(opts.p,opts.pr,opts.qf,opts.avoid);
  // seats 0,2 smart (sims 150); seats 1,3 random
  for(let s=0;s<4;s++) W.set_persona(s, s%2?1:150, s%2?1.0:0, 1,1,0.5,0);
  W.set_totals(0,0,0,0);
  W.start_hand(g%4);
  const packs=[0,1,2,3].map(s=>W.ai_pass(s));
  for(let s=0;s<4;s++){const c=[packs[s]&63,(packs[s]>>8)&63,(packs[s]>>16)&63]; if(!W.valid_pass(s,...c)) throw 'invalid ai pass';}
  if(!W.apply_passes(...packs)) throw 'apply failed';
  let trick=[];
  while(W.get_tricks_done()<13){
    const p=W.get_turn(); const hand=list(W.hand_list(p));
    const legal=list(W.legal_list(p)).sort((a,b)=>a-b);
    const ref=refLegal(hand,trick,{avoid:opts.avoid,qf:opts.qf}).sort((a,b)=>a-b);
    if(legal.join()!==ref.join()) mismatches++;
    if(!legal.length) throw 'no legal moves';
    const c=W.ai_move(p);
    if(!legal.includes(c)) throw 'ai illegal';
    const r=W.play(c); trick.push(c); if(r>=0) trick=[];
    if(r===-2) throw 'rejected';
  }
  let sum=0; for(let s=0;s<4;s++) sum+=W.get_hand_pts(s);
  if(sum!==36) badPts++;
  if(opts.p){teamPts[0]+=W.get_hand_pts(0)+W.get_hand_pts(2); teamPts[1]+=W.get_hand_pts(1)+W.get_hand_pts(3);}
  hands++;
}
console.log({hands,mismatches,badPts,teamPts,ms:Date.now()-t0});
if(mismatches||badPts) process.exitCode=1;
// timing for a hard decision at start of hand
W.set_options(1,1,1,1); for(let s=0;s<4;s++) W.set_persona(s,1500,0,1,1,0.5,0);
W.start_hand(0); W.apply_passes(...[0,1,2,3].map(s=>W.ai_pass(s)));
let t=Date.now(); const n=W.analyze(W.get_turn(),1500); console.log('analyze 1500 sims,',n,'moves:',Date.now()-t,'ms');
