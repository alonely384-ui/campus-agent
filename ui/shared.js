window.HJ=(()=>{
'use strict';
const base=new URL('.',document.currentScript.src).pathname,route=location.pathname.slice(base.length)||'index.html';
const get=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))??d}catch{return d}};
const store=(k,v)=>{localStorage.setItem(k,JSON.stringify(v));dispatchEvent(new CustomEvent('hj-change',{detail:k}))};
const add=(box,tag,text='',cls='')=>{const n=document.createElement(tag);n.className=cls;n.textContent=text;box.append(n);return n};
const $=s=>document.querySelector(s);
const load=async url=>{const r=await fetch(url);if(!r.ok)throw Error(r.status);return r.json()};
// Share in-flight requests within this page. No persistent copies of user data.
const requests=new Map();
function once(url){
 if(!requests.has(url))requests.set(url,load(url).catch(e=>{requests.delete(url);throw e}));
 return requests.get(url)
}
const context=new URLSearchParams(location.search).get('range')||'';
let graphNodes=[],files=[],topics=[],records=[],pending,tipTimer;
function groupGraph(allRecords){
 const saved={N:allRecords.map(n=>[n.title||''])};
     const sets = new Map();
    allRecords.forEach((n, i) => {
      let key = n.isolated ? "isolated" : (n.atlas_cluster ?? n.community);
      if (!sets.has(key)) sets.set(key, []);
      sets.get(key).push(i);
    });
    let active = [...sets]
      .filter(([key]) => key !== "isolated")
      .map(([, ids]) => ids)
      .sort((a, b) => b.length - a.length);
    saved.groups = [
      active[0] || [],
      active[1] || [],
      active.slice(2).flat(),
      sets.get("isolated") || [],
      [],
    ];
    saved.titles = saved.groups.slice(0, 3).map((ids, i) => {
      let words = new Map();
      for (let j of ids)
        for (let w of new Set(
          (saved.N[j][0].toLowerCase().match(/[a-z]{4,}/g) || []).filter(
            (w) =>
              ![
                "from",
                "with",
                "that",
                "using",
                "model",
                "models",
                "language",
                "learning",
                "into",
                "through",
                "technical",
                "report",
              ].includes(w),
          ),
        ))
          words.set(w, (words.get(w) || 0) + 1);
      const corpus = ids.map((j) => saved.N[j][0]).join(" ");
      const facets = [
        [/vision|image|visual|speech/i, "多模态"],
        [/alignment|preference|instructions|reasoning/i, "推理与对齐"],
        [/scaling|pre.train|transfer learning/i, "预训练与规模扩展"],
        [/efficient|memory|optimization/i, "效率优化"],
        [/transformer|attention/i, "注意力机制"],
        [/code |coding/i, "代码生成"],
      ];
      const keywords = facets
        .filter(([re]) => re.test(corpus))
        .sort(
          ([a], [b]) =>
            ids.filter((j) => b.test(saved.N[j][0])).length -
            ids.filter((j) => a.test(saved.N[j][0])).length,
        )
        .slice(0, 2)
        .map(([, v]) => v);
      if (i === 2 && active.length > 3) return "其他引用群组";
      if (keywords.length) return keywords.join(" · ");
      return (
        [...words]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([w]) => w)
          .join(" · ") || "引用群组"
      );
    });

 return saved
}
function groups(){return [...topics,...get('hj3.projects',[]).map(p=>({...p,kind:'我的项目'}))]}
function fill(sel,prev=sel.value){
 sel.replaceChildren(new Option('全部项目',''));
 let section;
 for(const g of groups()){
 if(section?.label!==g.kind){section=add(sel,'optgroup');section.label=g.kind}
 section.append(new Option(g.label||g.name,g.name))
 }
 sel.value=prev;if(sel.selectedIndex<0)sel.selectedIndex=0
}
function init(){
 return pending??=Promise.allSettled([once('/papers/files?meta=true'),once('/graph'),route==='discover.html'?once('/papers'):null,once('/papers/library')]).then(([m,g,p,lib])=>{
 records=p.value?.papers||[];
 files=(m.value?.files||records).map(f=>typeof f==='string'?{filename:f,title:f}:f);
 const meta=new Map((lib.value?.papers||[]).map(r=>[r.filename,r]));
 for(const f of files){const r=meta.get(f.filename);if(r){f.favorite=r.favorite;f.authors=r.authors;f.version=r.version_label;f.paper_id=r.paper_id}}
 graphNodes=g.value?.nodes||[];const nodes=graphNodes,data=groupGraph(nodes);
 const known=new Set(files.map(f=>f.filename));
 topics=data.groups.slice(0,3).map((ids,i)=>({kind:'星图主题',label:data.titles[i],name:'星图 · '+(i+1)+' '+data.titles[i],files:[...new Set(ids.flatMap(j=>nodes[j].copies||[]))].filter(f=>known.has(f))})).filter(t=>t.files.length);
 const by=new Map();
 for(const f of files){const r=records.find(r=>r.filename===f.filename);const cat=f.theme||f.category||r?.bucket||'待分类';if(topics.some(t=>t.label===cat&&t.files.includes(f.filename)))continue;if(!by.has(cat))by.set(cat,[]);by.get(cat).push(f.filename)}
 for(const [label,list] of by)topics.push({kind:'完整分类',name:'分类 · '+label,label,files:list});
 const before=shelf();let changed=false;
 const next=before.map(b=>{if(b.filename||!b.id)return b;const f=files.find(p=>p.arxiv_id&&p.arxiv_id===b.id);if(!f)return b;changed=true;return {...b,filename:f.filename,title:f.title}});
 if(changed)store('hj3.books',[...new Map(next.map(b=>[key(b),b])).values()]);
 dispatchEvent(new Event('hj-ready'));return files
 })
}
function range(name){return groups().find(g=>g.name===name)}
function selector(anchor,callback){
 const s=document.createElement('select');s.className='hj-range';s.ariaLabel='研究范围';anchor.before(s);
 function refresh(name){fill(s,name);callback(range(s.value),s.value)}
 s.onchange=()=>callback(range(s.value),s.value);
 init().then(()=>refresh(context));addEventListener('storage',e=>{if(e.key==='hj3.projects')refresh(s.value)});
 return s
}
function notice(message,action,fn){
 let box=$('.hj-notice')||add(document.body,'div','','hj-notice');box.setAttribute('role','status');box.textContent=message;
 if(action)add(box,'button',action).onclick=fn;
 clearTimeout(tipTimer);tipTimer=setTimeout(()=>box.remove(),4600)
}
const shelf=()=>get('hj3.books',[]);
const key=p=>p.filename||p.id||p.url||p.title;
function saveBooks(items,remove=false){
 items=items.map(p=>files.find(f=>p.filename&&f.filename===p.filename)||p);const list=shelf().filter(b=>!items.some(p=>key(p)===key(b)));
 if(!remove)for(const p of items){if(!key(p))continue;list.unshift({filename:p.filename,title:p.title||p.filename,id:p.id,url:p.url,time:Date.now()})}
 store('hj3.books',list);event((remove?'移出书架':'加入书架')+' · '+items.length+' 篇');notice(remove?'已移出书架':'已加入书架','查看书架',()=>location.assign(base+'reading.html#shelf'))
}
function bookButton(b,p){
 b.type='button';b.classList.add('hj-book-btn');b.dataset.book=key(p);
 b.onclick=e=>{e.preventDefault();e.stopPropagation();saveBooks([p],shelf().some(i=>key(i)===key(p)))};
 refreshButton(b);return b
}
function refreshButton(b){const on=shelf().some(i=>key(i)===b.dataset.book);b.textContent=on?'已在书架':'＋ 书架';b.ariaPressed=String(on);b.title=on?'移出书架':'加入书架'}
const sync=()=>document.querySelectorAll('[data-book]').forEach(refreshButton);
addEventListener('hj-change',sync);addEventListener('pageshow',sync);addEventListener('storage',sync);
function paper(f){return files.find(p=>p.filename===f)||{filename:f,title:f}}
function read(f){const last=get('hj3.reading',{});return base+'reader.html?'+new URLSearchParams({paper:f,page:get('hj3.progress.'+f,null)?.page||(last.file===f?last.page:1)||1})}
function href(page,name){return base+page+(name?'?range='+encodeURIComponent(name):'')}
function panel(btn){
 const box=add(document.body,'div','','hj-pop');box.hidden=true;
 function position(){const r=btn.getBoundingClientRect();box.style.top=r.bottom+8+'px';box.style.width=Math.min(innerWidth-24,Math.max(360,r.width))+'px';box.style.right=Math.max(12,Math.min(innerWidth-box.offsetWidth-12,innerWidth-r.right))+'px'}
 const hide=()=>box.hidden=true;
 document.addEventListener('pointerdown',e=>{if(!box.contains(e.target)&&!btn.contains(e.target))hide()},true);
 document.addEventListener('keydown',e=>{if(e.key==='Escape')hide()});
 addEventListener('resize',position);addEventListener('scroll',()=>{if(!box.hidden)position()},true);
 return {box,show(){document.querySelectorAll('.hj-pop').forEach(n=>n.hidden=true);box.hidden=false;position()}}
}
function search(){
 const btn=$('.hj-header .hj-search,.hj-header #search');if(!btn)return;
 const field=document.createElement('label');field.className='hj-search hj-field';field.innerHTML=HJIcon('search');btn.replaceWith(field);
 const input=add(field,'input');input.placeholder='搜索论文、作者、关键词…';input.type='search';input.ariaLabel='全局搜索';
 const {box,show}=panel(field);
 function render(){
 box.replaceChildren();const q=input.value.trim().toLowerCase();
 const section=(name,rows)=>{if(!rows.length)return;add(box,'small',name);for(const [t,url] of rows.slice(0,6)){const a=add(box,'a',t);a.href=url;a.onclick=()=>{if(q)store('hj3.searches',[...new Set([input.value,...get('hj3.searches',[])])].slice(0,6))}}};
 const match=t=>String(t).toLowerCase().includes(q);
 if(!q&&get('hj3.searches',[]).length){add(box,'small','最近搜索');for(const t of get('hj3.searches',[]))add(box,'button',t).onclick=()=>{input.value=t;render()}}
 const last=get('hj3.reading',{});if(!q&&last.file)section('继续阅读',[[paper(last.file).title,read(last.file)]]);
 if(q)section('论文',files.filter(f=>match([f.title,f.filename,f.authors,f.year,f.category])).map(f=>[(f.title||f.filename)+(files.some(other=>other!==f&&other.title===f.title)?' · '+f.filename:''),read(f.filename)]));
 for(const kind of ['我的项目','星图主题','完整分类'])if(q)section(kind,groups().filter(g=>g.kind===kind&&match(g.name)).map(g=>[g.label||g.name,href('reading.html',g.name)]));
 const logs=get('campus-agent-sessions-v1',{});if(q)section('历史对话',(logs.sessions||[]).filter(s=>match(s.title)).map(s=>[s.title,base+'chat.html?c='+encodeURIComponent(s.id)]));
 section('功能入口',[['阅读中心','reading.html'],['我的书架','reading.html#shelf'],['文献库','library.html'],['智能问答','chat.html'],['论文发现','discover.html'],['引用星图','atlas.html'],['领域洞察','insight20/index.html'],['写作助手','studio21/index.html'],['科研绘图','studio21/index.html#chart'],['本地研读','local-study.html'],['设置','settings.html']].filter(([t])=>match(t)).map(([t,u])=>[t,base+u]));
 if(!box.childElementCount)add(box,'small','没有匹配结果，请换个关键词')
 }
 input.oninput=render;input.onfocus=input.onclick=()=>{show();render();init().then(render)};
 document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();e.stopImmediatePropagation();input.focus();input.click()}if(e.target===input&&e.key==='Enter'&&!box.hidden)box.querySelector('a')?.click()},true);
 const bell=$('.hj-header .hj-bell,.hj-header #bell');if(!bell)return;
 const tray=panel(bell);bell.onclick=()=>{tray.show();tray.box.replaceChildren();add(tray.box,'small','研究动态');const r=get('hj3.reading',{});if(r.file)add(tray.box,'a','继续阅读 · '+paper(r.file).title+' · 第 '+r.page+' 页').href=read(r.file);
 add(tray.box,'a','我的书架 · '+shelf().length+' 篇').href=base+'reading.html#shelf';add(tray.box,'a','查看论文推荐').href=base+'discover.html';
 for(const item of get('hj3.events',[]))add(tray.box,'small',item)}
}
function event(text){store('hj3.events',[new Date().toLocaleTimeString()+'  '+text,...get('hj3.events',[])].slice(0,8))}
async function orb(){
 if(self!==top||route.includes('reader'))return;
 if(!window.HengjianBronzeOrb){
 const css=add(document.head,'link');css.rel='stylesheet';css.href=base+'orb22-v2/ball.css';
 for(const f of ['orb22-v2-textures','orb22-v2-models','orb22-v2-fallback2d','hengjian-bronze-orb'])await new Promise((ok,no)=>{const s=add(document.head,'script');s.onload=ok;s.onerror=no;s.src=base+'orb22-v2/'+f+'.js'})
 }
 const routes=['chat.html','reading.html','library.html#favorites','atlas.html'];
 const shortcuts=HengjianBronzeOrb.DEFAULT_SHORTCUTS.slice(0,4).map((s,i)=>({...s,label:['问答','阅读','收藏','星图'][i]}));
 const ball=HengjianBronzeOrb.mount({storageKey:'hj3.orb',size:56,speed:'slow',shortcuts,onAction:id=>{const i=shortcuts.findIndex(s=>s.id===id);if(i>=0)location.assign(base+routes[i])}});
 if(!localStorage.getItem('hj3.pinned')){ball.snapTo('right',innerHeight-144);localStorage.setItem('hj3.pinned','1')}
}
addEventListener('DOMContentLoaded',()=>{search();orb();if(!route.includes('reader'))init()});
// One navigation, same tab, local public metadata only. No PDF, chat or credentials.
const navKey='hj3.chatHandoff';
let populated=0;
if(route==='chat.html'){
 try{
  const raw=sessionStorage.getItem(navKey);sessionStorage.removeItem(navKey);
  const state=JSON.parse(raw);
  if(state&&state.from===document.referrer&&Date.now()-state.at<6000&&!location.search&&state.files.length){
   files=state.files;topics=state.topics;
   requests.set('/papers/files?meta=true',Promise.resolve({files}));
   pending=Promise.resolve(files);
  }
 }catch{}
}else{
 addEventListener('hj-ready',()=>populated=Date.now());
 addEventListener('pageshow',e=>{if(e.persisted)populated=0});
 addEventListener('storage',e=>{if(e.key==='hj3.libraryChanged')populated=0});
 document.addEventListener('click',e=>{
  const a=e.target.closest('a');
  if(!a||a.pathname!==base+'chat.html'||a.origin!==location.origin||a.search||e.button||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||a.target||e.defaultPrevented)return;
  try{
   sessionStorage.removeItem(navKey);
   if(route==='index.html'&&Date.now()-populated<45000&&files.length)
    sessionStorage.setItem(navKey,JSON.stringify({files,topics,at:Date.now(),from:location.href}));
  }catch{}
 });
}
if(['index.html','insight20/index.html'].includes(route))init();
return {once,get graphNodes(){return graphNodes},resolveFile:p=>p.filename||records.find(r=>r.paper_id===p.paper_id)?.filename||files.find(f=>p.arxiv_id&&f.arxiv_id===p.arxiv_id)?.filename,groupGraph,groups,init,fill,selector,context,range,notice,saveBooks,shelf,bookButton,paper,read,href,event,get files(){return files}}
})();
if(location.pathname.endsWith('/discover.html')){
 const bind=()=>document.querySelectorAll('[data-shelf-rec]:not([data-book])').forEach(b=>{
 const p=JSON.parse(b.dataset.shelfRec);
 const local=HJ.files.find(f=>p.id&&f.arxiv_id===p.id);
 HJ.bookButton(b,local||p)
 });
 addEventListener('DOMContentLoaded',()=>HJ.init().then(()=>{bind();new MutationObserver(bind).observe(document.getElementById('rec22Panel'),{subtree:true,childList:true})}))
}
HJ.pick=async({selected=[],range='',max=1,done})=>{
 const d=document.createElement('dialog');d.className='hj-picker';
 d.innerHTML='<header><strong>选择论文</strong><button aria-label="关闭">×</button></header><section><input type="search" placeholder="搜索论文、文件名或作者" aria-label="查找论文"><select aria-label="研究范围"></select></section><nav><button>全部论文</button><button>我的书架</button><button>最近阅读</button><button>我的收藏</button></nav><div class="hj-choices">正在读取论文…</div><footer><a href="'+new URL('library.html#p17UploadQueue',new URL('.',document.querySelector('script[src$="shared.js"]').src))+'">上传 PDF</a><span></span><button disabled>确定</button></footer>';
 document.body.append(d);d.onclose=()=>d.remove();d.showModal();
 const el=s=>d.querySelector(s),list=el('.hj-choices'),s=el('select'),q=el('input'),ok=el('footer button'),chosen=new Set(selected);let mode=0;
 el('header button').onclick=()=>d.close();q.focus();
 const items=await HJ.init();if(!d.open)return;
 HJ.fill(s,range);
 function render(){
 const group=HJ.range(s.value),books=HJ.shelf(),term=q.value.trim().toLowerCase();
 const visible=items.filter(p=>(!group||group.files.includes(p.filename))&&[p.title,p.filename,p.authors].join(' ').toLowerCase().includes(term)&&(mode!==1||books.some(b=>b.filename===p.filename))&&(mode!==3||p.favorite)&&(mode!==2||localStorage.getItem('hj3.progress.'+p.filename)));
 if(mode===2)visible.sort((a,b)=>JSON.parse(localStorage.getItem('hj3.progress.'+b.filename)).time-JSON.parse(localStorage.getItem('hj3.progress.'+a.filename)).time);
 list.replaceChildren();
 d.querySelectorAll('nav button').forEach((b,i)=>{b.ariaPressed=String(mode===i);b.onclick=()=>{mode=i;render()}});
 for(const p of visible){
 const l=document.createElement('label'),box=document.createElement('input'),info=document.createElement('span'),small=document.createElement('small');
 box.type=max===1?'radio':'checkbox';box.name='material';box.checked=chosen.has(p.filename);info.textContent=p.title||p.filename;small.textContent=p.filename;info.append(small);l.append(box,info);list.append(l);
 box.onchange=()=>{if(max===1)chosen.clear();if(box.checked&&chosen.size>=max){box.checked=false;el('footer span').textContent='最多选择 '+max+' 篇';return}if(box.checked)chosen.add(p.filename);else chosen.delete(p.filename);count()}
 }
 if(!visible.length)list.textContent='没有符合当前条件的论文';count()
 }
 function count(){ok.disabled=!chosen.size;el('footer span').textContent='已选 '+chosen.size+' / '+max+' 篇'}
 ok.onclick=()=>{done([...chosen],s.value);d.close()};
 s.onchange=()=>{chosen.clear();render()};q.oninput=render;render()
};
addEventListener('DOMContentLoaded',()=>{
 const route=document.body.dataset.hjRoute;
 const anchor=({'reading.html':'#layout','chat.html':'#studyLog','studio21/index.html':'#pickTop6Btn','local-study.html':'#paperSearch'})[route];
 if(!anchor)return;
 const el=document.querySelector(anchor);if(!el)return;
 const btn=document.createElement('button');btn.type='button';btn.className='hj-book-btn';btn.textContent='阅读摘录';el.before(btn);
 const base=new URL('.',document.querySelector('script[src$="shared.js"]').src);
 let ready;
 function script(file){return new Promise((ok,no)=>{const s=document.createElement('script');s.src=new URL(file,base);s.onload=ok;s.onerror=no;document.head.append(s)})}
 btn.onclick=async()=>{
 const d=document.createElement('dialog');d.className='hj-picker';
 d.innerHTML='<header><strong>阅读摘录与笔记</strong><button aria-label="关闭">×</button></header><section><input type="search" placeholder="搜索论文、摘录或笔记" aria-label="搜索摘录"></section><div class="hj-choices">正在读取摘录…</div>';
 d.onclose=()=>d.remove();document.body.append(d);d.showModal();d.querySelector('button').onclick=()=>d.close();
 const box=d.querySelector('.hj-choices'),query=d.querySelector('input');
 try{
 ready??=script('reader-workspace22.js').then(()=>script('d22-reader-api.js'));
 await ready;const api=D22ReaderApi.create();await api.init();const notes=await api.listAnnotations();
 const render=()=>{
 box.replaceChildren();for(const n of notes){
 const name=HJ.paper(n.filename).title||n.filename;
 if(![name,n.filename,n.note,n.quote].join(' ').toLowerCase().includes(query.value.trim().toLowerCase()))continue;
 const row=document.createElement('article');row.className='hj-clip';box.append(row);
 const a=document.createElement('a');a.href=new URL('reader.html?'+new URLSearchParams({paper:n.filename,page:n.page,q:n.quote||''}),base);a.target='_blank';a.rel='noopener';a.textContent=name+' · 第 '+n.page+' 页 ↗';row.append(a);
 const body=document.createElement('p');body.textContent=[n.quote,n.note].filter(Boolean).join('\n');row.append(body);
 const copy=document.createElement('button');row.append(copy);copy.textContent='复制并附来源';copy.onclick=async()=>{try{await navigator.clipboard.writeText(body.textContent+'\n['+name+'，第 '+n.page+' 页]('+a.href+')');copy.textContent='已复制'}catch{copy.textContent='请手动复制'}};
 if(route==='chat.html'){const ask=document.createElement('button');ask.textContent='带入提问';row.append(ask);ask.onclick=()=>{const q=document.getElementById('q');q.value+=(q.value?'\n':'')+body.textContent+'（'+name+'，第 '+n.page+' 页）';q.dispatchEvent(new Event('input'));d.close();q.focus()}}
 }
 if(!box.childElementCount)box.textContent=query.value?'没有匹配的摘录':'在阅读器中选中原文并保存摘录或笔记后，可在这里查看。'
 };query.oninput=render;render()
 }catch{ready=null;box.textContent='摘录暂时无法读取，请在阅读器中查看。'}
 }
});
