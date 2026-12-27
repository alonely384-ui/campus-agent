// Usage: node verify/read95.cjs /path/to/legacy/data [public]
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const live=process.argv[3]==='public', base=live?'https://research-agent.top':'http://127.0.0.1:18222';
const prefix=live?'/v3':'',data=process.argv[2],filename='1607.06450v1.pdf';
const cache=JSON.parse(fs.readFileSync(path.join(data,'meta/translations/1607.06450v1.json'),'utf8'));
const ui=path.resolve(__dirname,'../ui');
(async()=>{
 const b=await chromium.launch({channel:'msedge',headless:true});
 const c=await b.newContext({viewport:{width:1440,height:950}}),p=await c.newPage();
 try{
 const errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log('JS',e.message.slice(0,130))});
 p.setDefaultTimeout(7500);
 if(live)assert.equal((await c.request.post(base+'/v3/auth/guest',{headers:{origin:base},data:{}})).status(),200);
 await c.route('**/*',async r=>{
  const u=new URL(r.request().url()),k=decodeURIComponent(u.pathname).replace(/^\/v3\//,'/');
  if(u.origin!==base)return r.abort();
  if(k.endsWith('/translation'))return r.fulfill({json:cache});
  if(k.endsWith('/translate')||k==='/translate/selection')return r.abort();
  if(live)return r.continue();
  if(k.startsWith('/ui/')){
   const file=path.resolve(ui,k.slice(4));
   if(!file.startsWith(ui+path.sep)||!fs.existsSync(file))return r.fulfill({status:404});
   if(k.endsWith('.html'))return r.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync(file,'utf8').replace('<head>','<head><script>window.hjLogin={guest:true,name:"test",session:"fixture",values:{},seed:{}};</script>')});
   return r.fulfill({path:file});
  }
  if(k.endsWith('/download'))return r.fulfill({path:path.join(data,'papers',filename),contentType:'application/pdf'});
  if(k.startsWith('/papers/')||k==='/reader/papers')return r.fulfill({json:{files:[{filename,title:'Layer Normalization',id:'public/'+filename,public:true,public_key:filename}]}});
  if(k.endsWith('/structure'))return r.fulfill({json:{title:'Layer Normalization',sections:[],figures:[],tables:[],formulas:[],references:[]}});
  if(k.endsWith('/layout'))return r.fulfill({json:{mode:'single-column',sampled_pages:1,total_pages:10,pages:{}}});
  return r.fulfill({json:{guest:true,folders:[],items:[],bookmarks:[],annotations:[]}});
 });
 await p.goto(base+prefix+'/ui/reader.html?paper='+(live?'1607.06450.pdf':filename),{waitUntil:'domcontentloaded'});
 await p.waitForSelector('.page[data-ready="1"]',{timeout:17000});
 await p.waitForTimeout(500);
 await p.click('#transToggle');
 await p.waitForSelector('#transBody .tpage[data-page="10"]');
 const settle=()=>p.waitForTimeout(850);
 await settle();
 const at=()=>p.evaluate(()=>['#viewer','#transBody'].map((sel,i)=>{
   const el=document.querySelector(sel),y=el.getBoundingClientRect().top+(i?13:el.clientHeight*.25);
   return Number([...el.querySelectorAll(i?'.tpage':'.page')].find(e=>{const r=e.getBoundingClientRect();return r.top<=y&&r.bottom>y})?.dataset.page);
 }));
 const go=async (i,n)=>{
   await p.evaluate(([i,n])=>{const el=document.querySelector(i?'#transBody':'#viewer'),target=el.querySelector((i?'.tpage':'.page')+'[data-page="'+n+'"]');
    el.scrollTop+=target.getBoundingClientRect().top-el.getBoundingClientRect().top+target.offsetHeight*.32-(i?12:el.clientHeight*.25);
   },[i,n]);await settle();
 };
 const pages=await p.locator('#transBody .tpage').evaluateAll(a=>a.map(e=>Number(e.dataset.page)));
 assert.deepEqual(pages,Array.from({length:10},(_,i)=>i+1));console.log('10 real cached pages ordered');
 await go(0,3);console.log('PDF → CN',await at());assert.deepEqual(await at(),[3,3]);
 await go(1,6);console.log('CN → PDF',await at());assert.deepEqual(await at(),[6,6]);
 await p.click('#transSyncBtn');await go(1,4);assert.deepEqual(await at(),[6,4]);await p.click('#transSyncBtn');
 await p.click('#transCloseBtn');await settle();await p.click('#transToggle');await settle();console.log('reopen',await at());assert.deepEqual(await at(),[6,6]);
 for(const theme of ['comfort','research']){
   if(theme==='research'){await p.click('#d22MoreBtn');await p.click('#d22MenuTheme');await settle()}
   await p.click('#d22MoreBtn');await p.click('#d22MenuImm');await settle();
   assert.ok(await p.isVisible('#d22ImmExit')); assert.ok(!await p.isVisible('header.topbar'));
   console.log(theme,'immersive',await at());
   if(theme==='comfort')await p.keyboard.press('Escape');else await p.click('#d22ImmExit');
   await settle();assert.ok(await p.isVisible('header.topbar'));assert.deepEqual(await at(),[6,6]);
 }
 if(!live){
   await p.evaluate(()=>{window.EventSource=class{
     constructor(url){window.currentStream=this;this.pages=new URL(url,location.href).searchParams.get('pages').split(',').map(Number)}
     close(){}
     send(payload){this.onmessage({data:JSON.stringify(payload)})}
   }});
   await p.click('#transAllBtn');
   const order=await p.evaluate(()=>window.currentStream.pages);
   assert.equal(order[0],6);
   await p.evaluate(()=>{const st=window.currentStream;
     st.send({type:'page',page:st.pages[0],cached:true,markdown:'测试缓存',done:1,total:st.pages.length});
     st.send({type:'error',page:st.pages[1],message:'模拟额度限制'});
     st.send({type:'done'});
   });
   await p.click('#transResumeBtn');
   assert.deepEqual(await p.evaluate(()=>window.currentStream.pages),order.slice(2));
   await p.click('#transStopBtn');
   await p.click('#transRetryBtn');
   assert.deepEqual(await p.evaluate(()=>window.currentStream.pages),[order[1]]);
   await p.click('#transStopBtn');
   console.log('current first, interruption, resume, retry OK');
 }
 assert.deepEqual(errors,[]);console.log('PASS');
 }catch(e){console.log(e.message.slice(0,500));console.log(await p.evaluate(()=>document.body.innerText.slice(0,230)));process.exitCode=1}
 finally{await b.close()}
})();