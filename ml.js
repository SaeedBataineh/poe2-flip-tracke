// Predictions: the three models trained every day by scripts/ml/train.py (see ml.json).
// 1. Flip survival: the chance each flip in Top Flips still pays at the next poe.ninja update.
// 2. Price forecasts: each item's Divine price 3 and 7 days ahead, with a likely range.
// 3. Unusual moves: items whose latest update moved far more than usual, or trade far more than usual.
// Everything here is a prediction from past data, not a promise; the page says how well each model tested.
{
const IMG='https://assets.poe.ninja/poe2/items/';
const DIV='stackablecurrency/currencymodvalues.webp';
const PAGE=50,H=36e5;
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=x=>x==null||!isFinite(x)?'-':x>=1000?Math.round(x).toLocaleString():x>=100?x.toFixed(0):x>=10?x.toFixed(1):x>=1?x.toFixed(2):x>=0.01?x.toFixed(3):x.toPrecision(2);
const pct=(x,d=1)=>x==null||!isFinite(x)?'-':(x>0?'+':x<0?'−':'')+(Math.abs(x)*100).toFixed(Math.abs(x)>=1?0:d)+'%';
const pp=x=>x==null?'-':Math.round(x*100)+'%';
const cls=x=>x==null?'m':x>0?'up':x<0?'down':'';
const icon=(path,alt,c='s')=>path?`<img class="${c}" src="${esc(/^https?:/.test(path)?path:IMG+path)}" alt="${esc(alt)}" title="${esc(alt)}" loading="lazy">`:'';
const div=()=>icon(DIV,'Divine Orb');
const KEY={d:'divine',e:'exalted',c:'chaos'};
const F=window.poe2MLFeatures;
let ML=null,shown=PAGE;

// ---------- 1. Flip survival (called by build() in index.html for every flip) ----------
function routeEdge(cat,rates,M,bId,sId){
  const Lt=window.poe2Lots;
  if(!Lt||!rates?.[bId]||!rates?.[sId]||!M.exalted||!M.chaos)return null;
  const L=id=>Lt.UNIT.has(cat)?Lt.unitLot:id==='exalted'?Lt.lot:Lt.divLot;
  const bl=L(bId)(rates[bId],'buy'),sl=L(sId)(rates[sId],'sell');
  if(!bl||!sl)return null;
  return (sl.eff/M[sId])/(bl.eff/M[bId])-1;
}
function chance(f,it,past,M){
  const S=ML?.survival;
  if(!S||!F||!window.poe2Lots)return null;
  const x=F.flipFeatures(f,it,past,{routeEdge,M,unit:window.poe2Lots.UNIT.has(it.cat)});
  if(S.use==='model'&&S.model)return F.predict(S.model,x);
  const h=S.heuristic;
  if(!h)return null;
  let b=0;h.bands.forEach((lo,k)=>{if(x.edge>lo)b=k});
  return h.rates[Math.min(Math.max(x.streak,1),4)-1][b][0]??h.overall;
}
window.poe2ML={chance,ready:()=>!!ML};

function survivalNote(){
  const S=ML?.survival,el=$('fmlnote');
  if(!el)return;
  if(!S){el.textContent='';return}
  const e=S.eval,days=S.hours?Math.round(S.hours/24):0;
  if(S.use==='model'&&e){
    // reliability: [from, share that held, count] per band of predicted chance
    const band=(lo,hi)=>{let n=0,k=0;for(const [f,h,c] of e.reliability||[])if(f>=lo&&f<hi&&h!=null){n+=c;k+=h*c}return n?{p:k/n,n}:null};
    const low=band(0,0.8),high=band(0.95,2);
    el.innerHTML=`<b>Next hour</b> is a machine-learning estimate (gradient-boosted trees) of the chance the flip still pays at the next poe.ninja update. It learned from ${S.rows.toLocaleString()} flips replayed with this page's own rules over the last ${days} days of GGG's hourly exchange history, which is what poe.ninja's prices are built from. Most flips here last more than an hour, so most scores are high; the low ones are the warning. Tested on the latest quarter of those hours, which it never trained on: ${[low?`flips it scored under 80% still paid only ${pp(low.p)} of the time`:'',high?`flips it scored over 95% paid ${pp(high.p)} of the time`:''].filter(Boolean).join(', while ')||'see the scores'} (all flips: ${pp(e.base_rate)}). It sorts flips better than the "held N updates" count (${e.model.auc} vs ${e.heuristic.auc} on a scale where 0.5 is guessing). A prediction, not a guarantee.`;
  }else{
    el.innerHTML=`<b>Next hour</b> is an estimate from how often past flips with the same streak and profit still paid at the next update (${pp(S.heuristic?.overall)} overall). The machine-learning model isn't used yet: ${esc(S.why||'not enough data')}.`;
  }
}

// ---------- 2 & 3. Forecasts and unusual moves ----------
let fc=[],al=[];
function build(){
  const P=window.poe2Data;if(!P||!ML)return;
  const D=P.D,S=P.SNAPS||[];
  const now=new Map(D.i.map(([name,cat,value,vol,chg,ps,img])=>[name,{name,cat,value,vol,chg,ps,img}]));
  // Forecasts
  // Each forecast is [price at 10%, 50%, 90%, past leagues' move, how many leagues]; shown as change from today's price.
  const rel=(f,v)=>f&&v>0?{lo:f[0]/v-1,mid:f[1]/v-1,hi:f[2]/v-1,price:f[1],past:f[3],n:f[4]}:null;
  fc=(ML.forecast?.i||[]).map(([name,,f3,f7])=>{const c=now.get(name);if(!c||!(c.value>0))return null;
    const a=rel(f3,c.value),b=rel(f7,c.value);
    return {name,cat:c.cat,img:c.img,now:c.value,vol:c.vol,a,b,m3:a?.mid,m7:b?.mid}}).filter(Boolean);
  // Unusual moves: latest update vs the one before, against this item's usual move between updates.
  al=[];
  const prev=S[0];
  if(prev){
    const hrs=Math.max(1,(Date.parse(D.t)-Date.parse(prev.t))/H);
    // Volume now vs each item's usual daily volume, divided by the same ratio for the typical item, so a busy
    // hour for the whole market (or a difference in how poe.ninja counts volume) doesn't flag everything.
    const pv=c=>(c.ps||[]).reduce((t,p)=>t+(p[2]||0),0);
    const ratios=[...now.values()].map(c=>{const u=ML.alerts?.vol?.[c.name];return c.vol>=20&&u>0?pv(c)/u:null}).filter(x=>x!=null).sort((a,b)=>a-b);
    const market=ratios.length>=20?ratios[ratios.length>>1]:1;
    const before=new Map(prev.i.map(([name,ps])=>[name,Object.fromEntries(ps.map(([k,r,v])=>[k,r]))]));
    for(const c of now.values()){
      if(!(c.vol>=20))continue;
      const main=[...(c.ps||[])].sort((a,b)=>(b[2]||0)-(a[2]||0))[0];
      const was=before.get(c.name)?.[main?.[0]];
      const usual=ML.alerts?.move?.[c.name],uvol=ML.alerts?.vol?.[c.name];
      const move=main&&was>0&&main[1]>0?Math.log(main[1]/was):null;
      // Divine-priced pairs give "Divine per item"; Exalted/Chaos the same in that currency. Either way, up = dearer.
      const z=move!=null&&usual!=null?Math.abs(move)/Math.max(usual*Math.sqrt(hrs),0.004):null;
      const vr=uvol>0?pv(c)/uvol/market:null;
      const priceFlag=z!=null&&z>=5&&Math.abs(move)>=0.05;
      const volFlag=vr!=null&&vr>=3&&c.vol>=50;
      if(!priceFlag&&!volFlag)continue;
      al.push({...c,cur:KEY[main[0]],move:Math.expm1(move??0),z,vr,priceFlag,volFlag,score:Math.max(priceFlag?z/5:0,volFlag?vr/3:0)});
    }
    al.sort((a,b)=>b.score-a.score);
  }
}

function drawAlerts(){
  const tb=$('atab')?.tBodies[0];if(!tb)return;
  const S=window.poe2Data?.SNAPS||[];
  tb.innerHTML=al.slice(0,20).map(r=>`<tr>
    <td><div class="it">${icon(r.img,r.name,'i')}<span>${esc(r.name)}</span></div></td>
    <td class="n"><span class="rate">${fmt(r.value)} ${div()}</span></td>
    <td class="n ${r.priceFlag?cls(r.move):'m'}">${pct(r.move)}</td>
    <td class="n ${r.priceFlag?'':'m'}">${r.z!=null?r.z.toFixed(1)+'×':'-'}</td>
    <td class="n ${r.volFlag?'':'m'}">${r.vr!=null?r.vr.toFixed(1)+'×':'-'}</td>
    <td class="n">${fmt(r.vol)}</td>
    <td class="m" style="white-space:normal;min-width:180px">${[r.priceFlag?`${r.move>0?'Jumped':'Dropped'} ${pct(Math.abs(r.move)).slice(1)} since the last update, ${r.z.toFixed(0)}× its usual move`:'',r.volFlag?`trading ${r.vr.toFixed(1)}× its usual volume`:''].filter(Boolean).join('; ')}</td></tr>`).join('')
    ||`<tr><td colspan="7" class="m">${S.length?'Nothing unusual in the latest update.':'Waiting for a second update to compare with.'}</td></tr>`;
  $('acount').textContent=al.length?`${al.length} item${al.length===1?'':'s'} moving unusually in the latest update`:'Checks every poe.ninja update against each item\'s usual hourly move and daily volume';
}

const rng=f=>f?`<span class="sub">${pct(f.lo,0)} to ${pct(f.hi,0)}</span>`:'';
function drawForecasts(){
  const tb=$('xtab')?.tBodies[0];if(!tb||!ML)return;
  if(!ML.forecast){tb.innerHTML='<tr><td colspan="8" class="m">Forecasts are not available right now.</td></tr>';$('xcount').textContent='';$('xmore').hidden=true;return}
  const q=$('xq').value.trim().toLowerCase(),cat=$('xcat').value,minv=+$('xminv').value||0,k=$('xsort').value;
  const key={up7:r=>r.m7,down7:r=>-r.m7,up3:r=>r.m3,vol:r=>r.vol}[k];
  const rows=fc.filter(r=>(!q||r.name.toLowerCase().includes(q))&&(!cat||r.cat===cat)&&(r.vol||0)>=minv&&Number.isFinite(key(r))).sort((a,b)=>key(b)-key(a));
  tb.innerHTML=rows.slice(0,shown).map(r=>`<tr>
    <td><div class="it">${icon(r.img,r.name,'i')}<span>${esc(r.name)}</span></div></td>
    <td class="m">${esc(r.cat)}</td>
    <td class="n"><span class="rate">${fmt(r.now)} ${div()}</span></td>
    <td class="n"><b class="${cls(r.m3)}">${pct(r.m3)}</b><br>${rng(r.a)}</td>
    <td class="n"><b class="${cls(r.m7)}">${pct(r.m7)}</b><br>${rng(r.b)}</td>
    <td class="n"><span class="rate">${r.b?fmt(r.b.price):'-'} ${div()}</span></td>
    <td class="n ${r.b?.n?cls(r.b.past):'m'}">${r.b?.n?pct(r.b.past):'-'}<br><span class="sub">${r.b?.n?`${r.b.n} league${r.b.n===1?'':'s'}`:'new item'}</span></td>
    <td class="n">${fmt(r.vol)}</td></tr>`).join('')||'<tr><td colspan="8" class="m">No items match these filters.</td></tr>';
  const F_=ML.forecast;
  $('xcount').textContent=`${rows.length} items · league day ${F_.league_day} · models retrained ${new Date(ML.t).toLocaleString([], {dateStyle:'medium',timeStyle:'short'})}`;
  $('xmore').hidden=rows.length<=shown;
}

function forecastNote(){
  const el=$('xnote'),F_=ML?.forecast;if(!el)return;
  if(!F_){el.textContent='Forecasts are not available right now.';return}
  // Test scores for items trading at least 20 div/day, like the default filter here
  const L=x=>x?.liquid||x,e=L(F_.eval?.[7]?.last_league),e3=L(F_.eval?.[3]?.last_league),c=L(F_.eval?.[3]?.this_league),lg=F_.eval?.[7]?.last_league?.league;
  const ret=x=>x==null?'-':Math.round(Math.expm1(x)*100)+'%';
  let s=`Machine-learning forecasts (gradient-boosted trees) trained on daily poe.ninja prices from ${esc(F_.leagues.join(', '))} and this league so far. They look at the league day, the recent trend, volume and volatility, how the price compares with past leagues on the same day, and what the item did next in those leagues. The bold number is the most likely change from today's price; the line under it is the range it should land in about 8 times out of 10.`;
  if(e)s+=` How well it tested on ${esc(lg)}, after training only on older leagues: over 7 days the typical miss was ${ret(e.mae.model)}, against ${ret(e.mae.no_change)} for assuming no change and ${ret(e.mae.past_leagues)} for copying what past leagues did. It got the direction of moves bigger than 5% right ${pp(e.direction.model)} of the time (copying past leagues: ${pp(e.direction.past_leagues)}), and the range held ${pp(e.coverage_10_90)} of the time.${e3?` Over 3 days the typical miss was ${ret(e3.mae.model)} (no change: ${ret(e3.mae.no_change)}), direction right ${pp(e3.direction.model)}.`:''}`;
  if(c)s+=` On the first days of this league, where the 3-day answer is already known, the typical miss was ${ret(c.mae.model)} (no change: ${ret(c.mae.no_change)}).`;
  s+=' Prices can still move for reasons no past data shows, like patches and new league mechanics, so treat these as odds, not promises.';
  el.innerHTML=s;
}

function fillCats(){
  const sel=$('xcat');if(!sel)return;
  const v=sel.value;
  sel.innerHTML='<option value="">All</option>'+[...new Set(fc.map(r=>r.cat))].sort().map(c=>`<option>${esc(c)}</option>`).join('');
  sel.value=[...sel.options].some(o=>o.value===v)?v:'';
}

// Each part draws on its own, so one failing can't blank the others.
function drawAll(){
  if(!window.poe2Data)return;     // prices not loaded yet; index.html sends 'poe2-built' when they are
  for(const f of [build,fillCats,drawAlerts,drawForecasts,forecastNote,survivalNote])try{f()}catch(e){console.error(e)}
}
function failed(){
  const msg='Predictions could not be loaded right now.';
  if($('acount'))$('acount').textContent=msg;
  if($('xcount'))$('xcount').textContent=msg;
  if($('fmlnote'))$('fmlnote').textContent='Next hour: '+msg;
  for(const [id,n] of [['atab',7],['xtab',8]]){const tb=$(id)?.tBodies[0];if(tb)tb.innerHTML=`<tr><td colspan="${n}" class="m">${msg}</td></tr>`}
}

for(const i of ['xq','xcat','xminv','xsort'])$(i)?.addEventListener('input',()=>{shown=PAGE;drawForecasts()});
$('xmore')?.addEventListener('click',()=>{shown+=PAGE;drawForecasts()});
document.addEventListener('poe2-built',()=>{if(ML)drawAll()});

async function load(){
  try{
    const res=await fetch('ml.json',{cache:'no-cache'});
    if(!res.ok)throw new Error(res.status);
    const m=await res.json();
    const fresh=!ML||m.t!==ML.t;ML=m;
    if(fresh){window.poe2Rebuild?.();drawAll()}
  }catch(e){if(!ML)failed()}
}
load();
setInterval(load,30*60e3); // the models retrain once a day
}
