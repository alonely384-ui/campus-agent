// Public release replacement for reading.js. Load this file instead of reading.js.
(()=>{
const $=id=>document.getElementById(id);
function get(key,fallback){try{return JSON.parse(localStorage.getItem('hj3.'+key))??fallback}catch{return fallback}}
const add=(parent,tag,text='')=>{const el=document.createElement(tag);el.textContent=text;parent.append(el);return el};
let papers=[],groups=[],cards=false;
function publicUrl(p){return PublicReader.hasFile(p.filename)?HJ.read(p.filename):null}
function recordVisit(p){
 const previous=get('publicVisits',{});
 previous[p.filename]={time:Date.now()};
 try{localStorage.setItem('hj3.publicVisits',JSON.stringify(previous))}catch{}
 setTimeout(refresh,0);
}
function entry(parent,p,cover){
 const holder=add(parent,'div','','');holder.className='book-item';
 const a=add(holder,'a');a.className=cover?'book':'paper';a.title=p.filename;
 const url=publicUrl(p);
 if(url){a.href=url;a.setAttribute('aria-label',p.title+'，在站内阅读原文');a.addEventListener('click',()=>recordVisit(p));a.addEventListener('auxclick',e=>{if(e.button===1)recordVisit(p)})}
 else{a.setAttribute('aria-disabled','true');a.title='暂无公开原文链接'}
 HJ.bookButton(add(holder,'button'),p);
 let box=a;
 if(cover){box=add(a,'div')}
 else a.innerHTML=window.HJIcon('book');
 add(box,'strong',p.title);if(p.duplicate)add(box,'small',p.filename);if(p.favorite)add(box,'small','★ 已收藏');
 const m=p.mark;
 add(box,'small',url?(m?.page?'继续阅读 · 第 '+m.page+' 页':m?'已访问原文入口':'站内 PDF 阅读'):'暂无公开原文链接');
 
 if(!cover&&url)add(a,'span','阅读原文 ↗');
}
function render(){
 const q=$('findPaper').value.trim().toLowerCase(),group=groups.find(g=>g.name===$('group').value);
 const mode=location.hash.slice(1)||'all',books=HJ.shelf();
 const resolved=b=>papers.find(p=>b.filename?p.filename===b.filename:b.id&&p.arxiv_id&&b.id===p.arxiv_id);
 document.querySelectorAll('#bookTabs a').forEach(a=>a.classList.toggle('on',a.hash==='#'+mode));
 $('shelfTitle').textContent=mode==='shelf'?'我的书架':mode==='history'?'访问历史':'全部论文';
 const pending=mode==='shelf'&&!group?books.filter(b=>!resolved(b)&&b.title.toLowerCase().includes(q)):[];
 const list=papers.filter(p=>mode==='shelf'?books.some(b=>resolved(b)===p):mode==='history'?p.mark:true).filter(p=>(!group||group.files.includes(p.filename))&&[p.title,p.filename,p.authors].join(' ').toLowerCase().includes(q));
 const recent=list.filter(p=>p.mark).slice(0,3);
 $('resume').hidden=!recent.length||!!q||mode==='history';$('recentBooks').replaceChildren();
 if(!q)recent.forEach(p=>entry($('recentBooks'),p,true));
 if($('sort').value==='title')list.sort((a,b)=>a.title.localeCompare(b.title,'zh'));
 $('count').textContent=(list.length+pending.length)+' 篇';
 const root=$('papersList');root.replaceChildren();root.className=cards?'cards':'';
 for(const b of pending){
 const item=add(root,'div');item.className='hj-pending';add(item,'strong',b.title);add(item,'small',b.filename?'本地文件不可用':'待下载');
 if(/^https?:\/\//i.test(b.url)){const a=add(item,'a','来源 ↗');a.href=b.url;a.target='_blank';a.rel='noopener'}
 HJ.bookButton(add(item,'button'),b)
 }
 if(!list.length&&!pending.length)add(root,'p',mode==='shelf'&&!books.length?'在阅读器或论文推荐中点击「＋ 书架」，将论文放到这里。':mode==='history'&&!q&&!group?'打开公开论文后，这里将记录访问历史。':papers.length?'未找到论文，请调整关键词或项目。':'暂无公开论文。');
 list.forEach(p=>entry(root,p,cards));
}
function refresh(){
 const visits=get('publicVisits',{}),prev=$('group').value;
 groups=HJ.groups();HJ.fill($('group'),prev);
 $('group').value=groups.some(g=>g.name===prev)?prev:'';
 for(const p of papers)p.mark=get('progress.'+p.filename,null)||visits[p.filename]||null;
 papers.sort((a,b)=>(b.mark?.time||0)-(a.mark?.time||0));render()
}
document.querySelector('#resume h2').textContent='最近访问';
document.querySelector('#bookTabs a[href="#history"]').textContent='访问历史';
document.querySelector('#sort option[value="recent"]').textContent='最近访问';
const uploadLink=document.querySelector('.shelf .upload');
const uploadInput=document.createElement('input');uploadInput.type='file';uploadInput.accept='.pdf,application/pdf';uploadInput.hidden=true;uploadInput.id='importFileInput';
const uploadStatus=document.createElement('p');uploadStatus.setAttribute('role','status');uploadStatus.setAttribute('aria-live','polite');uploadLink.parentElement.after(uploadStatus);uploadLink.after(uploadInput);
uploadLink.textContent='＋ 上传 PDF';uploadLink.href='#upload';
uploadLink.onclick=e=>{e.preventDefault();if(window.hjLogin?.guest){uploadStatus.textContent='请使用注册账户登录后上传';return}if(uploadLink.getAttribute('aria-disabled')!=='true')uploadInput.click()};
uploadInput.onchange=async()=>{
 const file=uploadInput.files[0];if(!file)return;
 uploadLink.setAttribute('aria-disabled','true');uploadInput.disabled=true;uploadStatus.textContent='正在上传 PDF…';
 try{const result=await PublicReader.upload(file);uploadStatus.textContent='上传完成，正在打开阅读器…';
 const url=new URL('reader.html',location.href);url.search=new URLSearchParams({paper:result.id+'.pdf',document:result.id,title:result.filename||file.name,page:'1'});if(result.related?.length){
   uploadStatus.textContent='已单独保存，发现相近版本。';
   const open=document.createElement('a');open.href=url.href;open.textContent='打开本次上传的论文';
   uploadStatus.append(open);window.hjVersions(uploadStatus,result.id);
 }else location.assign(url.href)
 }catch(error){uploadStatus.textContent=error.message||'上传失败，请重试'}
 finally{uploadLink.removeAttribute('aria-disabled');uploadInput.disabled=false;uploadInput.value=''}
};
$('layout').onclick=()=>{cards=!cards;$('layout').textContent=cards?'列表视图':'卡片视图';render()};
$('findPaper').oninput=$('sort').onchange=$('group').onchange=render;
addEventListener('pageshow',e=>{if(e.persisted)refresh()});
addEventListener('storage',e=>{if(e.key?.startsWith('hj3.'))refresh()});
function layout(){cards=location.hash==='#shelf';$('layout').textContent=cards?'列表视图':'卡片视图';render()}
addEventListener('hashchange',layout);addEventListener('hj-change',e=>{if(e.detail==='hj3.books')render()});
Promise.all([HJ.init(),PublicReader.catalog()]).then(([files,publicFiles])=>{const byName=new Map(files.map(p=>[typeof p==='string'?p:p.filename,p]));for(const p of publicFiles)byName.set(p.filename,{...(byName.get(p.filename)||{}),...p});const d={files:[...byName.values()]};HJ.fill($('group'),HJ.context);layout();
 papers=d.files.map(p=>typeof p==='string'?{filename:p,title:p}:{...p,title:p.title||p.filename});
 const titles=new Map();for(const p of papers)titles.set(p.title,(titles.get(p.title)||0)+1);for(const p of papers)p.duplicate=titles.get(p.title)>1;refresh()
}).catch(()=>{$('papersList').textContent='文献库暂时不可用。';add($('papersList'),'button','重新加载').onclick=()=>location.reload()})
})();
