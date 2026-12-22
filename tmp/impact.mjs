import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { loadHourly, hourlyFrom, nameMapper, snapshotAt } from '../scripts/ml/hourly-lib.mjs';
import { CORE, MINLEG, median } from '../scripts/ml/pagelogic.mjs';
const root=new URL('../',import.meta.url),H=3600;
const current=JSON.parse(readFileSync(new URL('data.json',root)));
let repoe={};try{repoe=JSON.parse(readFileSync(new URL('ml-cache/repoe-base-items.json',root)))}catch{}
const raw=JSON.parse(gunzipSync(readFileSync(new URL('ml-cache/hourly.json.gz',root))));
const nm=nameMapper(current,repoe),HR=hourlyFrom(raw,nm);
// lo/hi per hour: price in core cur per item
const K={'Metadata/Items/Currency/CurrencyModValues':'divine','Metadata/Items/Currency/CurrencyAddModToRare':'exalted','Metadata/Items/Currency/CurrencyRerollRare':'chaos'};
const lohi=new Map();
for(const [ts,ms] of Object.entries(raw.h))for(const [a,b,va,vb,lo,hi] of ms){const ia=raw.ids[a],ib=raw.ids[b];
 if(!lo||!hi)continue;
 if(K[ib]&&nm(ia))lohi.set(`${ts}|${nm(ia)}|${K[ib]}`,[Math.min(lo,hi),Math.max(lo,hi)]);
 if(K[ia]&&nm(ib))lohi.set(`${ts}|${nm(ib)}|${K[ia]}`,[1/Math.max(lo,hi),1/Math.min(lo,hi)]);}
const cats=new Map(current.i.map(r=>[r[0],r[1]]));
const R=new Map(HR.hours.map(t=>[t,snapshotAt(HR,t,cats,{win:1}).R]));
const at=(t,n,c)=>HR.at.get(t)?.get(n)?.get(c),px=(t,n,c)=>{const o=at(t,n,c),r=R.get(t)?.[c];return o&&r?Math.log(o.vc/o.vi/r):null};
const q=(a,p)=>{a=[...a].sort((x,y)=>x-y);return a[Math.floor(p*(a.length-1))]};
const f=x=>(x>=0?' ':'')+x.toFixed(4);
function ols(X,y){const k=X[0].length,A=Array.from({length:k},()=>Array(k+1).fill(0));
 for(let i=0;i<y.length;i++)for(let a=0;a<k;a++){for(let b=0;b<k;b++)A[a][b]+=X[i][a]*X[i][b];A[a][k]+=X[i][a]*y[i]}
 for(let i=0;i<k;i++){const p=A[i][i];for(let j=i;j<=k;j++)A[i][j]/=p;for(let r=0;r<k;r++)if(r!==i){const m=A[r][i];for(let j=i;j<=k;j++)A[r][j]-=m*A[i][j]}}
 return A.map(r=>r[k])}
const legs=[],rts=[];
for(const T of HR.hours){
 const ts=T-H;if(![1,2,3,4,5,6].every(k=>HR.at.has(T-k*H)))continue;
 const ratios=[];const rowL=[];
 for(const [n,g] of HR.at.get(ts)){ if(CORE.has(n)||!cats.has(n))continue;
  const L={};
  for(const [c,o] of g){const now=at(T,n,c);if(!now)continue;
   const av=[1,2,3,4,5,6].map(k=>at(T-k*H,n,c)?.vi||0).reduce((a,b)=>a+b)/6,vd=o.vc/(R.get(ts)[c]||NaN);
   if(!(vd>=MINLEG)||!(av>0))continue;
   L[c]={x:now.vi/av,xl:now.vi/o.vi,p0:px(ts,n,c),p1:px(T,n,c),vd,c,n,T,rng:lohi.get(`${ts}|${n}|${c}`)};ratios.push(now.vi/av)}
  const cs=Object.values(L);rowL.push(cs);
 }
 const mk=median(ratios);
 for(const cs of rowL){for(const l of cs){l.e=Math.log(l.x/mk);legs.push(l)}
  for(const b of cs)for(const s of cs)if(b!==s){const g0=s.p0-b.p0;if(g0>0.03&&g0<1)rts.push({b,s,g0,g1:s.p1-b.p1})}}
}
console.log('IMPACT legs',legs.length,'routes',rts.length);
for(const [lo,hi] of [[3,10],[10,30],[30,100],[100,1e9]]){
 const v=legs.filter(l=>l.vd>=lo&&l.vd<hi),mv=v.map(l=>Math.abs(l.p1-l.p0));
 const rg=v.filter(l=>l.rng).map(l=>Math.log(l.rng[1]/l.rng[0]));
 console.log(`IMPACT leg ${lo}-${hi}/h n ${v.length} hourly |move| median ${f(median(mv))} mean ${f(mv.reduce((a,b)=>a+b)/mv.length)} q90 ${f(q(mv,.9))} | hi-lo range q25 ${f(q(rg,.25))} median ${f(median(rg))} q75 ${f(q(rg,.75))}`);
}
console.log('IMPACT gap change by extra BUY-leg volume (market adjusted), and by SELL-leg');
for(const side of ['b','s'])for(const [lo,hi] of [[-9,-.7],[-.7,-.3],[-.3,0],[0,.3],[.3,.7],[.7,9]]){
 const v=rts.filter(r=>r[side].e>=lo&&r[side].e<hi);
 console.log(`IMPACT ${side} ${lo}..${hi} n ${v.length} shown gap ${f(median(v.map(r=>r.g0)))} change median ${f(median(v.map(r=>r.g1-r.g0)))} own leg price move ${f(median(v.map(r=>r[side].p1-r[side].p0)))} other leg ${f(median(v.map(r=>(side==='b'?r.s:r.b).p1-(side==='b'?r.s:r.b).p0)))}`);
}
for(const [n,flt] of [['all',()=>1],['legs>=10',r=>Math.min(r.b.vd,r.s.vd)>=10],['legs>=50',r=>Math.min(r.b.vd,r.s.vd)>=50],['first half',r=>r.b.T<HR.hours[HR.hours.length>>1]],['second half',r=>r.b.T>=HR.hours[HR.hours.length>>1]]]){
 const v=rts.filter(r=>flt(r)&&[r.g0,r.g1,r.b.e,r.s.e].every(isFinite)),clip=x=>Math.max(-2,Math.min(2,x));
 const X=v.map(r=>[1,r.g0,clip(r.b.e),clip(r.s.e)]),y=v.map(r=>r.g1-r.g0),be=ols(X,y);
 const xb=ols(X,v.map(r=>r.b.p1-r.b.p0)),xs=ols(X,v.map(r=>r.s.p1-r.s.p0));
 console.log(`IMPACT ols ${n} n ${v.length}: gap change = ${be.map(f).join(' ')} (const, gap, ln extra buy, ln extra sell); buy price ${xb.map(f).join(' ')}; sell price ${xs.map(f).join(' ')}`);
}
// does the gap close within the last hours? persistence of gap for h=1..12
for(const h of [1,2,3,6,12,24]){const v=[];for(const r of rts){const a=px(r.b.T-H+h*H,r.b.n,r.s.c),b=px(r.b.T-H+h*H,r.b.n,r.b.c);if(a!=null&&b!=null)v.push((a-b)/r.g0)}console.log(`IMPACT gap left after ${h}h median ${f(median(v))} n ${v.length}`)}
