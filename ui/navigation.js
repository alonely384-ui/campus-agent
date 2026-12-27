(()=>{
'use strict';
const root=new URL('.',document.currentScript.src),base=root.pathname;
const route=location.pathname.slice(base.length)||'index.html';
if(route==='writing.html'){
 location.replace(base+'studio21/index.html'+location.search+location.hash);return;
}
const home=route==='index.html';
const reader=route==='reader.html'||route==='reader-final.html';
document.body.dataset.hjRoute=route;
document.body.classList.add('hj-theme');
const paths={
 home:'M2 11 12 3 22 11M5 10V21H10V15H14V21H19V10',
 book:'M2 5Q7 2 12 6Q17 2 22 5V21Q17 18 12 21Q7 18 2 21ZM12 6V21',
 study:'m2 8 10-5 10 5-10 5ZM2 12l10 5 10-5M2 16l10 5 10-5',
 discover:'m2 16 16-8 2 4L4 20ZM8 18l-2 5M15 14l4 7M19 4a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
 graph:'M9 4a3 3 0 1 0 6 0a3 3 0 1 0-6 0M1 20a3 3 0 1 0 6 0a3 3 0 1 0-6 0M17 20a3 3 0 1 0 6 0a3 3 0 1 0-6 0M10 7 5 17M14 7l5 10M7 20h10',
 chart:'M1 22h22M4 19V10h3v9M10 19V3h3v16M17 19V7h3v12',
 pen:'m3 21 2-7L17 2l5 5-12 12ZM5 14l5 5M2 22h20',
 search:'M2 10a8 8 0 1 0 16 0a8 8 0 1 0-16 0M16 16l7 7',
 bell:'M3 18h18l-2-4V9a7 7 0 0 0-14 0v5ZM10 21q2 2 4 0',
 user:'M8 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0M3 22v-3q9-12 18 0v3',
 folder:'M2 6h7l3 3h10v12H2Z',
 star:'m12 1 3 7 8 1-6 6 1 8-6-4-6 4 1-8-6-6 8-1Z',
 settings:'M12 2 15 3 16 6 20 6 22 10 20 13 21 17 18 20 14 19 11 22 7 20 7 17 3 16 2 12 5 9 4 5 8 3ZM8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
 menu:'M3 5h18M3 12h18M3 19h18'
};
function svg(name){return '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+(paths[name]||paths.book)+'"/></svg>'}
window.HJIcon=svg;
const title=({'index.html':'首页','chat.html':'智能问答','reading.html':'阅读中心','library.html':location.hash==='#favorites'?'我的收藏':'文献库','discover.html':'论文发现','atlas.html':'引用星图','settings.html':'设置','local-study.html':'本地研读','insight20/index.html':'领域洞察','studio21/index.html':'写作助手'})[route]||'论文阅读';
if(reader){
 const back=document.createElement('a');back.href=base;back.className='hj-reader-home';back.innerHTML=svg('home')+'衡简首页';document.body.append(back);return;
}
let host=document.querySelector('#workspace,#sidebar,.st-nav')||(route==='atlas.html'?document.querySelector('body>nav'):null);
if(!host){host=document.createElement('aside');host.id='hj-rail';document.body.prepend(host);document.body.classList.add('hj-external-rail')}
host.classList.add('hj-host');
const shell=document.createElement('div');shell.className='hj-shell';host.prepend(shell);
const brand=document.createElement('a');brand.className='hj-logo';brand.href=base+'index.html';brand.ariaLabel='衡简首页';
brand.innerHTML='<img src="'+base+'assets/hengjian/brand.png" alt="衡简 HENGJIAN">';
shell.append(brand);
const nav=document.createElement('nav');nav.className='hj-links';nav.ariaLabel='衡简主导航';shell.append(nav);
const items=[
 ['首页','index.html','home'],
 ['文献库','library.html','book'],
 ['智能研读','chat.html','study',[['智能问答','chat.html'],['阅读中心','reading.html'],['本地研读','local-study.html']]],
 ['论文发现','discover.html','discover'],
 ['引用星图','atlas.html','graph'],
 ['领域洞察','insight20/index.html','chart'],
 ['写作助手','studio21/index.html','pen']
];
for(const [label,url,ico,children] of items){
 const row=document.createElement('div');row.className='hj-row';
 const a=document.createElement('a');a.href=base+url;
 if(route==='library.html'&&url==='atlas.html')a.id='hjProjectAtlas';a.innerHTML=svg(ico)+'<span>'+label+'</span>';row.append(a);nav.append(row);
 if((route===url&&location.hash!=='#favorites')||children?.some(x=>x[1]===route)){row.classList.add('current');a.setAttribute('aria-current','page')}
 if(children){
 const expand=document.createElement('button');expand.textContent='›';expand.ariaLabel='展开'+label;expand.setAttribute('aria-expanded','false');
 const sub=document.createElement('div');sub.className='hj-sub';sub.hidden=true;
 for(const [text,to] of children){const el=document.createElement('a');el.href=base+to;el.textContent=text;sub.append(el)}
 expand.onclick=()=>{sub.hidden=!sub.hidden;expand.setAttribute('aria-expanded',String(!sub.hidden))};
 a.removeAttribute('href');a.setAttribute('role','button');a.tabIndex=0;a.style.cursor='pointer';a.onclick=e=>{e.preventDefault();expand.click()};a.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();expand.click()}};
 row.append(expand);nav.append(sub);if(route==='reading.html'||route==='chat.html'||route==='local-study.html'){if(children.some(c=>c[1]===route)){expand.click();sub.querySelectorAll('a').forEach(a=>{if(a.pathname===location.pathname)a.setAttribute('aria-current','page')})}}
 }
}
const tower=document.createElement('div');tower.className='hj-tower';shell.append(tower);
const footer=document.createElement('div');footer.className='hj-footer';shell.append(footer);
if(home||route==='library.html'){
 footer.innerHTML='<section id="projects"><h3><button id="projectToggle">'+svg('study')+'研究项目</button><button id="add" title="创建本机项目">＋</button></h3><div hidden id="folders"></div></section>';
}else{
 footer.innerHTML='<a href="'+base+'index.html#projects">'+svg('study')+'研究项目</a>'
}
for(const [label,to,ico] of [['我的收藏','library.html#favorites','star'],['设置','settings.html','settings']]){
 const a=document.createElement('a');a.href=base+to;a.innerHTML=svg(ico)+label;if(route==='library.html'&&location.hash==='#favorites'&&ico==='star')a.className='current';footer.append(a)
}
if(home){
 document.querySelector('#menu')?.remove();
 const header=document.querySelector('main>header');header.classList.add('hj-header');
 const label=document.createElement('div');label.className='hj-breadcrumb';label.innerHTML=svg('home')+'首页 <span>›</span> 今日研习';
 for(const node of [...header.childNodes])if(node.nodeType===3)node.remove();
 header.prepend(label);
}else{
 const header=document.createElement('header');header.className='hj-header';
 header.innerHTML='<div class="hj-breadcrumb">'+svg('home')+'<a href="'+base+'index.html">首页</a><span>›</span>'+title+'</div><button class="hj-search" aria-label="全局搜索">'+svg('search')+'<span>搜索论文、作者、关键词…</span></button><button class="hj-bell" aria-label="研究提醒">'+svg('bell')+'</button><a href="'+base+'settings.html" aria-label="账户">'+svg('user')+'</a>';
 header.querySelector('.hj-search').onclick=()=>location.assign(base+'index.html#search');
 header.querySelector('.hj-bell').onclick=()=>location.assign(base+'index.html#notifications');
 const main=document.querySelector('.app__main,.st-main,main')||document.body;
 if(route==='atlas.html'){
 const old=document.querySelector('body>header');
 const ex=document.getElementById('exportPNG');
 if(ex)document.querySelector('.bar')?.append(ex);
 if(old)old.hidden=true;
 document.body.insertBefore(header,document.querySelector('.bar'));
 }else if(['insight20/index.html','studio21/index.html'].includes(route)){
 document.body.prepend(header);
 if(route==='insight20/index.html'){
 const old=document.querySelector('header.in-top'),banner=document.querySelector('#sourceBanner');
 if(old&&banner){document.getElementById('insightApp').append(banner);old.remove()}
 }
}else main.prepend(header);
}
const mobile=document.createElement('button');mobile.className='hj-mobile';mobile.ariaLabel='打开衡简导航';mobile.innerHTML=svg('menu');document.body.append(mobile);
mobile.onclick=()=>{document.body.classList.toggle('hj-nav-open');mobile.setAttribute('aria-expanded',String(document.body.classList.contains('hj-nav-open')))};
if(route==='atlas.html')sessionStorage.setItem('hj3.activity','atlas');
if(route==='studio21/index.html'){
 sessionStorage.setItem('hj3.activity','writing');
 const tab=()=>{const kind=location.hash==='#chart'?'p3':location.hash==='#translate'?'p4':null;if(kind)document.querySelector('[data-ws-tab="'+kind+'"]')?.click()};
 tab();addEventListener('hashchange',tab);
 document.querySelectorAll('[data-ws-tab]').forEach(btn=>{btn.textContent=btn.textContent.replace(/1\.6\.[1-4]\s*/,'').replace('中译英','学术翻译').replace('数据可视化','实验数据图表')});
}
function favorites(){
 if(route==='library.html'&&location.hash==='#favorites'){
 const filter=document.querySelector('#p17FavOnly');if(filter&&!filter.checked)filter.click();
 document.querySelectorAll('.hj-row').forEach(e=>e.classList.remove('current'));
 document.querySelector('.hj-footer a[href$="#favorites"]')?.classList.add('current');
 }
}
favorites();addEventListener('load',favorites);addEventListener('hashchange',favorites);
})();
