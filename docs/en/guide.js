const platform=document.querySelector('#platform');
if(platform){
  function selectSystem(){
    const os=['#win','#mac'].includes(location.hash)?location.hash:
      /Win/.test(navigator.platform)?'#win':'#mac';
    for(const a of platform.querySelectorAll('a')){
      document.querySelector(a.hash).hidden=a.hash!==os;
      a.setAttribute('aria-current',String(a.hash===os));
    }
  }
  platform.onclick=e=>{
    if(!e.target.hash)return;
    e.preventDefault();
    history.pushState(null,'',e.target.hash);
    selectSystem();
  };
  window.addEventListener('popstate',selectSystem);
  selectSystem();
}
for(const list of document.querySelectorAll('ol')){
  const rows=[...list.children];
  if(rows.length<2)continue;
  const panel=document.createElement('div');
  panel.className='progress';
  panel.innerHTML='<div><b aria-live="polite"></b><button>All steps</button></div><progress></progress>';
  const controls=document.createElement('div');
  controls.className='controls';
  controls.innerHTML='<button>← Back</button><button>Next step →</button>';
  const [back,next]=controls.children;
  const toggle=panel.querySelector('button');
  const bar=panel.querySelector('progress');
  list.before(panel);
  list.after(controls);
  let index=0,all=false;
  function show(scroll=true){
    rows.forEach((row,i)=>{row.hidden=!all&&i!==index;row.style.counterSet='step '+(i+1)});
    panel.querySelector('b').textContent=all?'All steps · '+rows.length:'Step '+(index+1)+' from '+rows.length;
    bar.max=rows.length;
    bar.value=index+1;
    bar.hidden=all;
    controls.hidden=all;
    back.disabled=index===0;
    next.hidden=index===rows.length-1;
    toggle.textContent=all?'One at a time':'All steps';
    if(scroll)panel.scrollIntoView({block:'start'});
  }
  back.onclick=()=>{index--;show()};
  next.onclick=()=>{index++;show()};
  toggle.onclick=()=>{all=!all;show()};
  show(false);
}
if(location.hash==='#session'||location.hash==='#once'){
  window.addEventListener('load',()=>document.querySelector(location.hash)?.scrollIntoView());
}
const active=document.querySelector('nav [aria-current]');
if(active)active.parentElement.scrollLeft=active.offsetLeft-30;
