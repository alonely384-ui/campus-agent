(()=>{
'use strict';
const root=new URL('.',document.currentScript.src),base=root.pathname,route=location.pathname.slice(base.length)||'index.html';
const icon=window.HJIcon||(()=>''),query=s=>document.querySelector(s);
if(route==='chat.html'){
 document.body.classList.add('hj-chat');
 const scope=document.createElement('select');scope.id='chatScope';scope.ariaLabel='问答范围';scope.innerHTML='<option value="single">单篇</option><option value="multiple">多篇</option><option value="all">全库</option>';
 const pick=query('#pick');pick.before(scope);
 scope.onchange=()=>{
 if(scope.value==='all'){document.querySelectorAll('#pickList input:checked').forEach(e=>{e.checked=false;e.dispatchEvent(new Event('change'))});pick.open=false}
 else {pick.open=true}
 };
 const files=(typeof homeDraft!=='undefined'&&homeDraft?.files)||(()=>{try{return JSON.parse(localStorage.getItem('campus-agent-picks-v1')||'[]')}catch{return []}})();
 scope.value=(typeof joint!=='undefined'&&joint)||files.length>1?'multiple':files.length===1?'single':'all';
 const advanced=query('#chipSearch');if(advanced)query('#pick .pick-list')?.prepend(advanced);const attach=query('#pickFiles');attach.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M20 12 11 21A6 6 0 0 1 3 13L14 2A4 4 0 0 1 20 8L9 19A2 2 0 0 1 6 16L16 6"/></svg>';
 query('#send').innerHTML='<svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.6"><path d="M3 12h18M14 5l7 7-7 7"/></svg>';
}
if(route==='library.html'){
 const label=document.querySelector('.lib-title,h1');if(label)label.textContent='文献库';
}
const makeBadges=()=>{
 document.querySelectorAll('button').forEach(button=>{
 if(button.closest('.hj-model,.hj-header,.hj-links')||button.querySelector('.hj-provider-mark'))return;
 const text=button.textContent||'';
 const name=text.includes('DeepSeek')?'deepseek':text.includes('Gemini')?'gemini':null;
 if(name){const img=document.createElement('img');img.src=base+'assets/hengjian/'+name+'-color.svg';img.alt='';img.className='hj-provider-mark';button.prepend(img)}
 })
};
makeBadges();
})();
