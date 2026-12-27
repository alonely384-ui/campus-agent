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
   await p.goto(root+'ui/chat.html?draft=1',{waitUntil:'domcontentloaded'});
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
   await p.route('**/study/ask',route=>route.continue({postData:JSON.stringify({...route.request().postDataJSON(),preview_only:true})}));
   await p.waitForFunction(()=>!document.querySelector('#send').disabled);
   await p.click('#cloudNew');
   for(const q of ['你好','主要内容讲了什么']){
     await p.fill('#q',q);
     const req=p.waitForResponse(r=>r.url().endsWith('/study/ask'));
     await p.click('#send');
     assert.equal((await req).status(),200);
     await p.waitForFunction(()=>!document.querySelector('#send').disabled);
     const reply=p.locator('#chat .msg.bot').last();
     const t=await reply.innerText();
     console.log(q,t.slice(0,105),errors);
     if(q==='你好')assert.ok(!t.includes('下一步'));assert.ok(t.includes(q==='你好'?'你好':'Transformer'));
   }
   const link=p.locator('#chat .ev-open').first();
   assert.ok(!(await link.getAttribute('href')).includes('Provided%20proper'));console.log('proof',await link.getAttribute('href'));
   assert.ok((await link.getAttribute('href')).includes('1706.03762.pdf'));
   await p.locator('#chat .ans-toggle:visible').last().click();
   assert.ok(await p.locator('#chat .ans-fold:visible').count());
   await p.click('[data-s90-mode="multiple"]');
   await p.waitForSelector('#s90MultiDocuments input');
   console.log('multi',await p.locator('#s90MultiDocuments input').count());
   await p.goto(root+'ui/discover.html',{waitUntil:'domcontentloaded'});
   await p.waitForTimeout(1400);
   console.log('discover',await p.locator('#recList .rec-row').count(),await p.locator('#refPaper option').count(),(await p.innerText('#recList')).slice(0,150),errors);
   const last=p.locator('#recList .rec-row').last();
   await last.scrollIntoViewIfNeeded({timeout:4500});
   const rect=await last.boundingBox();
   console.log(rect);
   assert.ok(rect.y+rect.height<=954);
   assert.ok(await p.locator('#refPaper option').count()>=32);
   assert.deepEqual(errors,[]);
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});