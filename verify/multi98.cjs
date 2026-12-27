// Usage: PLAYWRIGHT_MODULE=... node verify/qa100.cjs <local test account file>
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
(async()=>{
 const origin='https://research-agent.top',root=origin+'/v3/';
 const [url,name,password]=fs.readFileSync(process.argv[2],'utf8').trim().split(/\r?\n/);
 assert.equal(new URL(url).origin,origin);
 const b=await chromium.launch({channel:'msedge',headless:true});
 const c=await b.newContext({viewport:{width:963,height:953}});
 const p=await c.newPage(),errors=[];
 try {
   const login=await c.request.post(root+'auth/login',{headers:{origin},data:{name:name.trim(),password:password.trim()},maxRedirects:0});
   assert.equal(login.status(),200);
   p.setDefaultTimeout(15000);
   p.on('pageerror',e=>errors.push(e.message.slice(0,80)));
   p.on('response',r=>{if(r.status()>=400)console.log(r.status(),new URL(r.url()).pathname)});
   await p.route('**/workspace',route=>route.fulfill({json:{ok:true}}));
   await p.goto(root+'ui/chat.html',{waitUntil:'domcontentloaded'});
   await p.waitForSelector('#cloudDocument optgroup[label="文献库"] option',{state:'attached'});
   const opts=await p.locator('#cloudDocument optgroup[label="文献库"] option').evaluateAll(list=>list.map(o=>({id:o.value,title:o.text,filename:o.title})));
   console.log('library',opts.length,opts.slice(0,2).map(o=>o.title));
   assert.ok(opts.length>=2);
   const a=opts.find(o=>o.filename==='1706.03762.pdf')||opts[0];
   const d=opts.find(o=>o.filename==='1910.10683.pdf')||opts.find(o=>o.id!==a.id);
   const r=p.waitForResponse(resp=>resp.url().endsWith('/study/history/'+a.id));
   await p.selectOption('#cloudDocument',a.id);
   assert.equal((await r).status(),200);
   console.log('single history 200',a.title);
   await p.waitForFunction(()=>!document.querySelector('#cloudDocument').disabled);
   await p.fill('#q','单篇草稿');
   await p.click('[data-s90-mode="multiple"]');
   const box=p.locator('#s90MultiDocuments input[type=checkbox]');
   await box.first().waitFor();
   while(await p.locator('#s90MultiSelected button').count()) await p.locator('#s90MultiSelected button').first().click();
   for(const paper of [a,d]){
     await p.fill('#s90MultiSearch',paper.filename);
     await p.check('#s90MultiDocuments input[value="'+paper.id+'"]');
   }
   await p.click('[data-qa="这几篇论文主要讲了什么？"]');
   assert.ok(!await p.isChecked('#s90MultiMatrix'));
   assert.equal(await p.inputValue('#q'),'这几篇论文主要讲了什么？');
   const calls=[];
   await p.route('**/study/ask-multiple',async route=>{
     const body=route.request().postDataJSON();
     calls.push(body);
     if(body.question==='你好'&&!body.comparison)return route.continue();
     return route.fulfill({contentType:'text/event-stream',body:'event: delta\ndata: {"text":"模拟追问回包"}\n\nevent: done\ndata: {}\n\n'});
   });
   for(const q of ['你好','第二篇的方法呢？']){
     await p.fill('#q',q);
     const req=p.waitForResponse(r=>r.url().endsWith('/study/ask-multiple'));
     await p.press('#q','Enter');
     const r=await req;assert.equal(r.status(),200);
     await p.waitForFunction(()=>!document.querySelector('#send').disabled);
     console.log(q,await p.locator('#chat .bot').last().innerText());
     assert.equal(await p.inputValue('#q'),'');
   }
   assert.deepEqual(calls[0].document_ids,calls[1].document_ids);
   assert.equal(await p.locator('#chat .msg').count(),4);
   await p.click('[data-s90-mode="single"]');
   assert.equal(await p.inputValue('#q'),'单篇草稿');
   await p.click('[data-s90-mode="multiple"]');
   assert.equal(await p.locator('#chat .msg').count(),4);
   await p.locator('#s90MultiSelected button').first().click();
   assert.equal(await p.locator('#chat .msg').count(),0);
   console.log('PASS',errors);assert.deepEqual(errors,[]);
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});