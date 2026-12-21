// Investments: what rose in past leagues from today's league day to the day you pick.
// Reads past-leagues.json (each past league's daily Divine prices by league day, see scripts/fetch-past-leagues.mjs)
// and data.json (current prices). Nothing here predicts the future: it replays past leagues' patterns.
{
const IMG='https://assets.poe.ninja/poe2/items/';
const DIV='stackablecurrency/currencymodvalues.webp';
const DAY=864e5,PAGE=50;
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=x=>x==null||!isFinite(x)?'-':x>=1000?Math.round(x).toLocaleString():x>=100?x.toFixed(0):x>=10?x.toFixed(1):x>=1?x.toFixed(2):x>=0.01?x.toFixed(3):x.toPrecision(2);
const pct=x=>x==null||!isFinite(x)?'-':(x>0?'+':'')+(x*100).toFixed(Math.abs(x)>=10?0:1)+'%';
const cls=x=>x==null?'m':x>0?'up':x<0?'down':'';
// Current prices give poe.ninja paths (stackablecurrency/x.webp); poe.ninja history gives /gen/image/... paths served by web.poecdn.com.
const src=p=>/^https?:/.test(p)?p:p.startsWith('/gen/')?'https://web.poecdn.com'+p:IMG+p;
const icon=(path,alt,c='s')=>path?`<img class="${c}" src="${esc(src(path))}" alt="${esc(alt)}" title="${esc(alt)}" loading="lazy">`:'';
const div=()=>icon(DIV,'Divine Orb');
const median=a=>{a=a.filter(x=>x!=null).sort((x,y)=>x-y);if(!a.length)return null;const m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2};
const md=t=>t.toLocaleDateString([], {weekday:'short',month:'short',day:'numeric',timeZone:'UTC'});

// Your My Budget currency (same inputs as the planner), valued in Divine at the exchange rates.
const num=id=>Math.max(0,+(document.getElementById(id)?.value)||0);
const wallet=()=>{const r=now?.r||{};return {divine:num('wd'),exalted:num('we'),chaos:num('wc'),div:num('wd')+(r.exalted?num('we')/r.exalted:0)+(r.chaos?num('wc')/r.chaos:0),share:+(document.getElementById('share')?.value)||0.1}};
const gfmt=g=>g>=1e6?(g/1e6).toFixed(1)+'M':g>=1e3?(g/1e3).toFixed(g>=1e4?0:1)+'k':String(Math.round(g));
let P,now,base=[],shown=PAGE,day=1,target=null,maxDay=1;
// Smoothed value around a league day (median of the day before, the day and the day after), so one odd day doesn't decide it.
const at=(arr,d)=>!arr||d<1||d>arr.length?null:median([arr[d-2],arr[d-1],arr[d]]);
const dateOf=d=>new Date(Date.parse(P.start+'T00:00:00Z')+(d-1)*DAY);
const leagueDay=()=>Math.floor((Date.now()-Date.parse(P.start+'T00:00:00Z'))/DAY)+1;

// Items you can buy now, with each past league's price on today's league day.
function build(){
  day=leagueDay();
  const cur=new Map((now?.i||[]).map(([name,cat,value,vol,chg,ps,img])=>[name,{value,vol,chg,img,ps}]));
  base=[];
  for(const [name,cat,img,series] of P.i){
    const c=cur.get(name);
    if(!c||!(c.value>0))continue;
    const then=series.map(s=>at(s,day));
    if(!then.some(Boolean))continue;
    const past=median(series.map((s,k)=>{const a=at(s,day-7);return a&&then[k]?then[k]/a-1:null}));
    base.push({name,cat,ps:c.ps||[],img:c.img||img||null,series,then,now:c.value,vol:c.vol,nowChg:c.chg==null?null:c.chg/100,past});
  }
  maxDay=Math.max(...P.leagues.map(l=>l.days));
  const sl=$('iday'),lo=Math.min(day+1,maxDay);
  sl.min=lo;sl.max=maxDay;
  if(target==null)target=Math.min(day+14,maxDay);
  target=Math.max(lo,Math.min(maxDay,target));sl.value=target;
  $('imin').textContent=`Day ${lo}`;$('imax').textContent=`Day ${maxDay}`;
  // Kept to 11 columns so the table fits the panel: related numbers share a cell, details go on a second line.
  $('ihead').innerHTML=`<th>Item</th><th class="n" id="itarget">Price now → then</th>`+
    P.leagues.map(l=>`<th class="n lg" title="${esc(l.name)}, from ${esc(l.start)}, ${l.days} days">${esc(l.name)}</th>`).join('')+
    `<th class="n" data-h="typ" title="Middle of the league changes, and how many leagues it rose in">Typical</th>`+
    `<th class="n" title="Whole items your My Budget buys now, capped at your share of an hour's volume">My budget buys</th><th class="n" data-h="profit" id="iworth">Profit</th>`+
    `<th class="n" title="Typical 7-day move before today's league day in past leagues / this league's last 7 days">Last 7d<br>past / now</th><th class="n" title="poe.ninja volume this league: Divine traded per hour, averaged over the last 6 hours">Volume /h</th>`;
  document.querySelectorAll('#ihead th[data-h]').forEach(th=>th.addEventListener('click',()=>{$('ih').value=th.dataset.h;shown=PAGE;draw()}));
}

// The best order your budget can place, by the exchange's whole-number rules (same as Flips):
// Divine and Chaos orders are "1 for N items" or "N for 1 item", Exalted takes any whole-number ratio,
// and gems are bought one copy per order. Each currency only spends what you hold of it,
// and you buy at most your chosen share of an hour's volume (poe.ninja's 6-hour average).
const KEY={d:'divine',e:'exalted',c:'chaos'};
function order(r,W,typ){
  const Lt=window.poe2Lots,R={divine:1,...(now?.r||{})};
  if(!Lt||!(r.now>0))return null;
  let best=null;
  for(const [k,rate,pv] of r.ps){
    const cur=KEY[k];
    if(!cur||!(rate>0)||(pv||0)<Lt.MINLEG||!(W[cur]>0))continue;
    const maxItems=W.share*pv/r.now;             // your share of this pair's own hourly volume, not the item's total
    const L=(Lt.UNIT.has(r.cat)?Lt.unitLot:cur==='exalted'?Lt.lot:Lt.divLot)(rate,'buy');
    if(!L)continue;
    const n=Math.floor(Math.min(W[cur]/L.x,maxItems/L.y));
    if(n<1)continue;
    const o={cur,x:L.x,y:L.y,n,qty:n*L.y,pay:n*L.x,cost:n*L.x/R[cur]};
    const gain=o.qty*r.now*(1+(typ??0))-o.cost;
    if(!best||gain>best.gain)best={...o,gain};   // the order that gains the most if the typical change holds
  }
  return best;
}
const CURI={divine:'stackablecurrency/currencymodvalues.webp',exalted:'stackablecurrency/currencyaddmodtorare.webp',chaos:'stackablecurrency/currencyrerollrare.webp'};
const CURN={divine:'Divine Orb',exalted:'Exalted Orb',chaos:'Chaos Orb'};

function rowsFor(t){
  return base.map(r=>{
    const chg=r.series.map((s,k)=>{const p=at(s,t);return p&&r.then[k]?p/r.then[k]-1:null});
    const got=chg.filter(x=>x!=null);
    const up=got.filter(x=>x>0).length;
    // How many you can buy now with your budget: whole items, at most your share of an hour's volume.
    const W=wallet(),typ=median(got);
    const o=order(r,W,typ),qty=o?o.qty:0;
    const cost=o?o.cost:0,worth=typ!=null&&o?qty*r.now*(1+typ):null,g=window.poe2GoldOf?.(r.name);
    return {...r,chg,n:got.length,up,o,qty,cost,worth,gold:g?qty*g:null,profit:qty>0&&worth!=null?worth-cost:null,rose:got.length?up/got.length+got.length*1e-3:null,
      typ,worst:got.length?Math.min(...got):null,
      // Recommended: rose in every league with data; more leagues first, then the best worst-case league.
      rec:got.length>=2&&up===got.length?got.length+Math.atan(Math.min(...got))/Math.PI:null};
  });
}

function draw(){
  if(!P)return;
  target=+$('iday').value;
  const q=$('iq').value.trim().toLowerCase(),cat=$('icat').value,minv=+$('iminv').value||0,k=$('ih').value,same=$('isame').value;
  const list=rowsFor(target).filter(r=>(!q||r.name.toLowerCase().includes(q))&&(!cat||r.cat===cat)&&(r.vol||0)>=minv&&r[k]!=null
      &&(!same||(r.past!=null&&r.nowChg!=null&&Math.sign(r.past)===Math.sign(r.nowChg))))
    .sort((a,b)=>b[k]-a[k]||(b.typ??-9)-(a.typ??-9));
  const n=target-day;
  if(n<1){                                       // the league has run longer than any past league we have data for
    $('ilbl').innerHTML=`Today is day ${day}. Past leagues only have data up to day ${maxDay}, so there is nothing to compare against.`;
    $('itab').tBodies[0].innerHTML='';$('icount').textContent='';$('imore').hidden=true;return;
  }
  $('ilbl').innerHTML=`<b>Day ${target}</b> · ${md(dateOf(target))} · ${n} day${n===1?'':'s'} from now (today is day ${day})`;
  $('itarget').innerHTML=`Price now<br>→ day ${target}`;$('iworth').innerHTML=`Profit<br>by day ${target}`;
  const W=wallet();
  $('ibudget').innerHTML=W.div>0?`Your budget: <b>${fmt(W.div)}</b> ${div()} (from My Budget), buying at most ${Math.round(W.share*100)}% of an item's hourly volume.`:`Enter your currency in <a href="#plan">My Budget</a> to see how many you can buy and the profit.`;
  $('itab').tBodies[0].innerHTML=list.slice(0,shown).map(r=>`<tr>
    <td><div class="it">${icon(r.img,r.name,'i')}<span>${esc(r.name)}</span></div></td>
    <td class="n"><span class="rate">${fmt(r.now)} ${div()}</span><br><span class="sub">→ ${r.typ!=null?fmt(r.now*(1+r.typ)):'-'}</span></td>
    ${r.chg.map(x=>`<td class="n ${cls(x)}">${pct(x)}</td>`).join('')}
    <td class="n"><b class="${cls(r.typ)}">${pct(r.typ)}</b><br><span class="sub ${r.n&&r.up===r.n?'up':''}">${r.n?`rose ${r.up} of ${r.n}`:'-'}</span></td>
    <td class="n">${r.o?`<b>${r.qty.toLocaleString()}</b> for <b>${r.o.pay.toLocaleString()}</b> ${icon(CURI[r.o.cur],CURN[r.o.cur])}<br><span class="sub">order ${r.o.x} ${icon(CURI[r.o.cur],CURN[r.o.cur])} : ${r.o.y} × ${r.o.n}${r.gold?` · gold ${gfmt(r.gold)}`:''}</span>`:'<span class="m">-</span>'}</td>
    <td class="n">${r.profit!=null?`<b class="${cls(r.profit)}">${r.profit>0?'+':r.profit<0?'-':''}${fmt(Math.abs(r.profit))}</b> ${div()}<br><span class="sub">worth ${fmt(r.worth)}</span>`:'-'}</td>
    <td class="n"><span class="${cls(r.past)}">${pct(r.past)}</span><br><span class="${cls(r.nowChg)}">${pct(r.nowChg)}</span></td>
    <td class="n">${fmt(r.vol)}</td></tr>`).join('')||`<tr><td colspan="${7+P.leagues.length}" class="m">No items match these filters.</td></tr>`;
  $('icount').textContent=`League day ${day} of ${P.league} · ${list.length} items · patterns from ${P.leagues.length} past leagues`;
  $('imore').hidden=list.length<=shown;
  const ls=P.leagues.map(l=>`${esc(l.name)} (${l.days} days from ${md(new Date(l.start+'T00:00:00Z'))})`).join(', ');
  $('inote').innerHTML=`These are <b>not predictions</b>. Each league column is how the item's Divine price moved in that league from league day ${day} to day ${target}. `+
    `"Typical" is the middle of those, "rose X of Y" counts the leagues where it went up, and the arrow under today's price applies the typical change to it. "My budget buys" is the best order your My Budget currency can place: whole numbers only, Divine and Chaos as 1 for N or N for 1, any ratio for Exalted, one gem per order, spending only the currency you hold of that kind and not more than your chosen share of an hour's volume. The order line is the ratio to enter and how many times, and "Profit" is what that stack gains (and is worth) if the typical change holds, before gold fees. `+
    `"Recommended" keeps items that rose in every league with data (at least 2) and ranks them by their worst league after putting items seen in more leagues first, so one lucky league can't carry an item. `+
    `Leagues with data: ${ls}. poe.ninja has no exchange history for 0.1 and 0.2. A dash means the item didn't exist or barely traded then. `+
    `Prices are 3-day medians around each day. ${esc(P.league)} is the 1.0 launch with new items, more players and other drop rates, so patterns can break. Buy in small batches.`;
}

function fillCats(){
  const o=[...new Set(base.map(r=>r.cat))].sort().map(c=>`<option>${esc(c)}</option>`).join('');
  $('icat').insertAdjacentHTML('beforeend',o);
}

async function load(first){
  try{
    const [p,d]=await Promise.all([first?fetch('past-leagues.json',{cache:'no-cache'}).then(r=>r.json()):P,fetch('data.json?'+Date.now(),{cache:'no-store'}).then(r=>r.json())]);
    P=p;now=d;build();if(!catsDone){fillCats();catsDone=true}draw();
  }catch(e){if(!P)$('icount').textContent='Could not load past league data. Retrying.'}
}
let catsDone=false;

for(const i of ['iq','icat','iminv','ih','isame','iday'])$(i).addEventListener('input',()=>{shown=PAGE;draw()});
$('imore').addEventListener('click',()=>{shown+=PAGE;draw()});
for(const i of ['wd','we','wc','share'])document.getElementById(i)?.addEventListener('input',()=>draw());
load(true);
setInterval(()=>load(!P),10*60e3);      // roll over to the next league day, or retry a failed first load
setInterval(()=>{if(!P)load(true)},60e3);
window.addEventListener('poe2-data',e=>{if(P){now=e.detail;build();draw()}});   // new prices from the page's own check
}
