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
   await p.click('[data-s90-mode="multiple"]');
   const box=p.locator('#s90MultiDocuments input[type=checkbox]');
   await box.first().waitFor();
   console.log('multi options',await box.count());
   for(const paper of [a,d]){
     await p.fill('#s90MultiSearch',paper.filename);
     await p.check('#s90MultiDocuments input[value="'+paper.id+'"]');
   }
   assert.equal((await p.innerText('#s90MultiCount')).trim(),'2 / 8');
   const result=await p.evaluate(async ids=>{
     const res=await fetch('/v3/study/selection/validate',{method:'POST',headers:{'Content-Type':'application/json','X-Workspace':window.hjLogin.session},body:JSON.stringify({document_ids:ids,question:'attention model'})});
     const obj=await res.json();
     return [res.status,obj.model_calls,new Set((obj.evidence||[]).map(e=>e.document_id)).size];
   },[a.id,d.id]);
   console.log('validate HTTP/model calls/papers with evidence',result);
   assert.deepEqual(result,[200,0,2]);
   assert.deepEqual(errors,[]);
   console.log('PASS');
 }catch(e){console.log(e.message.slice(0,280),errors,await p.locator('#cloudStatus').textContent({timeout:1000}).catch(()=>''));process.exitCode=1}
 finally{await c.request.post(root+'auth/logout',{headers:{origin},data:{}}).catch(()=>{});await b.close()}
})();