// Number boxes (input.num) take shorthand: typing 100k turns into 100000, 1.5m into 1500000, and 1kk into 1000000.
// The box always ends up holding a plain number, so everything that reads or saves its value needs no parsing.
// They are text boxes because a type=number box refuses letters. Runs in the capture phase, before the page's own handlers.
(()=>{
  const MULT={k:1e3,m:1e6,b:1e9};
  const clean=raw=>{
    let out='';
    for(const ch of raw.toLowerCase()){
      if(ch>='0'&&ch<='9')out+=ch;
      else if(ch==='.'&&!out.includes('.'))out+=out?'.':'0.';
      else if(MULT[ch]&&out)out=String(Math.round(+out*MULT[ch]*1e6)/1e6);   // rounding drops float noise, as in 1.1m
    }
    return out;
  };
  const box=e=>e.target.matches?.('input.num')?e.target:null;
  const set=(el,v)=>{el.value=v;el.dataset.set='1'};
  // Browsers skip the change event when a script wrote the last value, so send it ourselves.
  const commit=el=>{if(el.dataset.set){delete el.dataset.set;el.dispatchEvent(new Event('change',{bubbles:true}))}};
  document.addEventListener('input',e=>{
    const el=box(e);if(!el||e.isComposing)return;
    const v=clean(el.value);if(v===el.value)return;
    const at=clean(el.value.slice(0,el.selectionStart)).length,end=el.selectionStart===el.value.length;
    set(el,v);const p=end?v.length:Math.min(at,v.length);el.setSelectionRange(p,p);
  },true);
  document.addEventListener('change',e=>{const el=box(e);if(el)delete el.dataset.set},true);
  document.addEventListener('focusout',e=>{const el=box(e);if(el)commit(el)});
  document.addEventListener('keydown',e=>{
    const el=box(e);if(!el)return;
    if(e.key==='Enter')return commit(el);
    if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;   // arrow keys step the value, as in a number box
    e.preventDefault();
    const step=+el.dataset.step||1,n=(+el.value||0)+(e.key==='ArrowUp'?step:-step);
    set(el,String(Math.round(Math.min(+el.dataset.max||Infinity,Math.max(+el.dataset.min||0,n))*1e6)/1e6));
    el.dispatchEvent(new Event('input',{bubbles:true}));
  });
})();
