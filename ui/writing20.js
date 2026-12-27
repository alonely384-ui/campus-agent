function insightDraft(report) {
 const evidence = new Map(report.evidence.map(e=>[e.id,e]))
 const refs = new Map()
 const lines = ['# '+(report.review.title || '研究综述'),report.source==='manual_demo'?'人工示范草稿':'研究草稿，引用需核对原文']
 if(report.pending_verification?.length) lines.push('原报告待核验 '+report.pending_verification.length+' 项')
 for(const section of report.review.sections){
   const marks = new Set()
   for(const id of section.evidence_ids || []){
     const e = evidence.get(id)
     if(!e?.quote?.trim() || !Number.isInteger(e.page) || e.page<1 || !e.document_id) throw Error('来源缺失，请重新核实原报告')
     if(!refs.has(id)) refs.set(id,{...e,key:'C'+(refs.size+1),text:(e.title||e.document_id)+'，PDF 第 '+e.page+' 页\n> '+e.quote.replace(/\n/g,'\n> ')})
     marks.add('['+refs.get(id).key+']')
   }
   lines.push('## '+section.heading,section.text+' '+([...marks].join('') || '【待补出处】'))
 }
 return {text:lines.join('\n\n'),refs:[...refs.values()]}
}
function auditDraft(text,refs){
 const keys=[...new Set(Array.from(text.matchAll(/\[(C\d+)(?:·[^\]\n]*)?\]/g),m=>m[1]))]
 return {keys,missing:keys.filter(k=>!refs.some(r=>r.key===k)),used:keys.map(k=>refs.find(r=>r.key===k)).filter(Boolean)}
}
function sectionsOf(text){
 return Array.from(text.matchAll(/^#{1,3}[ \t]+(.+)$/gm),m=>({title:m[1],start:m.index}))
}
function draftMarkdown(text,refs){
 const {missing,used}=auditDraft(text,refs)
 if(missing.length)throw Error('未匹配文献 '+missing.join(', '))
 return text+(used.length?'\n\n## References\n\n'+used.map(r=>'['+r.key+'] '+r.text).join('\n\n'):'')
}
if(typeof module!=='undefined')module.exports={insightDraft,auditDraft,sectionsOf,draftMarkdown}
if(typeof document!=='undefined')(()=>{
 const el=id=>document.getElementById(id),editor=el('draft20'),status=el('save20'),store='hengjian.writing20.session'
 let refs=[],generated=null
 const button=(label,action)=>{const b=document.createElement('button');b.textContent=label;b.onclick=action;return b}
 function download(name,text){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));a.download=name;a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),10000)
 }
 function refresh(){
  const text=editor.value, {missing,used}=auditDraft(text,refs)
  el('audit20').textContent=used.length+' 条已关联'+(missing.length?' · 待查 '+missing.join('、'):'')+' · '+text.replace(/\s/g,'').length+' 字符'
  el('outline20').replaceChildren(...sectionsOf(text).map(({title,start})=>button(title,()=>{
   editor.focus();editor.setSelectionRange(start,start+title.length+3)
   editor.scrollTop=Math.max(0,(text.slice(0,start).split('\n').length-2)*30)
  })))
  el('sources20').replaceChildren(...used.map(r=>{
   const row=document.createElement('p');row.textContent='['+r.key+'] '+r.text+' '
   const link=document.createElement('a'),quote=quoteFor(text,r.key),url=sourceLink(r,quote)
   if(r.local_file||/^https?:\/\//i.test(url)){
    link.href=url;link.textContent=r.local_file?'核对原文 ↗':'查看出处 ↗';link.target='_blank';link.rel='noopener'
    if(r.local_file)link.onclick=e=>openLocalPaper(e,r,quote)
    row.append(link)
   }
   return row
  }))
  try{
   if(text)sessionStorage.setItem(store,JSON.stringify({text,refs}))
   else sessionStorage.removeItem(store)
   status.textContent=text?'本标签页已暂存 · 关闭前请导出':'等待输入'
  }catch{status.textContent='无法暂存，请导出'}
 }
 function replaceDraft(text,sources=[]){
  if(editor.value && !confirm('替换当前草稿？请先导出要保留的内容。'))return
  refs=sources;editor.value=text;refresh();el('deskTab20').click()
 }
 window.addEventListener('framework20',e=>{generated=e.detail;el('send20').hidden=false})
 el('send20').onclick=()=>replaceDraft(generated.markdown,generated.references)
 el('template20').onclick=()=>replaceDraft(['Abstract','Introduction','Related Work','Methods','Experiments','Conclusion'].map(t=>'## '+t+'\n\n'+(t==='Experiments'?'【待填入真实实验数据】':'')).join('\n\n'))
 el('import20').onchange=async e=>{
  const f=e.target.files[0];if(!f)return
  if(f.size>2000000)return alert('请选择小于 2 MB 的纯文本或 Markdown 文件')
  replaceDraft(await f.text());e.target.value=''
 }
 editor.oninput=refresh
 el('export20').onclick=()=>{
  try{download('衡简草稿.md',draftMarkdown(editor.value,refs))}
  catch(e){if(confirm(e.message+'。仅导出未核验草稿？'))download('待核验草稿.md',editor.value)}
 }
 el('translate20').onclick=()=>{
  if(!editor.value.trim())return
  if(!confirm('将当前草稿放入翻译区，替换输入内容？不会自动调用模型。'))return
  el('zh').value=editor.value;document.querySelector('[data-pane="p4"]').click()
 }
 try{const draft=JSON.parse(sessionStorage.getItem(store));if(draft){editor.value=draft.text;refs=draft.refs||[]}}catch{}
 refresh()
 window.addEventListener('table20',e=>{
  const {head,columns,rows}=e.detail
  const table=el('table20');table.replaceChildren()
  if(!head?.length)return
  const header=table.createTHead().insertRow()
  columns.forEach(c=>{const th=document.createElement('th');th.textContent=c;header.append(th)})
  const body=table.createTBody()
  for(const record of head){const row=body.insertRow();for(const c of columns)row.insertCell().textContent=record[c]??''}
  el('tableLabel20').textContent='数据三线表 · 前 '+head.length+' 行 / 共 '+rows+' 行'
  el('append20').hidden=false
  el('append20').onclick=()=>{
   const lines=Array.from(table.rows,r=>'| '+Array.from(r.cells,c=>c.textContent.replace(/\|/g,'\\|').replace(/\r?\n/g,' ')).join(' | ')+' |')
   lines.splice(1,0,'|'+columns.map(()=>'---').join('|')+'|')
   editor.value+='\n\n'+el('tableLabel20').textContent+'\n\n'+lines.join('\n')+'\n'
   refresh();el('deskTab20').click();editor.scrollTop=editor.scrollHeight
  }
 })
})()

