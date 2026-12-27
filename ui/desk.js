const desk=$('.desk')
$('#projectToggle').onclick=()=>$('#folders').hidden=!$('#folders').hidden
$('#folder').onclick=()=>{
 if(!projects.length)return $('#add').click()
 project=projects.find(p=>p.name===get('project',''))||projects[0];openBox('project')
}
function refreshDesk(){
 const current=get('reading',{}),p=papers.find(x=>x.filename===current.file)||papers[0]
 if(p){
 const page=p.filename===current.file?Number(current.page)||1:1
 $('#read span').textContent=p.filename.replace(/\.pdf$/i,'')
 $('#read strong').textContent=p.title
 $('#read').title=p.title
 $('#read small').textContent='第 '+page+' 页 ↗'
 $('#read').onclick=()=>location.assign('reader.html?paper='+encodeURIComponent(p.filename)+'&page='+page)
 }
 const pr=projects.find(p=>p.name===get('project',''))||projects[0]
 if(pr){$('#folder strong').textContent=pr.name;$('#folder small').textContent=pr.files.length+' 篇文献'}
 let docs=[];try{docs=JSON.parse(localStorage.getItem('hengjian.studio21.docs.v1')||'[]')}catch{};if(!Array.isArray(docs))docs=[]
 let id=null;try{id=JSON.parse(localStorage.getItem('hengjian.studio21.active.v1')||'null')}catch{}
 const doc=docs.find(x=>x.id===id)||docs[0]
 if(doc?.title)$('#draft strong').textContent=doc.title
 desk.dataset.state=sessionStorage.getItem('hj3.activity')||'reading';desk.dataset.label=desk.dataset.state==='atlas'?'最近使用 · 引用星图':desk.dataset.state==='writing'?'最近使用 · 写作助手':''
}
refreshDesk()
dialog.addEventListener('close',refreshDesk)
function readingCenter(){if(location.hash==='#read'){location.replace('reading.html')}}
readingCenter();addEventListener('hashchange',readingCenter);function extraHash(){if(location.hash==='#search')openBox('all');if(location.hash==='#projects'){document.getElementById('folders').hidden=false;document.getElementById('projects').scrollIntoView({block:'nearest'})}else if(location.hash==='#notifications')document.getElementById('bell').click()};addEventListener('load',extraHash);addEventListener('hashchange',extraHash)
$('#bell').innerHTML='<svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.5"><path d="M3 18h18l-2-4V9a7 7 0 0 0-14 0v5ZM10 21q2 2 4 0"/></svg>'
$('#bell').onclick=()=>{openBox('all');results.replaceChildren();el('strong','研究提醒',results);const r=get('reading',{});if(r.file)link(results,'继续阅读 · '+r.file+' 第 '+r.page+' 页','reader.html?paper='+encodeURIComponent(r.file)+'&page='+r.page,'book');else el('small','暂无阅读记录',results);link(results,'查看今日推荐','discover.html','star')}
