// Investments: what rose last league from today's league day onward.
// Reads last-league.json (previous league's daily Divine prices by league day, see scripts/fetch-last-league.mjs)
// and data.json (current prices). Nothing here predicts the future: it replays last league's pattern.
{
const IMG='https://assets.poe.ninja/poe2/items/';
const DIV='stackablecurrency/currencymodvalues.webp';
const DAY=864e5,PAGE=50;
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=x=>x==null||!isFinite(x)?'-':x>=1000?Math.round(x).toLocaleString():x>=100?x.toFixed(0):x>=10?x.toFixed(1):x>=1?x.toFixed(2):x>=0.01?x.toFixed(3):x.toPrecision(2);
const pct=x=>x==null||!isFinite(x)?'-':(x>0?'+':'')+(x*100).toFixed(x>=10||x<=-10?0:1)+'%';
const cls=x=>x==null?'m':x>0?'up':x<0?'down':'';
// Current prices give poe.ninja paths (stackablecurrency/x.webp); last league's history gives /gen/image/... paths served by web.poecdn.com.
const src=p=>/^https?:/.test(p)?p:p.startsWith('/gen/')?'https://web.poecdn.com'+p:IMG+p;
const icon=(path,alt,c='s')=>path?`<img class="${c}" src="${esc(src(path))}" alt="${esc(alt)}" title="${esc(alt)}" loading="lazy">`:'';
const div=()=>icon(DIV,'Divine Orb');
const median=a=>{a=a.filter(x=>x!=null).sort((x,y)=>x-y);return a.length?a[Math.floor(a.length/2)]:null};

let L,now,rows=[],shown=PAGE,day=1;
// Smoothed value around a league day (median of the day before, the day and the day after), so one odd day doesn't decide it.
const at=(arr,d)=>d<1||d>arr.length?null:median([arr[d-2],arr[d-1],arr[d]]);

function leagueDay(){return Math.floor((Date.now()-Date.parse(L.start+'T00:00:00Z'))/DAY)+1}

function build(){
  day=leagueDay();
  const cur=new Map((now?.i||[]).map(([name,cat,value,vol,chg,ps,img])=>[name,{value,vol,chg,img}]));
  rows=[];
  for(const [name,cat,img,price,vol] of L.i){
    const c=cur.get(name);
    if(!c||!(c.value>0))continue;                    // only items you can buy in this league
    const base=at(price,day);
    if(!base)continue;
    const g=k=>{const p=at(price,day+k);return p?p/base-1:null};
    let peak=null,peakDay=null;
    for(let d=day+1;d<=Math.min(day+30,price.length);d++){const p=at(price,d);if(p&&(peak==null||p>peak)){peak=p;peakDay=d}}
    const prev7=at(price,day-7);
    rows.push({name,cat,img:c.img||img||null,now:c.value,nowVol:c.vol,nowChg:c.chg==null?null:c.chg/100,
      then:base,vol:at(vol,day),g7:g(7),g14:g(14),g30:g(30),
      peak:peak?peak/base-1:null,peakDay,past:prev7?base/prev7-1:null});
  }
}

function draw(){
  if(!L)return;
  const q=$('iq').value.trim().toLowerCase(),cat=$('icat').value,minv=+$('iminv').value||0,k=$('ih').value,same=$('isame').value;
  const list=rows.filter(r=>(!q||r.name.toLowerCase().includes(q))&&(!cat||r.cat===cat)&&(r.vol||0)>=minv&&r[k]!=null
      &&(!same||(r.past!=null&&r.nowChg!=null&&Math.sign(r.past)===Math.sign(r.nowChg))))
    .sort((a,b)=>b[k]-a[k]);
  const H={g7:7,g14:14,g30:30,peak:30}[k];
  $('itab').tBodies[0].innerHTML=list.slice(0,shown).map(r=>{
    const g=k==='peak'?r.peak:r[k];
    return `<tr>
    <td><div class="it">${icon(r.img,r.name,'i')}<span>${esc(r.name)}</span></div></td>
    <td class="m">${esc(r.cat)}</td>
    <td class="n"><span class="rate">${fmt(r.now)} ${div()}</span></td>
    <td class="n ${cls(r.g7)}">${pct(r.g7)}</td>
    <td class="n ${cls(r.g14)}">${pct(r.g14)}</td>
    <td class="n ${cls(r.g30)}">${pct(r.g30)}</td>
    <td class="n">${r.peak!=null&&r.peak>0?`<span class="up">${pct(r.peak)}</span> <span class="m">day ${r.peakDay}</span>`:'<span class="m">no rise</span>'}</td>
    <td class="n"><span class="rate">${g!=null?fmt(r.now*(1+g)):'-'} ${div()}</span></td>
    <td class="n"><span class="${cls(r.past)}">${pct(r.past)}</span> <span class="m">/</span> <span class="${cls(r.nowChg)}">${pct(r.nowChg)}</span></td>
    <td class="n">${fmt(r.vol)}</td></tr>`}).join('')||'<tr><td colspan="10" class="m">No items match these filters.</td></tr>';
  $('itarget').textContent=k==='peak'?'Price at peak':`Price in ${H}d`;
  $('icount').textContent=`League day ${day} of ${L.league} · ${list.length} items · pattern from ${L.prev}, day ${day} onward`;
  $('imore').hidden=list.length<=shown;
  const thenDate=new Date(Date.parse(L.prevStart+'T00:00:00Z')+(day-1)*DAY);
  const left=L.days-day;
  $('inote').innerHTML=`These are <b>not predictions</b>. Each % is how the item's Divine price moved in ${esc(L.prev)} from league day ${day} (${thenDate.toLocaleDateString([], {month:'short',day:'numeric'})}) to day ${day}+7, +14 and +30. `+
    `${left<30?`${esc(L.prev)} only lasted ${L.days} days, so later columns run out. `:''}`+
    `Prices are 3-day medians around each day. ${esc(L.league)} is the 1.0 launch with new items, more players and other drop rates, so patterns can break. `+
    `"Last 7d" compares how the item moved over the 7 days before day ${day} last league with its 7-day change now; "Same trend so far" keeps only items moving the same way in both. `+
    `Low volume items swing wildly, so keep the volume filter up and buy in small batches.`;
}

function fillCats(){
  const o=[...new Set(rows.map(r=>r.cat))].sort().map(c=>`<option>${esc(c)}</option>`).join('');
  $('icat').insertAdjacentHTML('beforeend',o);
}

async function load(first){
  try{
    const [l,d]=await Promise.all([first?fetch('last-league.json',{cache:'no-cache'}).then(r=>r.json()):L,fetch('data.json?'+Date.now(),{cache:'no-store'}).then(r=>r.json())]);
    L=l;now=d;build();if(first)fillCats();draw();
  }catch(e){if(first)$('icount').textContent='Could not load last league data.'}
}

for(const i of ['iq','icat','iminv','ih','isame'])$(i).addEventListener('input',()=>{shown=PAGE;draw()});
$('imore').addEventListener('click',()=>{shown+=PAGE;draw()});
document.querySelectorAll('#itab th[data-h]').forEach(th=>th.addEventListener('click',()=>{$('ih').value=th.dataset.h;shown=PAGE;draw()}));
load(true);
setInterval(()=>load(false),10*60e3);   // pick up new prices and roll over to the next league day
}
