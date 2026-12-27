'use strict';
const $=q=>document.querySelector(q);
if(new URLSearchParams(location.search).has('c')||new URLSearchParams(location.search).has('scope')||new URLSearchParams(location.search).has('sample'))location.replace('chat.html'+location.search+location.hash);
const glyphs={
home:'M2 11 12 2 22 11M5 9V22H10V15H14V22H19V9',
book:'M12 6Q7 2 2 5V20Q7 17 12 21Q17 17 22 20V5Q17 2 12 6V21',
study:'M2 8 12 3 22 8 12 13Z M2 12 12 17 22 12M2 16 12 21 22 16',
network:'M9 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0M2 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0M16 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0M10 8 6 15M14 8 18 15M8 18H16',
star:'M12 2 15 9 22 10 17 15 18 22 12 18 6 22 7 15 2 10 9 9Z',
write:'M12 4H4V21H20V13M10 14 19 5 22 8 13 17 9 18Z',
chart:'M2 21H23M4 18V12H7V18M11 18V7H14V18M18 18V2H21V18',
upload:'M12 16V3M6 9 12 3 18 9M3 14V21H21V14',
search:'M3 10a7 7 0 1 0 14 0a7 7 0 1 0-14 0M15 15 22 22',
moon:'M19 18A10 10 0 0 1 10 2A10 10 0 1 0 22 17Z',
settings:'M3 6H8M12 6H21M3 17H14M18 17H21M8 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M14 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
user:'M8 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0M3 21Q12 8 21 21',
folder:'M2 5H9L12 8H22V20H2Z',
clip:'M20 12 11 21A6 6 0 0 1 3 13L14 2A4 4 0 0 1 20 8L9 19A2 2 0 0 1 6 16L16 6',
brain:'M12 4C7 0 3 6 5 9C0 10 2 17 6 17C6 22 10 22 12 20C16 23 20 20 19 16C24 14 22 9 19 8C20 3 16 1 12 4V20M5 9L8 11M19 8L16 10',
send:'M2 3 22 12 2 21 6 12Z M6 12H22',
compass:'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M8 16 10 10 16 8 14 14Z'};
function icon(node,name){node.insertAdjacentHTML('afterbegin','<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.55"><path d="'+glyphs[name]+'"/></svg>')}
document.querySelectorAll('[data-icon]').forEach(e=>icon(e,e.dataset.icon));
function el(tag,label,parent){const e=document.createElement(tag);e.textContent=label;parent.append(e);return e}
function link(parent,label,url,key){const e=el('a',label,parent);e.href=url;icon(e,key);return e}
const pages=[['首页','index.html','home'],['文献库','library.html','book'],['阅读中心','reading.html','study'],['智能研读','chat.html','brain'],['引用图谱','atlas.html','network'],['论文推荐','discover.html','star'],['领域洞察','insight20/index.html','compass'],['写作助手','studio21/index.html','write'],['科研绘图','studio21/index.html#chart','chart'],['本地研读','local-study.html','brain'],['原版写作','writing.html','write'],['设置','settings.html','settings']];
function page(parent,[label,url,key]){
 if(url)return link(parent,label,url,key);
 const btn=el('button',label,parent);icon(btn,key);btn.onclick=()=>location.assign('reading.html');return btn
}
function get(key,fallback){try{return JSON.parse(localStorage.getItem('hj3.'+key))??fallback}catch{return fallback}}
function set(key,value){localStorage.setItem('hj3.'+key,JSON.stringify(value))}
document.getElementById('menu')?.addEventListener('click',()=>document.body.classList.toggle('hj-nav-open'));
document.body.classList.toggle('dark',get('dark',false));
$('#theme').onclick=()=>set('dark',document.body.classList.toggle('dark'));
const dialog=$('dialog'),input=$('dialog input'),results=$('#results');
let papers=[],mode='all',project='',selected=[];
const projects=get('projects',[]);
function syncProjects(){
 const latest=get('projects',[]);
 if(JSON.stringify(latest)===JSON.stringify(projects))return;
 projects.splice(0,projects.length,...latest);
 project=projects.find(p=>p.name===get('project',''))||projects[0]||'';
 renderFolders();document.getElementById('folders').hidden=!projects.length;
 if(typeof refreshDesk==='function')refreshDesk();
 if(dialog.open && (mode==='project'||mode==='edit'))dialog.close();
}
addEventListener('storage',e=>{if(e.key==='hj3.projects')syncProjects()});
addEventListener('pageshow',syncProjects);
if(projects.length){project=projects.find(p=>p.name===get('project',''))||projects[0];document.getElementById('folders').hidden=false}
function renderFolders(){
 $('#folders').replaceChildren();
 if(!projects.length)el('small','添加项目，归集论文', $('#folders'));
 projects.forEach(p=>{const btn=el('button','',$('#folders'));btn.title=p.name;el('span',p.name,btn);el('small',String(p.files.length),btn);btn.classList.toggle('picked',p===project);btn.onclick=()=>{project=p;set('project',p.name);renderFolders();openBox('project')}})
}
$('#add').onclick=()=>{const name=prompt('新建本机项目')?.trim();if(!name||projects.some(p=>p.name===name))return;project={name,files:[]};projects.push(project);set('project',name);$('#folders').hidden=false;set('projects',projects);renderFolders();openBox('edit')};
renderFolders();
const recent=get('reading',{}),reader=p=>'reader.html?paper='+encodeURIComponent(p.filename)+'&page='+(p.filename===recent.file?Number(recent.page)||1:1);
function render(){
 results.replaceChildren();const match=t=>t.toLowerCase().includes(input.value.trim().toLowerCase());
 if(mode==='all'){pages.filter(p=>match(p[0])).forEach(p=>page(results,p));projects.filter(p=>match(p.name)).forEach(p=>el('button',p.name,results).onclick=()=>{project=p;set('project',p.name);renderFolders();openBox('project')})}
 if(mode==='project'||mode==='edit')el('button',project.name+(mode==='edit'?' · 完成':' · 管理论文'),results).onclick=()=>openBox(mode==='edit'?'project':'edit');
 if(mode==='attach'){el('button','完成选择 · '+selected.length+' 篇',results).onclick=()=>dialog.close();link(results,'上传 PDF','library.html#p17UploadQueue','upload')}
 const list=papers.filter(p=>match(p.title+' '+p.filename)&&(mode!=='project'||project.files.includes(p.filename)));
 if(!list.length)el('small','暂无匹配论文，可前往文献库检查或上传。',results);
 for(const p of list){
  if(mode==='attach')el('button',(selected.includes(p.filename)?'✓ ':'')+p.title,results).onclick=()=>attach(p);
  else if(mode==='edit'){
   const included=project.files.includes(p.filename);
   el('button',(included?'✓ ':'＋ ')+p.title,results).onclick=()=>{project.files=included?project.files.filter(f=>f!==p.filename):project.files.concat(p.filename);set('projects',projects);renderFolders();render()}
  }else link(results,p.title,reader(p),'book')
 }
}
const scope=$('#scope');
function showChoice(){
 $('#attach').lastChild.textContent=selected.length?selected.length+' 篇':'材料';
 $('#attach').title=selected.join('、')||'添加材料';$('#attach').dataset.count=selected.length||''
}
function attach(p){
 if(scope.value==='单篇'){selected=[p.filename];dialog.close()}
 else if(selected.includes(p.filename))selected=selected.filter(f=>f!==p.filename);
 else if(selected.length<8)selected.push(p.filename);
 else return alert('最多选择 8 篇');
 showChoice();render()
}
scope.onchange=()=>{selected=[];showChoice();if(scope.value!=='全库')openBox('attach')};
function openBox(type){if(type==='attach')return HJ.pick({selected,max:scope.value==='单篇'?1:8,done:files=>{selected=files;showChoice()}});mode=type;input.value='';render();if(!dialog.open)dialog.showModal();input.focus()}
input.oninput=render;$('#search').onclick=()=>openBox('all');$('#closeBox').onclick=()=>dialog.close();
document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();openBox('all')}});
$('#attach').onclick=()=>{if(scope.value==='全库')scope.value='单篇';openBox('attach')};$('#read').onclick=()=>location.assign('reading.html');
async function json(path){const res=await fetch(path);if(!res.ok)throw Error(res.status);return res.json()}
json('/papers/files?meta=true').then(d=>{
 papers=(d.files||[]).map(p=>typeof p==='string'?{filename:p,title:p}:{...p,title:p.title||p.filename});
 if(dialog.open)render();
 const last=papers.find(p=>p.filename===recent.file),p=last||papers[0];if(!p)return;
 $('#read span').textContent=p.filename.replace(/\.pdf$/i,'');
 $('#read strong').textContent=p.title;$('#read small').textContent=last?'继续阅读 · 第 '+recent.page+' 页':'文献库 · 打开原文';
 $('#read').onclick=()=>location.assign(reader(p));window.refreshDesk?.()
}).catch(()=>$('#read small').textContent='文献库暂不可用');
setTimeout(()=>json('/recommend22/bootstrap?limit=12').then(d=>{
 $('#recs').replaceChildren();
 const items=(d.recommendations?.items||[]).filter(p=>!p.title_only);
 if(!items.length)link($('#recs'),'按论文或研究方向探索推荐','discover.html','star');
 for(const [i,p] of items.slice(0,3).entries())link($('#recs'),p.title||'查看推荐','discover.html#recommend-'+i,'star')
}) .catch(()=>{$('#recs').replaceChildren();link($('#recs'),'进入论文推荐查看可用来源','discover.html','star')}),700);
const model=$('#modelProfile'),deep=$('#deep');
HJ.once('/model-profiles').then(d=>{for(const p of d.profiles||[]){const o=Array.from(model.options).find(o=>o.value===p.id);if(o){o.disabled=!p.available;o.textContent=p.label||o.textContent}}
 deep.disabled=model.options[1].disabled;deep.title=deep.disabled?'当前环境未启用深度思考':'切换深度思考'
}).catch(()=>deep.disabled=true);
model.onchange=()=>deep.setAttribute('aria-pressed',model.value==='deep');
deep.onclick=()=>{model.value=model.value==='deep'?'default':'deep';model.onchange()};
$('form').onsubmit=e=>{e.preventDefault();const q=$('textarea').value.trim();if(!q)return;
 if(scope.value!=='全库'&&selected.length<(scope.value==='多篇'?2:1)){openBox('attach');return}
 sessionStorage.setItem('hj3.draft',JSON.stringify({q,autoSend:true,model:model.value,lead:document.getElementById('deepLead').value,files:UIContext.validateScope(({单篇:'single',多篇:'multiple',全库:'all'})[scope.value],selected)}));location.assign('chat.html?draft=1')};
window.addEventListener('pageshow',e=>{if(e.persisted)window.refreshDesk?.()});
