'use strict';
window.R12=(()=>{
 const el=(tag,text='')=>{const n=document.createElement(tag);n.textContent=text;return n};
 const btn=(text,fn)=>{const n=el('button',text);n.type='button';n.onclick=fn;return n};
 const style=el('style',`
 .rx{font:14px/1.6 system-ui;color:inherit;padding:8px;overflow:auto;max-width:100%;box-sizing:border-box}
 .rx button,.rx input,.rx textarea{font:inherit;color:inherit;background:transparent;border:1px solid #86979180;padding:5px 9px;border-radius:7px;margin:3px;max-width:95%}
 .rx button,.rx summary{cursor:pointer}.rx button:hover{background:#b5945022}
 .rx table{border-collapse:collapse}.rx td,.rx th{min-width:135px;vertical-align:top;padding:8px;border:1px solid #89999955;overflow-wrap:anywhere}
 .rx a{color:inherit;text-decoration:underline}.rx blockquote{border-left:2px solid #bb9146;padding-left:10px;margin:8px 0}
 .rxpanel{position:fixed;bottom:88px;right:12px;width:min(360px,94vw);max-height:70vh;background:Canvas;color:CanvasText;z-index:10002;box-shadow:0 8px 40px #0003;border-radius:14px;padding:16px}
 .rxorb{position:fixed;right:14px;bottom:28px;z-index:10003;border:1px solid #c4a45c;border-radius:50%;width:48px;height:48px;background:#163843;color:#edd199;font:22px serif;cursor:pointer}
 .rxmark{background:#923927!important;color:white!important;border-radius:2px!important}
 `);document.head.append(style);
 async function headers(){
   const h={'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()};
   let r=await fetch('/account18/me',{cache:'no-store'});
   if(r.status===404)return h;
   if(!r.ok)throw Error('无法确认账号状态');
   let s=await r.json();
   if(!s.has_session){
     r=await fetch('/account18/guest',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
     if(!r.ok)throw Error('无法获取访客会话，请先登录');
     s=await r.json()
   }
   if(!s.csrf_token)throw Error('会话失效，请重新登录');
   h['X-CSRF-Token']=s.csrf_token;return h
 }
 function dimensions(input){
   const bar=el('div');bar.className='rx';
   const f=el('input');f.placeholder='留空自动推荐 · 逗号分隔';f.setAttribute('aria-label','比较维度');
   bar.append('对比维度 ',f);input.parentNode.before(bar);
   return payload=>{
     if(payload.sources?.length>1){
       const list=[...new Set(f.value.split(/[,，]/).map(x=>x.trim()).filter(Boolean))];
       if(list.length>6)throw Error('最多选择六个维度');
       if(list.length)payload.dimensions=list;
       payload.use_matrix=true
     }
   }
 }
 function note(node,c){
   const key='hengjian:r12:citations';
   node.append(btn('收藏证据',e=>{
     try{
       const list=JSON.parse(sessionStorage.getItem(key)||'[]');
       if(!list.some(x=>x.source===c.source&&x.page===c.page&&x.quote===c.quote)){
         list.push({source:c.source,page:c.page,quote:c.quote});sessionStorage.setItem(key,JSON.stringify(list))
       }
       e.currentTarget.textContent='已存本标签页'
     }catch{e.currentTarget.textContent='存储不可用'}
   }))
 }
 function matrix(m,input,scope){
   const table=el('table'),head=table.insertRow();head.append(el('th','维度'));
   const papers=m.papers.filter(p=>scope.includes(p.paper_id));
   for(const p of papers)head.append(el('th',p.title||p.paper_id));
   for(const row of m.rows){
     const tr=table.insertRow(),th=el('th',row.label);
     th.append(el('br'),btn('追问此行',()=>{
       if(!scope.every(x=>picked.includes(x))||picked.length!==scope.length){alert('请恢复本次对比的论文范围');return}
       input.value='围绕「'+row.label+'」进一步比较：';input.focus()
     }));tr.append(th);
     for(const p of papers){
       const td=tr.insertCell(),cell=row.cells.find(x=>x.paper_id===p.paper_id);
       const refs=cell?.citations?.filter(c=>c.source===p.paper_id&&c.quote&&c.page>0&&cell.evidence_ids.includes(c.evidence_id));
       if(!cell?.verified||!refs?.length){td.textContent='—';td.title='本次未找到可核对的本篇证据';continue}
       const details=el('details');details.append(el('summary',cell.content));
       for(const c of refs){
         const link=el('a','第 '+c.page+' 页 · 查看原文');
         link.href='/ui/reader.html?'+new URLSearchParams({paper:c.source,page:c.page,q:c.quote,hl:'1'});
         link.target='_blank';link.rel='noopener';
         details.append(el('blockquote',c.quote),link);note(details,c)
       }
       td.append(details);if(cell.warning)td.append(el('small',cell.warning))
     }
   }
   return table
 }
 function events(bot,input,scope){
   const box=el('section');box.className='rx';box.hidden=true;bot.after(box);
   const timeline=el('details'),summary=el('summary','研读记录');timeline.append(summary);box.append(timeline);
   const seen=new Set();
   return ev=>{
     if(ev.type==='matrix'&&ev.matrix&&input){box.hidden=false;box.append(matrix(ev.matrix,input,scope));return}
     const labels={planning:'规划',primary_retrieval:'检索',coverage:'检查覆盖',targeted_retrieve:'定向补查',source_verify:'核对来源',answer_verify:'核对回答'};
     const t=ev.type==='status'?ev.text:ev.type==='r12_stage'?labels[ev.stage]:null;
     if(t&&!seen.has(t)){seen.add(t);box.hidden=false;timeline.append(el('div',t));summary.textContent='研读记录 · '+seen.size+' 条'}
     if(ev.type==='r12_metrics'&&ev.metrics){const m=ev.metrics;box.hidden=false;timeline.append(el('div','耗时 '+m.elapsed_ms+' ms · 有据 '+m.cells_supported+'/'+m.cells_total+' · 补查 '+(m.gap_fill_rounds??'—')))}
   }
 }
 let askBridge=null;
 function reader(state,viewer,jump,top){
   const panel=el('aside');panel.className='rx rxpanel';panel.hidden=true;
   const orb=btn('衡',()=>{panel.hidden=!panel.hidden;if(!panel.hidden)draw()});orb.className='rxorb';orb.title='衡枢 · 阅读助手';
   document.body.append(orb,panel);
   let selection='',stack=[],restoring=false,pendingCtx=null,pendingQ='';
   const here=()=>({paper:state.paperName,page:state.currentPage,offset:viewer.scrollTop-(top(state.currentPage)||0)});
   const remember=()=>{if(!restoring&&state.paperName){stack.push(here());stack=stack.slice(-40)}};
   const go=x=>{
     if(!x||x.paper!==state.paperName)return;
     restoring=true;try{jump(x.page);viewer.scrollTop=Math.max(0,(top(x.page)||0)+x.offset)}finally{restoring=false}
     panel.hidden=true
   };
   viewer.addEventListener('mouseup',()=>{
     const s=getSelection();selection=s&&viewer.contains(s.anchorNode)&&viewer.contains(s.focusNode)?s.toString().trim().slice(0,4000):'';
     orb.textContent=selection?'问':'衡'
   });
   function draw(){
     const x=here(),key='hengjian:r12:marks:'+x.paper;
     if(!x.paper){panel.textContent='请先打开论文';return}
     const marks=JSON.parse(localStorage.getItem(key)||'[]');
     const focusCtx=pendingCtx;
     const focusSel=(focusCtx&&focusCtx.selection_text)||selection;
     const context=el('div',(focusCtx&&focusCtx.label)||(focusSel?'选中 · '+focusSel.slice(0,70):'第 '+x.page+' 页'));
     const q=el('textarea');q.placeholder='就当前内容提问';q.rows=3;q.value=pendingQ||'';pendingQ='';
     const result=el('div');
     let ctx=focusCtx?{paper_id:focusCtx.paper_id||x.paper,page:focusCtx.page||x.page,selection_text:focusCtx.selection_text||undefined}:{paper_id:x.paper,page:x.page,selection_text:selection||undefined};
     panel.replaceChildren(el('strong','衡枢 · 阅读助手'),btn('收起',()=>panel.hidden=true),context,
       btn('移除上下文',()=>{pendingCtx=null;ctx=null;selection='';context.textContent='仅限当前论文'}),
       q,btn('提问',async e=>{
         if(!q.value.trim()||x.paper!==state.paperName)return;
         const b=e.currentTarget;b.disabled=true;result.textContent='正在研读…';
         try{
           const r=await fetch('/chat',{method:'POST',headers:await headers(),body:JSON.stringify({message:q.value.trim(),source:x.paper,reader_context:ctx,clear_reader_context:!ctx})});
           if(!r.ok)throw Error('提问失败 · '+r.status);
           const data=await r.json();result.textContent=data.answer||'';
           const evidence=(data.evidence||[]).filter(c=>c.source&&c.page);
           if(!evidence.length){const warn=el('div','当前回答未检索到原文依据，请谨慎参考，并回到原文核对。');warn.style.cssText='margin-top:6px;color:#b42318;font-size:12px';result.append(warn)}
           for(const c of evidence.filter(c=>c.source===x.paper&&c.page).slice(0,3)){
             result.append(btn('第 '+c.page+' 页',()=>{remember();go({paper:x.paper,page:c.page,offset:0})}))
           }
         }catch(err){result.textContent=err.message}finally{b.disabled=false}
       }),result);
     const add=btn('书签 · 第 '+x.page+' 页',()=>{
       if(!marks.some(m=>m.page===x.page&&m.offset===x.offset))marks.push(x);
       localStorage.setItem(key,JSON.stringify(marks));draw()
     });add.className='rxmark';panel.append(add);
     stack=stack.filter(m=>m.paper===x.paper);
     if(stack.length)panel.append(btn('退一步',()=>go(stack.pop())),btn('回阅读起点',()=>go(stack.splice(0)[0])));
     marks.forEach((m,i)=>{const line=el('div');line.append(btn('第 '+m.page+' 页',()=>{remember();go(m)}),btn('移除',()=>{marks.splice(i,1);localStorage.setItem(key,JSON.stringify(marks));draw()}));panel.append(line)});
     const notes=el('details');notes.append(el('summary','本标签页收藏'));
     for(const c of JSON.parse(sessionStorage.getItem('hengjian:r12:citations')||'[]'))if(c.source===x.paper)notes.append(el('blockquote','第 '+c.page+' 页 · '+c.quote));
     panel.append(notes)
   }
   askBridge={open:(ctx,question)=>{pendingCtx=ctx||null;selection=(ctx&&ctx.selection_text)||'';pendingQ=question||'';panel.hidden=false;draw()}};
   return remember
 }
 function actions(card,c){
   const tools=el('div');tools.className='rx';tools.onclick=e=>e.stopPropagation();
   note(tools,c);tools.append(btn('针对原文追问',()=>{
     const field=document.getElementById('cmpQ')||document.getElementById('q');
     if(field){field.value='请依据《'+c.source+'》第 '+c.page+' 页的「'+c.quote.slice(0,500)+'」解释：';field.focus()}
   }));card.append(tools)
 }
 return {headers,events,dimensions,reader,note,actions,ask(ctx,question){if(askBridge)askBridge.open(ctx,question)}}
})();

