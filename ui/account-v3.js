(()=>{
const {name,guest,values,session}=window.hjLogin,raw=window.fetch.bind(window);
const api=(path,body)=>raw('/v3/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Workspace':session},body:JSON.stringify(body),keepalive:JSON.stringify(body).length<16000});
const temp=window.sessionStorage,prefix='v3.'+session+'.', pending=new Set();
function save(key,value){
 if(guest||!/^(hj3|hj|hengjian|campus)[.:\w-]{1,100}$/.test(key))return;
 const work=api('workspace',{key,value}).then(r=>{if(!r.ok)throw Error()}).catch(()=>{let p=document.getElementById('saveAlert');if(!p){p=document.createElement('div');p.id='saveAlert';p.style.cssText='position:fixed;top:0;left:20%;background:#85291d;color:white;padding:8px;z-index:99999';document.body.append(p)}p.textContent='同步失败，请先导出草稿并确认登录状态。'}).finally(()=>pending.delete(work));
 pending.add(work);
}
function scoped(tab){
 const map=new Map(Object.entries(tab?{}:values));
 return {get length(){return map.size},key:i=>[...map.keys()][i]??null,getItem:k=>tab?temp.getItem(prefix+k):map.get(k)??null,
 setItem(k,v){v=String(v);if(tab){temp.setItem(prefix+k,v);return}if(map.get(k)===v)return;map.set(k,v);save(k,v)},
 removeItem(k){if(tab){temp.removeItem(prefix+k);return}map.delete(k);save(k,null)},clear(){for(const k of map.keys())this.removeItem(k)}}
}
Object.defineProperty(window,'localStorage',{value:scoped(false)});
Object.defineProperty(window,'sessionStorage',{value:scoped(true)});
window.fetch=(url,opts)=>{
 const key=typeof url==='string'?url.split('?')[0]:'';
 if(window.hjLogin.seed[key]&&(!opts?.method||opts.method==='GET'))return Promise.resolve(new Response(JSON.stringify(window.hjLogin.seed[key]),{headers:{'Content-Type':'application/json'}}));
 return raw(typeof url==='string'&&/^\/(?!\/|v3\/)/.test(url)?'/v3'+url:url,opts)};
const bc=new BroadcastChannel('hj3-session');
bc.onmessage=()=>location.replace('/v3/');
async function check(){
 try{const r=await raw('/v3/me');if(r.status===401||r.ok&&(await r.json()).session!==session)location.replace('/v3/')}catch{}
}
window.addEventListener('pageshow',e=>{if(e.persisted)check()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)check()});
window.addEventListener('DOMContentLoaded',()=>{
 let user=document.querySelector('a[data-icon="user"],a[aria-label="账户"]');
 if(!user){user=document.createElement('button');user.style.cssText='position:fixed;right:20px;top:12px;z-index:9090';document.body.append(user)}
 user.title=guest?'游客体验':name;user.setAttribute('aria-label','账户');
 user.insertAdjacentHTML('beforeend','<span style="font:13px system-ui;margin-left:5px;max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>');
 user.lastElementChild.textContent=guest?'游客':name;
 const dlg=document.createElement('dialog');
 dlg.style.cssText='margin:auto;padding:28px;border:1px solid #d5e1f2;border-radius:20px;background:#f8fbff;color:#122443;width:min(360px,90vw);box-sizing:border-box;box-shadow:0 22px 90px #102b5130';
 dlg.innerHTML='<strong style="font:600 22px serif"></strong><p style="font:14px/1.8 system-ui"></p><button style="background:#902c23;color:white;padding:9px 18px;border:0;border-radius:9px;cursor:pointer"></button>　<button style="cursor:pointer">返回</button>';
 dlg.querySelector('strong').textContent=guest?'游客体验':name;
 dlg.querySelector('p').textContent=(guest?'游客仅体验公共样例，个人修改不保存。':'项目、书架、写作草稿按账号保存。')+'当前版本提供公开论文题录、星图、全库洞察和编辑器。支持上传 PDF 与单篇 DeepSeek 云端研读，其他模型能力逐步接入。';
 const out=dlg.querySelector('button');out.textContent=guest?'退出体验并登录':'退出登录';
 out.onclick=async()=>{await Promise.allSettled([...pending]);const r=await api('auth/logout',{});if(r.ok){for(const k of Object.keys(temp))if(k.startsWith(prefix))temp.removeItem(k);bc.postMessage('logout');location.replace('/v3/')}else out.textContent='退出失败，请重试'};
 dlg.lastElementChild.onclick=()=>dlg.close();document.body.append(dlg);
 user.addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();dlg.showModal()},true);
});
})();
