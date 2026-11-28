const fs=require('fs');
const W=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(require('path').join(__dirname, '..', 'web', 'leekha.wasm'))),{}).exports;
const [,, which, N] = process.argv;
// returns points taken by the team using config A, playing the deal from seats (0,2) then (1,3)
function playDeal(seed, aSeats, cfgA, cfgB){
  W.init(seed); W.set_options(1,1,1,1); W.set_totals(0,0,0,0); W.start_hand(seed%4);
  const cfg=s=> (s%2===aSeats)?cfgA:cfgB;
  const packs=[0,1,2,3].map(s=>{ W.set_persona(s, cfg(s).simPass?300:20,0,1,1,.5,0); const p=W.ai_pass(s); W.set_persona(s,120,0,1,1,.5,0); return p;});
  W.apply_passes(...packs);
  while(W.get_tricks_done()<13){ const t=W.get_turn(); W.set_solver(cfg(t).solver,200); W.play(W.ai_move(t)); }
  return aSeats===0 ? W.get_hand_pts(0)+W.get_hand_pts(2) : W.get_hand_pts(1)+W.get_hand_pts(3);
}
const A = which==='solver'? {solver:16,simPass:false}:{solver:0,simPass:true};
const B = {solver:0,simPass:false};
let a=0,b=0,diffs=[];
for(let g=1; g<=+N; g++){
  const pa0=playDeal(g*7919,0,A,B), pb0=playDeal(g*7919,0,B,A); // same seats, swapped configs
  const pa1=playDeal(g*7919,1,A,B), pb1=playDeal(g*7919,1,B,A);
  const d=(pa0+pa1)-(pb0+pb1); diffs.push(d); a+=pa0+pa1; b+=pb0+pb1;
}
const m=diffs.reduce((x,y)=>x+y,0)/diffs.length, sd=Math.sqrt(diffs.reduce((x,y)=>x+(y-m)**2,0)/(diffs.length-1));
console.log(which,'A pts/hand',(a/(2*N)).toFixed(2),'B pts/hand',(b/(2*N)).toFixed(2),'diff/hand',(m/2).toFixed(2),'±',(sd/2/Math.sqrt(N)).toFixed(2));
