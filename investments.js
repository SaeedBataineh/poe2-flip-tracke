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

let P,now,base=[],shown=PAGE,day=1,target=null,maxDay=1;
// Smoothed value around a league day (median of the day before, the day and the day after), so one odd day doesn't decide it.
const at=(arr,d)=>!arr||d<1||d>arr.length?null:median([arr[d-2],arr[d-1],arr[d]]);
const dateOf=d=>new Date(Date.parse(P.start+'T00:00:00Z')+(d-1)*DAY);
const leagueDay=()=>Math.floor((Date.now()-Date.parse(P.start+'T00:00:00Z'))/DAY)+1;

// Items you can buy now, with each past league's price on today's league day.
function build(){
  day=leagueDay();
  const cur=new Map((now?.i||[]).map(([name,cat,value,vol,chg,ps,img])=>[name,{value,vol,chg,img}]));
  base=[];
  for(const [name,cat,img,series] of P.i){
    const c=cur.get(name);
    if(!c||!(c.value>0))continue;
    const then=series.map(s=>at(s,day));
    if(!then.some(Boolean))continue;
    const past=median(series.map((s,k)=>{const a=at(s,day-7);return a&&then[k]?then[k]/a-1:null}));
    base.push({name,cat,img:c.img||img||null,series,then,now:c.value,vol:c.vol,nowChg:c.chg==null?null:c.chg/100,past});
  }
  maxDay=Math.max(...P.leagues.map(l=>l.days));
  const sl=$('iday'),lo=Math.min(day+1,maxDay);
  sl.min=lo;sl.max=maxDay;
  if(target==null)target=Math.min(day+14,maxDay);
  target=Math.max(lo,Math.min(maxDay,target));sl.value=target;
  $('imin').textContent=`Day ${lo}`;$('imax').textContent=`Day ${maxDay}`;
  $('ihead').innerHTML=`<th>Item</th><th class="n">Price now</th>`+
    P.leagues.map(l=>`<th class="n" title="${esc(l.name)}, from ${esc(l.start)}, ${l.days} days">${esc(l.name)}</th>`).join('')+
    `<th class="n" data-h="typ">Typical</th><th class="n" data-h="rose">Rose in</th><th class="n" id="itarget">Price then</th>`+
    `<th class="n" title="Typical 7-day move before today's league day in past leagues / this league's last 7 days">Last 7d: past / now</th><th class="n" title="This league, div/day">Volume now</th>`;
  document.querySelectorAll('#ihead th[data-h]').forEach(th=>th.addEventListener('click',()=>{$('ih').value=th.dataset.h;shown=PAGE;draw()}));
}

function rowsFor(t){
  return base.map(r=>{
    const chg=r.series.map((s,k)=>{const p=at(s,t);return p&&r.then[k]?p/r.then[k]-1:null});
    const got=chg.filter(x=>x!=null);
    const up=got.filter(x=>x>0).length;
    return {...r,chg,n:got.length,up,rose:got.length?up/got.length+got.length*1e-3:null,
      typ:median(got),worst:got.length?Math.min(...got):null,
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
  $('ilbl').innerHTML=`<b>Day ${target}</b> · ${md(dateOf(target))} · ${n} day${n===1?'':'s'} from now (today is day ${day})`;
  $('itarget').textContent=`Price on day ${target}`;
  $('itab').tBodies[0].innerHTML=list.slice(0,shown).map(r=>`<tr>
    <td><div class="it">${icon(r.img,r.name,'i')}<span>${esc(r.name)}</span></div></td>
    <td class="n"><span class="rate">${fmt(r.now)} ${div()}</span></td>
    ${r.chg.map(x=>`<td class="n ${cls(x)}">${pct(x)}</td>`).join('')}
    <td class="n ${cls(r.typ)}"><b>${pct(r.typ)}</b></td>
    <td class="n ${r.n&&r.up===r.n?'up':''}">${r.n?`${r.up} of ${r.n}`:'-'}</td>
    <td class="n"><span class="rate">${r.typ!=null?fmt(r.now*(1+r.typ)):'-'} ${div()}</span></td>
    <td class="n"><span class="${cls(r.past)}">${pct(r.past)}</span> <span class="m">/</span> <span class="${cls(r.nowChg)}">${pct(r.nowChg)}</span></td>
    <td class="n">${fmt(r.vol)}</td></tr>`).join('')||`<tr><td colspan="${7+P.leagues.length}" class="m">No items match these filters.</td></tr>`;
  $('icount').textContent=`League day ${day} of ${P.league} · ${list.length} items · patterns from ${P.leagues.length} past leagues`;
  $('imore').hidden=list.length<=shown;
  const ls=P.leagues.map(l=>`${esc(l.name)} (${l.days} days from ${md(new Date(l.start+'T00:00:00Z'))})`).join(', ');
  $('inote').innerHTML=`These are <b>not predictions</b>. Each league column is how the item's Divine price moved in that league from league day ${day} to day ${target}. `+
    `"Typical" is the middle of those, "Rose in" counts the leagues where it went up, and "Price on day ${target}" applies the typical change to today's price. `+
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
    P=p;now=d;build();if(first)fillCats();draw();
  }catch(e){if(first)$('icount').textContent='Could not load past league data.'}
}

for(const i of ['iq','icat','iminv','ih','isame','iday'])$(i).addEventListener('input',()=>{shown=PAGE;draw()});
$('imore').addEventListener('click',()=>{shown+=PAGE;draw()});
load(true);
setInterval(()=>load(false),10*60e3);   // pick up new prices and roll over to the next league day
}
