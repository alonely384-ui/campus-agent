"""Conservative in-document checks. Never infer a missing cell from a neighboring column."""
import re
import pymupdf

COLUMNS = {
    "dmodel": (r"d[_ ]?model", "d_model"),
    "dff": (r"d[_ ]?ff|前馈网络内层维度", "d_ff"),
    "h": (r"多头注意力|注意力头|attention heads?", "注意力头数 h"),
}
OTHER = re.compile(r"复杂度|参数量|维度是多少个头|原因|机制|计算量|区别|比率|速度|公式|改成|其他|每头|每个头|头维度|为什么|如何|解释|比较|区别|影响|相对|推导|训练步|学习率|dropout|解码器|编码器|不含|假如|如果|除外|除了|[，,;；]|why|compare|except|instead|baseline|without", re.I)


def request(q):
    if OTHER.search(q) or len(q)>85:
        return None
    # Only intercept direct lookups. Leave compound or unfamiliar requests to normal study.
    text=re.sub(r"(?i)transformer|base|big|模型|请问|论文|原文|中的|本文|的|设置|取值|等于|为|是|有|个|头数|几个|多少|什么|几|what|how many|does|have|the|is|model|[.。?？\s]", "", re.sub(r"(?i)d[_ ]?model|d[_ ]?ff|前馈网络内层维度|多头注意力|注意力头数?|attention heads?","",q))
    if text.strip("头"):
        return None
    models=re.findall(r"(?<![a-z])(?:base|big)(?![a-z])",q.lower())
    cols=[k for k,(pattern,_) in COLUMNS.items() if re.search(pattern,q,re.I)]
    if len(models)==len(cols)==1 and re.search(r"几|多少|什么|what|how many|[？?]",q,re.I):
        return models[0],cols[0]


def table(path,q):
    target=request(q)
    if not target:
        return None
    model,col=target
    cells=[]
    with pymupdf.open(path) as doc:
        if len(doc)>100:
            return None
        for p in doc:
            raw=p.get_text()
            if not re.search(r"(?i)\btable\s+\d+",raw) or not re.search(r"(?im)^"+model+r"\s*$",raw):
                continue
            words=[(w[4],(w[0]+w[2])/2,(w[1]+w[3])/2) for w in p.get_text("words")]
            for name,x,y in words:
                if name.casefold()!=model:
                    continue
                row=[(s,u) for s,u,v in words if abs(v-y)<3 and u>x]
                if len(row)<4 or not all(re.fullmatch(r"\d+(?:\.\d+)?[KM]?",s) for s,_ in row):
                    continue
                heads=[(s,u,v) for s,u,v in words if s.casefold()==col and u>x and 6<y-v<420]
                if len(heads)!=1:
                    continue
                _,hx,hy=heads[0]
                labels={s.lower() for s,u,v in words if abs(v-hy)<3 and u>x}
                if not set(COLUMNS)<=labels:
                    continue
                if any(s.lower().startswith("table") and hy<v<y for s,u,v in words):
                    continue
                values=[s for s,u in row if abs(u-hx)<4]
                if len(values)!=1 or not values[0].isdigit() or int(values[0])<=0:
                    continue
                # Both anchors must exist literally, in PDF extraction order.
                span=re.search(r"(?im)^"+model+r"(?:\s+\d+(?:\.\d+)?[KM]?){"+str(len(row))+r"}(?=\s|$)",raw)
                head=re.search(r"(?im)^dmodel\s+dff\s+h\s+dk\s+dv\s+Pdrop\b",raw)
                if not head or not span or head.end()>span.start():
                    continue
                if span[0].split()[1:]!=[s for s,_ in row]:
                    continue
                cells.append((p.number+1,head[0],span[0],values[0]))
    if len(cells)!=1:
        return None
    page,header,row,value=cells[0]
    return ("table_alignment",f"{model} 模型的 {COLUMNS[col][1]} 为 {value}。","按 PDF 表头与该行的横坐标对齐，未用相邻行补值。",
            [(page,header),(page,row)])


