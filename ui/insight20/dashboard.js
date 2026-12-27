window.InsightBoard=(()=>{
const $=id=>document.getElementById(id);
const colors=['#244d80','#598ab8','#88b3bc','#bc9358','#ac5045','#8394b0','#6b7d79','#a5aabc'];
const add=(p,tag,text)=>{const e=document.createElement(tag);e.textContent=text;p.append(e);return e};
function row(box,p){
 const file=HJ.graphNodes.find(n=>n.id===p.id)?.copies?.[0]||HJ.files.find(f=>f.title===p.title)?.filename;
 const item=add(box,file?'a':'div','');if(file)item.href=HJ.read(file);
 add(item,'strong',p.title);add(item,'small',[p.year,p.category,file?'阅读 ↗':''].filter(Boolean).join(' · '));
}
function open(label,papers){
 const d=$('chartPapers'),box=d.querySelector('div');
 box.replaceChildren();d.querySelector('strong').textContent=label+' · '+papers.length+' 篇';
 papers.forEach(p=>row(box,p));d.showModal()
}
function clues(items,loaded){
 const box=$('clues');box.replaceChildren();
 const labels={recent_cited:'新近被引',bridge:'跨组桥接',island:'独立论文'};
 const sorted=Object.keys(labels).map(k=>items.find(p=>p.kind===k)).filter(Boolean);
 for(const it of sorted)row(box,{...it,category:labels[it.kind]});
 if(!sorted.length)add(box,'p',loaded?'该范围暂无匹配线索。':'暂无前沿数据。')
}
let line,pie;
const resize=()=>{if($('yearGraph').clientWidth){line?.resize();pie?.resize()}};
const observer=new ResizeObserver(resize);
function draw(data){
 const years=data.timeline||[],papers=data.citable||[];
 const groups=new Map();
 for(const p of papers){const key=p.category||'未分类';if(!groups.has(key))groups.set(key,[]);groups.get(key).push(p)}
 const topics=[...groups].sort((a,b)=>b[1].length-a[1].length).map(([name,list])=>({name,value:list.length}));
 if(!window.echarts){$('yearGraph').textContent=years.map(y=>y.year+' 年 · '+y.count+' 篇').join(' / ');$('topicGraph').textContent=topics.map(t=>t.name+' · '+t.value+' 篇').join(' / ');return}
 if(!line){
  line=echarts.init($('yearGraph'));pie=echarts.init($('topicGraph'));
  observer.observe($('yearGraph'));observer.observe($('topicGraph'));
 }
 const common={animationDuration:360,tooltip:{renderMode:'richText',confine:true},textStyle:{color:'#465b77',fontFamily:'Microsoft YaHei, sans-serif'}};
 line.setOption({...common,grid:{top:23,left:32,right:24,bottom:32},
 xAxis:{type:'category',data:years.map(y=>y.year),boundaryGap:false,axisLine:{show:false},axisTick:{show:false}},
 yAxis:{type:'value',minInterval:1,splitLine:{lineStyle:{color:'#dde6f1',type:'dashed'}}},
 series:[{type:'line',name:'发表篇数',smooth:.24,symbol:'circle',symbolSize:9,lineStyle:{color:colors[0],width:2.5},itemStyle:{color:colors[0],borderColor:'white',borderWidth:2},areaStyle:{color:new echarts.graphic.LinearGradient(0,0,0,1,[{offset:0,color:'#8ab5e4aa'},{offset:1,color:'#e8f2ff18'}])},data:years.map(y=>({value:y.count,name:y.year+' 年'}))}]},true);
 line.off('click');line.on('click',e=>{const y=years[e.dataIndex];if(y)open(y.year+' 年',y.papers)});
 const keys=$('topicKeys');keys.replaceChildren();
 topics.forEach((t,i)=>{
  const b=add(keys,'button','');b.style.setProperty('--dot',colors[i%colors.length]);
  add(b,'span',t.name);add(b,'b',t.value);b.onclick=()=>open(t.name,groups.get(t.name))
 });
 pie.setOption({...common,color:colors,
 series:[{type:'pie',radius:['55%','82%'],center:['50%','50%'],label:{show:false},itemStyle:{borderWidth:3,borderColor:'#fbfcff',borderRadius:4},data:topics}],
 graphic:[{type:'text',left:'center',top:'center',style:{text:papers.length+' 篇',fill:'#1d3657',font:'bold 17px Georgia'}}]},true);
 pie.off('click');pie.on('click',e=>open(e.name,groups.get(e.name)));
 const choices=$('chartChoices');choices.replaceChildren();
 for(const t of topics)add(choices,'button',t.name+' · '+t.value).onclick=()=>open(t.name,groups.get(t.name));
 for(const y of years)add(choices,'button',y.year+' 年 · '+y.count).onclick=()=>open(y.year+' 年',y.papers)
}
return {draw,clues,resize}
})();
