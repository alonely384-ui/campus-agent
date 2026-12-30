# 衡简 · 科研文献研读与写作助手

读到「Transformer Big 比 Base 高 1.1 分」时，你会怎么核对？先看任务和指标，再找出原文的页码与表号。

**衡简**把论文阅读、跨篇比较和写作放在同一个工作台里。选定文献后，研究者可以沿着回答里的出处返回 PDF，核对实验条件，再把查过的数据整理成图表或综述。

[在线体验](https://research-agent.top/v3/) · [浏览 V3 源码](https://github.com/alonely384-ui/campus-agent/tree/hengjian-v3) · [下载 V3 完整 ZIP](https://github.com/alonely384-ui/campus-agent/archive/refs/heads/hengjian-v3.zip) · [本地启动](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/README.md#本地启动)

## 单篇与多篇双模型核验

登录后，在智能问答中选择一篇论文或 2–8 篇论文，切换到 **DeepSeek + Gemini**。两路模型读取同一组证据，系统核对摘录、页码及部分实验条件。遇到分歧，可打开原文，确认数字对应的模型和实验设置。

例如，选中 LoRA 论文，问「在 r = 4 的检查点压缩示例里，作者只适配了哪两个投影矩阵？」再追问「这个条件适用于文中所有实验吗？」核对答案有没有把一个示例推广到全文。

双模型默认关闭。离线演示不调用真实模型。启用前请阅读[服务端配置、费用与验收方法](DUAL_REVIEW.md)。两路回答一致仍需核对原文。

## 从一条结论回到原文

打开《Attention Is All You Need》V7，先看摘要中的翻译成绩，再打开阅读器侧栏的「表格」，选择 **Table 2**。第 8 页的表头给出了任务和指标，表格中的两行数据决定了这句话可以怎么写。

| WMT 2014 英译德 | BLEU |
| --- | ---: |
| Transformer Base | 27.3 |
| Transformer Big | 28.4 |

两者相差 **1.1 个 BLEU 点**。这个结论限定在论文报告的英译德任务上。数据来自原论文，团队未独立复现实验。[查看第 8 页](https://arxiv.org/pdf/1706.03762v7#page=8)

![单篇研读的证据卡，包含原文片段、页码和打开原文入口](https://raw.githubusercontent.com/alonely384-ui/campus-agent/hengjian-v3/docs/evidence.png)

在「写作助手 → 数据可视化」导入 [示例 CSV](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/examples/01-Transformer原论文表2-英德BLEU.csv)，选择柱状图，在图注中写明版本、页码和表号。浏览器使用 ECharts 绘图，这一步无需模型服务。

## 阅读器里的图、表和公式

左侧目录支持按章节、图注、表题和公式候选页跳转。公式导航依据 PDF 文本层中的数学符号和行特征生成，数字表示候选行数。遇到扫描件、跨行公式或复杂排版，请对照原页核实。

![衡简阅读器在第 4 页展示两种注意力机制，左侧可切换章节、表格、公式和插图](https://raw.githubusercontent.com/alonely384-ui/campus-agent/hengjian-v3/docs/reader.png)

## 多篇论文如何一起读

| 研究任务 | 在衡简里怎么做 | 需要核对什么 |
| --- | --- | --- |
| 比较两篇方法 | 选中论文，先分别概述，再问「第二篇如何评估？」 | 文献编号对应哪篇文章，评估用的是什么数据集 |
| 梳理研究方向 | 在领域洞察中设定问题，查看阅读计划、对比表和待核项 | 不同实验的硬件、训练阶段与评价指标能否比较 |
| 追踪引用关系 | 从引用星图选中论文，沿连线查看相关工作 | 图谱关系对应的引用语境 |
| 起草相关工作 | 在写作助手中选择材料，用文献编号回查草稿中的论断 | 数值、适用条件和每句话的依据 |

![引用星图中选中一篇论文后，右侧显示关联文献](https://raw.githubusercontent.com/alonely384-ui/campus-agent/hengjian-v3/docs/graph.png)

## 证据如何进入回答

- **单篇问答**支持短文直读和长文分段检索。长文可在 BM25 等通道上加入本地 E5 语义向量和候选重排。[检索实现](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/cloud_study.py)
- **多篇研读**先检查选文权限、文档标识和版本。普通问答在预算内使用所选全文，超出预算后逐篇检索，并保留上一轮的相关线索。返回结果时检查引用编号与文献归属。[范围校验](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/multi_scope.py) · [问答与追问](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/multi_study.py)
- **领域洞察与写作**使用带编号的证据组织综述和草稿。证据不足的内容需要复核，研究创新性还要通过查新和实验验证。[综述生成](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/insight_service.py) · [写作与核查](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/writing_service.py)

在线入口提供游客体验。历史结果用于回看已保存的分析，实时生成取决于服务端模型配置。

## 本地启动

[下载 V3 ZIP](https://github.com/alonely384-ui/campus-agent/archive/refs/heads/hengjian-v3.zip)，完整解压后进入含 `run_demo.py` 的目录。使用 Python 3.11 或 3.12，在 Windows PowerShell 运行以下命令。

~~~powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe run_demo.py
~~~

在 macOS 或 Linux 使用以下命令。

~~~bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python run_demo.py
~~~

浏览器打开 [本机工作台](http://127.0.0.1:18985/v3/)，点击 **游客体验**。结束时在终端按 Ctrl + C。

### 第一次打开可以试什么

1. 在首页「继续研究」里打开《Attention Is All You Need》。本地示例将目录名 `1706.03762.pdf` 关联到随包提供的 V7。进入阅读器后，点左侧「表」并选择 Table 2，核对第 8 页的英译德成绩。
2. 在文献库中搜索 `Attention Is All You Need`，点击「详情」。引用星图使用 38 篇题录的快照，其中随包默认关联全文的是这篇 Transformer 论文。
3. 打开写作助手的「实验数据图表」，上传 `examples/` 中以 `01-` 开头的 CSV，选择柱状图并生成图表。检查两行数据 27.3 和 28.4。

演示入口仅监听本机，数据保存在 `local-data/demo/`。模型接口在此入口关闭。领域洞察的三篇人工示范可到[在线工作台](https://research-agent.top/v3/)选择「游客体验 → 领域洞察 → 查看人工示范」。历史示范和实时模型生成分别标识。

### 已有早期 ZIP

如果目录中有 `site_v3.py` 和 `examples/1706.03762v7.pdf`，但没有 `run_demo.py`，可下载 [启动脚本](https://github.com/alonely384-ui/campus-agent/raw/refs/heads/hengjian-v3/run_demo.py) 放在项目根目录，并将 [公开文件清单](https://github.com/alonely384-ui/campus-agent/raw/refs/heads/hengjian-v3/examples/public-files.json) 放进 `examples/` 后按上文启动。早期版本中的阅读器和题录字段可能不同，完整体验请使用新版 ZIP。

### 独立服务配置

开发者可以将 `site_v3.app` 挂载到 `/v3`。配置在模块导入时读取，需先创建存储目录并配置下表中的环境变量。公开文件清单中的相对路径以项目根目录为基准。演示入口为独立的本地配置，云端模型接入请使用独立服务环境。

| 配置 | 用途 |
| --- | --- |
| `HJ_STORAGE`、`HJ_DATABASE` | 本地文件目录和 SQLite 数据库路径 |
| `HJ_ORIGIN` | 与浏览器访问地址的协议、主机和端口一致 |
| `HJ_PUBLIC_FILES` | 公开 PDF 清单路径，每项包含 filename 与 path。public.json 提供目录及图谱快照 |
| `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY` | 服务端模型接口、模型名与访问密钥 |
| `HJ_RETRIEVAL=hybrid` | 切换到旧版单篇混合检索 |

## 源码与验证

本版整合本地源码快照 `7498647` 与阅读器增量 `993a5c8`。入口为 [site_v3.py](site_v3.py)，页面位于 [ui](ui/)。[示例目录](examples/) 含文档版本、扫描件和绘图数据，标注为模拟的数据只用于检验绘图功能。

可在虚拟环境运行 `python -m pytest --ignore=verify` 检查项目测试，或用 `node verify/writing-local-unit.cjs` 检查本地绘图逻辑。浏览器验证脚本依赖 Playwright，外部演示材料由 `HJ_DEMO_DIR` 指定。[验证记录](verify/) 反映原测试环境。已在 Windows、Python 3.12 和 Chromium 环境验证本地演示入口的游客访问、PDF 渲染、详情、星图与 CSV 制图。云端生成和账号权限测试另行开展。