def discrepancy(chunks,q):
    if not re.search("BLEU",q,re.I) or OTHER.search(q) or len(q)>85:
        return None
    if re.search("摘要|正文|表格|表 ?[0-9]|abstract|table|base|big|ensemble|集成|提升|差距|最高|最好|相差",q,re.I):
        return None
    rest=re.sub(r"(?i)英法|英德|english.to.(?:french|german)|wmt|20\d\d|翻译|论文|本文|原文|任务|请问|报告|中|的|是|多少|得分|分数|值|结果|bleu|what|was|is|the|score|for|translation|task|[.。?？\s]","",q)
    if rest:
        return None
    langs=[v for k,v in (("英法|english.to.french","French"),("英德|english.to.german","German")) if re.search(k,q,re.I)]
    if len(langs)!=1:
        return None
    pattern=re.compile(r"\bWMT\s+(\d{4})\s+English-\s*to-"+langs[0]+r"\s+translation task,\s+our\s+(?:big\s+)?model\s+[^.!?]{1,105}?BLEU score of\s+(\d+\.\d+)\b",re.I)
    hits={}
    for c in chunks:
        for m in pattern.finditer(c["quote"]):
            hits.setdefault((m[1],m[2]),(c["page"],m[0]))
    if len(hits)!=2 or len({k[0] for k in hits})!=1 or len({p for p,_ in hits.values()})!=2:
        return None
    year=next(iter(hits))[0]
    requested=re.findall(r"(?<!\d)20\d\d(?!\d)",q)
    if requested and set(requested)!={year}:
        return None
    text="；".join(f"第 {p} 页写作 {value}" for (_,value),(p,_) in hits.items())
    return ("metric_disagreement",f"WMT {year} English-to-{langs[0]} 的 BLEU 有两种表述。{text}。",
            "原文措辞或实验条件可能不同，不能据此选定唯一结果。",list(hits.values()))


LABEL=r"([A-Za-z][A-Za-z0-9_./+-]{0,38})"
LOOKUP=re.compile(r"(?:查|请查|查询)?表\s*(\d{1,3})\s*[，,:：]?\s*"+LABEL+r"\s*行\s*[，,]?\s*"+LABEL+r"\s*列(?:的值|数值)?(?:是多少|为多少)?[?？。]?",re.I)


def lookup(path,q):
    """Explicit numbered table, one-token labels and a flat numeric body only."""
    match=LOOKUP.fullmatch(q.strip())
    if not match:
        return None
    number,row,col=match.groups()
    caption=re.compile(r"(?im)^\s*(?:table|表)\s*"+number+r"\s*[:：.]")
    found=[]
    with pymupdf.open(path) as pdf:
        if len(pdf)>100:
            return None
        for page in pdf:
            raw=page.get_text()
            if not caption.search(raw):
                continue
            if len(re.findall(r"(?im)^\s*(?:table|表)\s*\d+\s*[:：.]",raw))!=1:
                return None
            words=[(w[4],(w[0]+w[2])/2,(w[1]+w[3])/2) for w in page.get_text("words")]
            def line(label):
                ys=[y for s,x,y in words if label.casefold()==s.casefold()]
                if len(ys)!=1:
                    return []
                return sorted((w for w in words if abs(w[2]-ys[0])<2.5),key=lambda w:w[1])
            head,values=line(col),line(row)
            if len(head)<3 or len(head)!=len(values) or values[0][0].casefold()!=row.casefold():
                return None
            if not 6<values[0][2]-head[0][2]<280:
                return None
            if any(not re.fullmatch(LABEL,s) for s,x,y in head):
                return None
            if any(not re.fullmatch(r"[+-]?\d+(?:\.\d+)?%?",s) for s,x,y in values[1:]):
                return None
            if any(abs(a[1]-b[1])>5 for a,b in zip(head[1:],values[1:])):
                return None
            if any(b[1]-a[1]<14 for a,b in zip(head,head[1:])):
                return None
            # Reject intervening section labels or second headers.
            if any(not re.fullmatch(r"[+-]?\d+(?:\.\d+)?%?",s) and x>head[1][1]-8
                   for s,x,y in words if head[0][2]+3<y<values[0][2]-3):
                return None
            spans=[]
            for line_items in (head,values):
                m=re.search(r"(?<!\S)"+r"\s+".join(re.escape(w[0]) for w in line_items)+r"(?!\S)",raw)
                if not m or len(re.sub(r"\s","",m[0]))<16 or len(m[0])>510:
                    return None
                spans.append(m)
            if not caption.search(raw).end()<spans[0].start()<spans[1].start():
                return None
            for i,(s,x,y) in enumerate(head[1:],1):
                if s.casefold()==col.casefold():
                    found.append(("table_alignment",f"表 {number} 的 {row} 行、{col} 列为 {values[i][0]}。",
                        "按单层表头与数值行坐标核对，请同时查看原表单位与脚注。",[(page.number+1,m[0]) for m in spans]))
    return found[0] if len(found)==1 else None


def check(path,chunks,q):
    try:
        return lookup(path,q) or table(path,q) or discrepancy(chunks,q)
    except (ValueError,RuntimeError,OSError):
        return None


def bind(result,items):
    mode,conclusion,note,refs=result
    ids=[]
    for page,quote in refs:
        key=f"E{len(items)+1}"
        items.append(dict(id=key,page=page,quote=quote))
        ids.append(f"[{key}]（PDF 第 {page} 页）")
    return f"【结论】{conclusion}\n【依据】"+"、".join(ids)+f"\n【局限】{note}"
