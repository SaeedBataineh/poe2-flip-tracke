// Best time of day: when each item is usually cheapest and dearest, in the viewer's own time zone.
// Reads hours.json (see scripts/fetch-hours.mjs): per item, how far its Divine price usually sits from its
// 24-hour average in each UTC hour, built from GGG's hourly Currency Exchange history.
{
const IMG='https://assets.poe.ninja/poe2/items/';
const PAGE=50;
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=x=>x==null||!isFinite(x)?'-':x>=1000?Math.round(x).toLocaleString():x>=100?x.toFixed(0):x>=10?x.toFixed(1):x>=1?x.toFixed(2):x>=0.01?x.toFixed(3):x.toPrecision(2);
const pct=x=>x==null||!isFinite(x)?'-':(x>0?'+':'')+(x*100).toFixed(1)+'%';
const icon=(path,alt)=>path?`<img class="i" src="${esc(/^https?:/.test(path)?path:IMG+path)}" alt="${esc(alt)}" title="${esc(alt)}" loading="lazy">`:'';
const OFF=-new Date().getTimezoneOffset()/60;                 // viewer's offset from UTC, in hours
const TZ=Intl.DateTimeFormat().resolvedOptions().timeZone||'your time';
const hh=h=>`${String(h).padStart(2,'0')}:00`;
const local=u=>((Math.round(u+OFF)%24)+24)%24;                 // UTC hour -> local hour

let H,imgs=new Map(),vols=new Map(),rows=[],shown=PAGE;

function build(){
  rows=H.i.filter(r=>vols.has(r[0])).map(([name,dev,n])=>{
    const loc=Array(24).fill(null);dev.forEach((d,u)=>{loc[local(u)]=d});
    let lo=null,hi=null;
    loc.forEach((d,h)=>{if(d==null)return;if(lo==null||d<loc[lo])lo=h;if(hi==null||d>loc[hi])hi=h});
    return {name,loc,lo,hi,swing:lo!=null?loc[hi]-loc[lo]:null,days:Math.min(...n),vol:vols.get(name),img:imgs.get(name)};
  });
}

// One cell per local hour: green when the item is usually cheaper than its daily average, red when dearer.
function strip(loc,mark){
  const m=Math.max(0.01,...loc.map(d=>Math.abs(d||0)));
  return `<div class="hrs">${loc.map((d,h)=>{
    const a=d==null?0:Math.min(1,Math.abs(d)/m)*0.85+0.1;
    const c=d==null?'transparent':d<0?`rgba(74,222,128,${a.toFixed(2)})`:`rgba(248,113,113,${a.toFixed(2)})`;
    return `<i style="background:${c}" class="${mark&&h===new Date().getHours()?'now':''}" title="${hh(h)} ${d==null?'no data':pct(d)+' vs daily average'}"></i>`}).join('')}</div>`;
}

function draw(){
  if(!H)return;
  const q=$('tq').value.trim().toLowerCase(),minv=+$('tminv').value||0,k=$('tsort').value;
  const list=rows.filter(r=>(!q||r.name.toLowerCase().includes(q))&&(r.vol||0)>=minv&&r.swing!=null).sort((a,b)=>b[k]-a[k]);
  $('ttab').tBodies[0].innerHTML=list.slice(0,shown).map(r=>`<tr>
    <td><div class="it">${icon(r.img,r.name)}<span>${esc(r.name)}</span></div></td>
    <td class="n"><b class="up">${hh(r.lo)}</b> <span class="m">${pct(r.loc[r.lo])}</span></td>
    <td class="n"><b class="down">${hh(r.hi)}</b> <span class="m">${pct(r.loc[r.hi])}</span></td>
    <td class="n">${pct(r.swing)}</td>
    <td>${strip(r.loc,true)}</td>
    <td class="n">${r.days}</td>
    <td class="n">${fmt(r.vol)}</td></tr>`).join('')||'<tr><td colspan="7" class="m">No items match these filters.</td></tr>';
  $('tmore').hidden=list.length<=shown;
  $('tcount').textContent=`${list.length} items · hours in ${TZ} · from ${Math.round(H.days)} days of hourly trades`;
  // The whole market: share of each day's trading that happens in each local hour.
  const act=Array(24).fill(0);H.act.forEach((v,u)=>{act[local(u)]+=v||0});
  const top=Math.max(...act)||1,busy=act.indexOf(Math.max(...act)),quiet=act.indexOf(Math.min(...act));
  $('tact').innerHTML=`<div class="actbar">${act.map((v,h)=>`<i title="${hh(h)}: ${(v*100).toFixed(1)}% of the day's trading" style="height:${Math.max(4,v/top*100).toFixed(0)}%"></i>`).join('')}</div>
    <div class="acthr">${act.map((v,h)=>`<span>${h%3?'':hh(h).slice(0,2)}</span>`).join('')}</div>
    <div class="sub">Market activity by hour (${esc(TZ)}): busiest around <b>${hh(busy)}</b>, quietest around <b>${hh(quiet)}</b>.</div>`;
}

async function load(){
  try{
    const [h,d]=await Promise.all([fetch('hours.json',{cache:'no-cache'}).then(r=>r.json()),fetch('data.json',{cache:'no-cache'}).then(r=>r.json())]);
    H=h;imgs=new Map(d.i.map(r=>[r[0],r[6]]));vols=new Map(d.i.map(r=>[r[0],r[3]]));build();draw();
  }catch(e){$('tcount').textContent='Could not load time-of-day data.'}
}
for(const i of ['tq','tminv','tsort'])$(i).addEventListener('input',()=>{shown=PAGE;draw()});
$('tmore').addEventListener('click',()=>{shown+=PAGE;draw()});
load();
setInterval(()=>{if(!H)load()},60e3);   // retry a failed first load
}
