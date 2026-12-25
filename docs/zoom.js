const viewer=document.createElement('dialog');
viewer.innerHTML='<button autofocus>Закрыть ×</button><img alt="">';
document.body.append(viewer);
viewer.onclick=e=>{if(e.target.tagName!=='IMG') viewer.close()};
for(const link of document.querySelectorAll('a[href$=".png"]')){
  link.addEventListener('click',e=>{
    if(e.ctrlKey||e.metaKey||e.shiftKey)return;
    e.preventDefault();
    const picture=viewer.querySelector('img');
    picture.src=link.href;
    picture.alt=link.querySelector('img')?.alt||'';
    viewer.showModal();
  });
}
