const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
 const p=await browser.newPage();p.setDefaultTimeout(3500);
 const id='a'.repeat(32), requests=[],errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',r=>{
 const path=new URL(r.request().url()).pathname;
 if(path.endsWith('/chat.html'))return r.fulfill({contentType:'text/html',body:'<body><div id="chatScroll"><div id="chat"></div></div><textarea id="q"></textarea><button id="send">Send</button><button hidden id="stop"></button><select id="modelProfile"></select><select id="deepLead"><option value="deepseek">DS</option></select><script>window.HJ={once:async()=>({profiles:[]})};window.hjLogin={session:"test",guest:false}</script><script src="study-multi.js"></script><script src="provincial-core.js"></script><script src="study-cloud.js"></script><script type="module" src="models.js"></script></body>'});
 if(path.startsWith('/v3/ui/')&&fs.existsSync(path.slice(4)))return r.fulfill({path:path.slice(4)});
 if(path.endsWith('/ask')||path.endsWith('/ask-multiple')){
 requests.push(r.request().postDataJSON());
 return r.fulfill({contentType:'text/event-stream',body:'event: meta\ndata: {"review":true}\n\nevent: delta\ndata: {"text":"核验结果"}\n\nevent: done\ndata: {"review_status":"双模型独立核验"}\n\n'});
 }
 return r.fulfill({json:{available:true,documents:[{document_id:id,public:true,parse_status:'ready',filename:'file.pdf',title:'Test'},{document_id:'b'.repeat(32),public:true,parse_status:'ready',filename:'second.pdf',title:'Second'}],history:[]}});
 });
 try{
 await p.goto('http://localhost/v3/ui/chat.html');
 await p.selectOption('#cloudDocument',id);
 await p.click('.hj-model-trigger');
 const option=p.locator('.hj-model-option').filter({hasText:'DeepSeek + Gemini'});
 await option.click();
 await p.fill('#q','What is photon flux?');await p.click('#send');
 await p.waitForFunction(()=>document.querySelector('#cloudStatus').textContent==='双模型独立核验');
 assert.deepEqual(requests,[{document_id:id,question:'What is photon flux?',dual_review:true}]);
 await p.click('[data-s90-mode="multiple"]');
 assert.equal(await p.inputValue('#modelProfile'),'default');
 await p.check('#s90MultiDocuments input[value="'+id+'"]');
 await p.check('#s90MultiDocuments input[value="'+'b'.repeat(32)+'"]');
 await p.click('.hj-model-trigger');await option.click();
 await p.fill('#q','Compare methods');await p.click('#send');
 await p.waitForFunction(()=>document.querySelector('#s90MultiStatus').textContent==='双模型独立核验');
 assert.equal(requests[1].dual_review,true);
 assert.equal(requests[1].document_ids.length,2);
 await p.check('#s90MultiMatrix');
 await p.fill('#q','Compare hardware');await p.click('#send');
 await p.waitForFunction(()=>!document.querySelector('#s90MultiMatrix').disabled);
 assert.equal(requests[2].dual_review,true);
 assert.equal(requests[2].comparison_format,'matrix');
 await p.click('[data-s90-mode="single"]');
 assert.equal(await p.inputValue('#modelProfile'),'default');
 assert.deepEqual(errors,[]);console.log('PASS dual selection, submission, completion, multi and matrix requests, scope reset');
 }catch(e){console.log(errors,await p.locator('body').innerText());throw e}
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
