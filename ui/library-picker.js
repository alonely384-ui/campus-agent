(() => {
  const dlg=document.createElement('dialog');
  dlg.id='hjMultiPick';
  dlg.setAttribute('aria-labelledby','mpTitle');
  dlg.innerHTML='<header><strong id="mpTitle">从文献库多选</strong><span id="mpCount"></span></header><input id="mpSearch" type="search" aria-label="搜索文献" placeholder="搜索论文标题或文件名" autofocus><div id="mpList"></div><p id="mpInfo" role="status"></p><footer><button type="button" id="mpClear">清空已选</button><button type="button" id="mpCancel">取消</button><button type="button" id="mpApply">确认</button></footer>';
  const css=document.createElement('style');
  css.textContent='#hjMultiPick{width:min(700px,93vw);max-height:88dvh;box-sizing:border-box;border:1px solid #d0dce8;background:#fff;color:#182c45;border-radius:16px;padding:20px;margin:auto;box-shadow:0 18px 60px #142a4633;font:14px/1.5 system-ui}#hjMultiPick[open]{display:flex;flex-direction:column;gap:12px}#hjMultiPick::backdrop{background:#10243c66}#hjMultiPick header,#hjMultiPick footer{display:flex;align-items:center;gap:10px;flex-wrap:wrap}#mpTitle{font-size:18px}#mpCount{margin-left:auto}#mpClear{margin-right:auto}#mpList{max-height:52dvh;overflow:auto;overscroll-behavior:contain}#mpList label{display:flex;gap:12px;align-items:center;padding:10px;border-bottom:1px solid #e5ebf1;cursor:pointer;overflow-wrap:anywhere}#mpList label:has(:checked){background:#eaf4f4}#mpList small{display:block;color:#526a80}#mpList input{appearance:auto;width:17px;height:17px;flex:none;accent-color:#204e58}#mpInfo{margin:0;font-size:13px;color:#506080}#mpSearch,#hjMultiPick button,.hjSelectMany{font:inherit;border-radius:8px;padding:8px 12px;border:1px solid #c4d0dc;background:white;color:#173452;cursor:pointer}#mpSearch{width:100%;box-sizing:border-box;cursor:text}#hjMultiPick #mpApply,body button.hjSelectMany{background:#204e58;color:white;border:1px solid #204e58;font-size:14px;font-weight:600}';
  document.head.append(css);
  document.body.append(dlg);
  const el=id=>dlg.querySelector('#'+id);
  window.hjPickMany=(rows,initial,max,apply)=>{
    const selected=new Set(initial),search=el('mpSearch'),list=el('mpList');
    search.value='';
    const update=()=>{
      el('mpCount').textContent='已选 '+selected.size+' / '+max;
      el('mpApply').textContent='确认使用 '+selected.size+' 篇';
      el('mpInfo').textContent=selected.size>=max?'已达上限，请先取消不需要的论文。':'可跨搜索多选。确认后替换本页原有选择。';
    };
    function render(){
      list.replaceChildren();
      const q=search.value.trim().toLowerCase();
      for(const row of rows){
        if(!(row.title+' '+row.name).toLowerCase().includes(q))continue;
        const label=document.createElement('label'),check=document.createElement('input'),title=document.createElement('span'),meta=document.createElement('small');
        check.type='checkbox';check.value=row.id;check.checked=selected.has(row.id);
        title.textContent=row.title;meta.textContent=row.name;title.append(meta);
        check.onchange=()=>{
          if(check.checked && selected.size>=max)check.checked=false;
          if(check.checked)selected.add(row.id);else selected.delete(row.id);
          update();
        };
        label.append(check,title);list.append(label);
      }
      if(!list.childElementCount)list.textContent=rows.length?'没有匹配的论文，请更换关键词。':'文献库尚未加载，请稍后重新打开。';
      update();
    }
    search.oninput=render;
    el('mpClear').onclick=()=>{selected.clear();search.value='';render();};
    el('mpCancel').onclick=()=>dlg.close();
    el('mpApply').onclick=()=>{apply([...selected]);dlg.close();};
    render();dlg.showModal();search.focus();
  };
})();