import {currentProvider,providerLabels,supportsGemini} from './ui-core/providers.js';
(()=>{
const root=new URL('.',import.meta.url);
const picker=document.querySelector('#modelProfile');
if(!picker)return;
const lead=document.querySelector('#deepLead');
const host=document.createElement('div');host.className='hj-model';
picker.before(host);host.append(picker);picker.classList.add('hj-native-model');
const button=document.createElement('button');button.type='button';button.className='hj-model-trigger';button.ariaLabel='选择模型';button.setAttribute('aria-expanded','false');host.append(button);
const menu=document.createElement('div');menu.className='hj-model-menu';menu.hidden=true;menu.setAttribute('role','menu');host.append(menu);
const icons={deepseek:'deepseek-color.svg',gemini:'gemini-color.svg'};
function badge(kind){return '<img alt="" src="'+new URL('assets/hengjian/'+icons[kind],root).href+'">'}
function value(){return currentProvider(picker.value,lead?.value||'deepseek')}
function render(){
 const id=value(),name=providerLabels[id];
 button.innerHTML=(icons[id]?badge(id):id==='dual'?badge('deepseek')+badge('gemini'):'')+'<span>'+name+'</span><i>⌄</i>';
 button.title=picker.selectedOptions[0]?.textContent||'选择模型';
}
let profiles=null;
function drawMenu(){
 menu.replaceChildren();
 const entries=[['deepseek','DeepSeek','default','deepseek'],['gemini','Gemini','deep','gemini'],['dual','DeepSeek + Gemini','deep','deepseek'],['local','本地研读','local',null]];
 for(const [id,label,profile,leader] of entries){
 const option=[...picker.options].find(x=>x.value===profile),info=profiles?.find(x=>x.id===profile);
 const single=!!window.StudyCloud;
 if(single && id==='gemini')continue;
 const row=document.createElement('button');row.type='button';row.setAttribute('role','menuitem');row.className='hj-model-option';
 row.disabled=!option||option.disabled||(id==='gemini'&&!supportsGemini(profiles||[]));
 row.innerHTML=(icons[id]?badge(id):id==='dual'?badge('deepseek')+badge('gemini'):'')+'<span>'+label+'<small></small></span>';
 row.querySelector('small').textContent=profile==='deep'?(info?.available?'双模型核验 · 最多4次':'双模型核验 · 当前未启用'):(info?.status||'读取模型状态中');
 if(single && id==='dual'){
   row.disabled=!option||option.disabled;
   row.querySelector('small').textContent=row.disabled?'双模型未配置':'双模型 2 次 · 复审最多共 4 次';
 }
 row.onclick=()=>{picker.value=profile;if(lead&&leader){lead.value=leader;lead.dispatchEvent(new Event('change',{bubbles:true}))}picker.dispatchEvent(new Event('change',{bubbles:true}));menu.hidden=true;button.setAttribute('aria-expanded','false');render()};
 menu.append(row)
 }
}
button.onclick=()=>{drawMenu();menu.hidden=!menu.hidden;button.setAttribute('aria-expanded',String(!menu.hidden))};
document.addEventListener('click',e=>{if(!host.contains(e.target)){menu.hidden=true;button.setAttribute('aria-expanded','false')}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){menu.hidden=true;button.setAttribute('aria-expanded','false')}});
picker.addEventListener('input',render);picker.addEventListener('change',render);lead?.addEventListener('change',render);
new MutationObserver(render).observe(picker,{subtree:true,childList:true,attributes:true});
HJ.once('/model-profiles').then(d=>{profiles=d.profiles;render()}).catch(()=>{});
render();
})();
