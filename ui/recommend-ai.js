(()=>{
const old=document.getElementById("rec22NextBatchBtn");
if(!old)return;
const button=document.createElement("button");
button.type="button";button.className=old.className;button.textContent="AI 整理推荐理由";
old.after(button);
button.addEventListener("click",async()=>{
 if(!window.hjLogin?.session||window.hjLogin.guest){alert("请登录后使用 AI 整理");return}
 button.disabled=true;button.textContent="正在整理…";
 try{
 const body={request_ai:true,limit:12,batch:window.hjRound||0,query:document.getElementById("rec22Query")?.value||""};
 const paper=document.getElementById("rec22Paper")?.value;
 if(paper)body.paper_ids=[paper];
 const response=await fetch("/recommend22/recommendations",{method:"POST",headers:{"Content-Type":"application/json","X-Workspace":window.hjLogin.session},body:JSON.stringify(body)});
 const data=await response.json();
 if(!response.ok||!data.ai?.used)throw Error("智能整理暂未完成，请稍后重试");
 window.dispatchEvent(new CustomEvent("hj-recommendation-ai",{detail:data}));
 button.textContent="已整理推荐理由";
 }catch(e){button.textContent=e.message}
 finally{button.disabled=false}
});
})()

