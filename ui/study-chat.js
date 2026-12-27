(()=>{
const $=id=>document.getElementById(id),main=chatScrollEl.parentElement;
const node=(tag,parent,text='',cls='')=>{const e=document.createElement(tag);e.className=cls;e.textContent=text;parent.append(e);return e};
const btn=(parent,label,fn,title=label)=>{const b=node('button',parent,label);b.type='button';b.title=title;b.setAttribute('aria-label',title);b.onclick=fn;return b};
function local(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback}catch{return fallback}}
const top=node('section',main,'','study-top');
chatScrollEl.before(top);
top.innerHTML='<div class="study-row"><h1>智能问答</h1><select id="studyProject" aria-label="研究项目"><option value="">全部项目</option></select><button id="studyLog">历史对话</button><button id="studyNew">＋ 新建对话</button></div><div class="study-row" id="studyFiles"></div><div class="study-row" id="studyActions" hidden><label><input type="checkbox" id="matrixMode"> 生成对比表</label></div>';
const project=$('studyProject'), scope=$('chatScope'),matrix=$('matrixMode'),profile=$('modelProfile');
const projects=local('hj3.projects',[]);
project.options[0].text='加载研究范围…';for(const g of projects)project.add(new Option(g.name,g.name));
HJ.init().then(async()=>{await window.hjPapersReady;projects.splice(0,projects.length,...HJ.groups());HJ.fill(project,HJ.context||project.value);if(HJ.context&&project.value)project.onchange()});
addEventListener('storage',e=>{if(e.key==='hj3.projects'){projects.splice(0,projects.length,...HJ.groups());HJ.fill(project)}});
const intro=node('section',chatScrollEl,'','study-intro');
chatEl.before(intro);
const log=node('section',main,'','study-log');log.hidden=true;
log.innerHTML='<div class="study-row"><strong>历史对话</strong><button id="logPin">固定</button><button id="logClose" aria-label="关闭历史">×</button></div><input type="search" placeholder="搜索标题、项目或正文" aria-label="搜索对话" id="logFind"><div id="logList"></div>';
const evidence=node('section',main,'','study-proof');evidence.hidden=true;
evidence.innerHTML='<div class="study-row"><strong>原文证据</strong><a target="_blank" rel="noopener">独立阅读 ↗</a><button aria-label="关闭证据">×</button></div><iframe title="证据原页"></iframe>';
evidence.querySelector('button').onclick=()=>{evidence.hidden=true;evidence.querySelector('iframe').removeAttribute('src');main.classList.remove('with-proof')};
chatEl.addEventListener('click',e=>{
 const a=e.target.closest('a[href]');if(!a||e.ctrlKey||e.metaKey||e.shiftKey)return;
 const u=new URL(a.href);if(u.origin!==location.origin||!u.pathname.endsWith('/reader.html'))return;
 e.preventDefault();evidence.hidden=false;main.classList.add('with-proof');
 evidence.querySelector('a').href=u.href;evidence.querySelector('iframe').src=u.href;
});
const closeProof=()=>evidence.querySelector('button').click();
function promptText(text,table=false){if(activeStream)return;matrix.checked=table;inputEl.value=text;autoGrow();inputEl.focus()}
for(const [label,text] of [['方法对比','比较所选论文的研究方法、关键假设与适用场景。'],['实验对比','比较实验条件、数据集和评价指标，指出不能直接比较的结果。'],['创新点对比','比较各篇论文的主要创新、相对基线的改进和证据。'],['研究局限','逐篇归纳研究局限，区分作者自述与推断。']]){
 const b=btn($('studyActions'),label,()=>promptText(text,true));matrix.parentElement.before(b)
}
matrix.onchange=()=>{if(matrix.checked&&!inputEl.value.trim())promptText('生成对比表，比较各篇论文的方法、实验条件、结果与局限。',true)};
const boxes=()=>Array.from(pickListEl.querySelectorAll('input[type=checkbox]'));
function showPicker(){HJ.pick({selected:selectedPapers(),range:project.value,max:scope.value==='single'?1:8,done:(files,name)=>{project.value=name;scope.value=files.length>1||scope.value==='multiple'?'multiple':'single';setFiles(files);window.hjMissing=false;pickEl.open=false;statusEl.textContent=''}})}
function update(){
 const files=selectedPapers(),row=$('studyFiles');row.replaceChildren();
 for(const f of files){const title=pickPaperTitles.get(f)||f;
 const b=btn(row,title,()=>{const box=boxes().find(i=>i.value===f);box.checked=false;box.dispatchEvent(new Event('change',{bubbles:true}))},'移除 '+title);b.className='study-file';b.textContent='';node('span',b,title);node('i',b,'×')}
 btn(row,'＋ 添加论文',showPicker);
 node('small',row,files.length?'已选 '+files.length+' 篇':scope.value==='all'?'当前检索全库':'尚未选择论文');
 $('studyActions').hidden=files.length<2;if(files.length<2)matrix.checked=false;

 intro.replaceChildren();
 const group=projects.find(p=>p.name===project.value);
 const last=local('hj3.reading',{}).file;
 const candidates=group?group.files:[last,...pickPaperTitles.keys()];
 const available=[...new Set(candidates)].filter(f=>pickPaperTitles.has(f));
 if(!files.length){
  node('h2',intro,group?'项目文献':'从文献开始');
  for(const f of available.slice(0,3)){
   const choose=btn(intro,pickPaperTitles.get(f)||f,()=>{if(scope.value!=='multiple')scope.value='single';setFiles([f]);window.hjMissing=false});choose.className='study-paper';
   node('small',choose,f===last?'继续研读  ↗':'选用  ＋')
  }
  if(!available.length)node('p',intro,'暂无可用文献，可从文献库导入 PDF。');
 }
 node('h2',intro,'研究问题');
 for(const text of ['研究解决了什么问题？','实验如何验证结论？','有哪些值得追问的局限？'])btn(intro,text,()=>promptText(text));
}
function setFiles(files){
 const selected=new Set(files);
 for(const box of boxes())box.checked=selected.has(box.value);
 refreshPickSummary();update()
}
window.hjMaterialsChanged=update;
pickListEl.addEventListener('change',e=>{
 if(e.target.type!=='checkbox')return;const group=projects.find(p=>p.name===project.value);if(group&&e.target.checked&&!group.files.includes(e.target.value))project.value='';
 window.hjMissing=false;
 if(e.target.checked&&scope.value==='single')setFiles([e.target.value]);
 else if(scope.value==='all'){scope.value=selectedPapers().length>1?'multiple':'single';update()}
});
pickSummaryEl.onclick=e=>{e.preventDefault();showPicker()};
 window.hjPick=showPicker;
 scope.onchange=()=>{if(scope.value==='all')project.value='';window.hjMissing=false;const files=selectedPapers();setFiles(scope.value==='all'?[]:scope.value==='single'?files.slice(0,1):files);pickEl.open=false;if(scope.value!=='all')showPicker()};
project.onchange=()=>{
 const group=projects.find(p=>p.name===project.value);
 window.hjMissing=false;scope.value=group?'multiple':'all';setFiles([]);
 if(group){const available=group.files.filter(f=>pickPaperTitles.has(f));if(available.length===1)scope.value='single';
 if(available.length<=8)setFiles(available);else {statusEl.textContent='当前范围有 '+available.length+' 篇，请选择最多 8 篇';showPicker()}}
 update()
};
function historyList(){
 const list=$('logList');list.replaceChildren();const q=$('logFind').value.trim().toLowerCase();
 const today=new Date();today.setHours(0,0,0,0);
 const sections=new Map();
 for(const s of [...sessions].sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||b.updatedAt-a.updatedAt)){
  if(q&&![s.title,s.project,...s.messages.map(m=>m.content)].some(v=>String(v||'').toLowerCase().includes(q)))continue;
  const group=s.pinned?'已置顶':s.updatedAt>=+today?'今天':s.updatedAt>=+today-86400000?'昨天':'更早';
  if(!sections.has(group)){node('h3',list,group);sections.set(group,node('div',list))}
  const row=node('article',sections.get(group),'',s.id===activeId?'current':'');
  btn(row,s.title,()=>activate(s));const tools=node('div',row);
  node('small',tools,s.project||'未分项目');
  btn(tools,s.pinned?'取消置顶':'置顶',()=>{s.pinned=!s.pinned;saveSessions();historyList()});
  btn(tools,'改名',()=>{const name=prompt('对话名称',s.title)?.trim();if(name){s.title=name;saveSessions();historyList()}});
  btn(tools,'删除',()=>{if(!activeStream&&confirm('删除对话「'+s.title+'」？')){sessions=sessions.filter(x=>x.id!==s.id);if(s.id===activeId)activate(null);saveSessions();historyList()}});
 }
 if(!list.children.length)node('p',list,q?'没有匹配的对话':'还没有历史对话');
}
function showLog(open){log.hidden=!open;main.classList.toggle('with-log',open&&local('hj3.logFixed',false));$('logPin').textContent=local('hj3.logFixed',false)?'取消固定':'固定';if(open)historyList()}
$('studyLog').onclick=()=>showLog(log.hidden);$('logClose').onclick=()=>showLog(false);
$('logPin').onclick=()=>{localStorage.setItem('hj3.logFixed',JSON.stringify(!local('hj3.logFixed',false)));showLog(true)};
$('logFind').oninput=historyList;
window.hjHistoryChanged=historyList;
function restore(s){
 project.value=s?.project||'';if(project.selectedIndex<0)project.selectedIndex=0;
 const files=s?.files||[];scope.value=s?.scope||(s?'single':'all');setFiles(files);
 window.hjMissing=!!s&&(!s.files||selectedPapers().length!==files.length);
 if(window.hjMissing)statusEl.textContent='未能恢复全部材料，请重新选择。';
}
function activate(s){
 if(activeStream){statusEl.textContent='请先停止当前生成';return}
 closeProof();matrix.checked=false;pickEl.open=false;inputEl.value='';autoGrow();statusEl.textContent='';
 if(s){activeId=s.id;saveSessions();renderConversation(false);profile.dispatchEvent(new Event('input'))}
 else startNewChat();
 restore(s);showLog(local('hj3.logFixed',false));
 chatScrollEl.scrollTop=chatScrollEl.scrollHeight;
}
$('studyNew').onclick=()=>activate(null);
showLog(local('hj3.logFixed',false));
document.addEventListener('keydown',e=>{if(e.key==='Escape'){pickEl.open=false;showLog(false);closeProof()}});
function enhanceTables(){
 for(const table of chatEl.querySelectorAll('table')){
  if(table.parentElement.classList.contains('study-table'))continue;
  const wrap=document.createElement('div');wrap.className='study-table';table.before(wrap);wrap.append(table);
  const rows=()=>Array.from(table.rows,r=>Array.from(r.cells,c=>c.innerText.replace(/\s+/g,' ').trim()));
  const copy=btn(wrap,'复制',async()=>{try{await navigator.clipboard.writeText(rows().map(r=>r.join('\t')).join('\n'));copy.textContent='已复制'}catch{copy.textContent='请手动复制'}});
  btn(wrap,'导出 CSV',()=>{const csv=rows().map(r=>r.map(s=>'"'+s.replace(/^([=+@-])/,"'$1").replaceAll('"','""')+'"').join(',')).join('\r\n');
   const a=document.createElement('a');a.download='论文对比.csv';a.href=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)});
  btn(wrap,'全屏查看',()=>{const d=node('dialog',document.body,'','study-full');btn(d,'关闭',()=>d.close());d.append(table.cloneNode(true));d.onclose=()=>d.remove();d.showModal()})
 }
}
enhanceTables();new MutationObserver(enhanceTables).observe(chatEl,{childList:true,subtree:true});
Promise.resolve(window.hjPapersReady).then(async()=>{
 if(joint){
 scope.value='multiple';update();
 if(incoming.get('matrix')==='1'&&selectedPapers().length===requestedFiles.length&&requestedFiles.length>=2){
 promptText('请用表格对比各篇论文的核心方法、数据集、评价指标、结果和局限。标注原文依据，缺失项写未报告，不直接比较不同实验条件下的数值。',true);
 }
 if(selectedPapers().length!==requestedFiles.length)statusEl.textContent='部分论文不可用，请核对已选材料';
 if(selectedPapers().length<2)showPicker();
 history.replaceState(null,'',location.pathname);return
 }
 if(!homeDraft){if(activeSession())restore(activeSession());else update();return}
 history.replaceState(null,'',location.pathname);
 const profiles=await window.hjProfileReady;
 if(activeSession()||activeStream)return;const files=homeDraft.files||[];profile.value=homeDraft.model;window.restoreDeepLead?.({deepLead:homeDraft.lead});profile.dispatchEvent(new Event('input'));
 scope.value=files.length>1?'multiple':files.length?'single':'all';update();
 if(!homeDraft.autoSend||!homeDraft.q||inputEl.value!==homeDraft.q)return;
 const selected=selectedPapers();
 if(files.length!==selected.length||files.some(f=>!selected.includes(f))){window.hjMissing=true;statusEl.textContent='论文范围已变化，请重新确认后发送';return}
 if(!profiles?.some(p=>p.id===homeDraft.model&&p.available)||homeDraft.lead==='gemini'&&$('deepLead').value!=='gemini'){statusEl.textContent='原模型未就绪，已保留问题。请选择可用模型。';return}
 send()
});
})();
