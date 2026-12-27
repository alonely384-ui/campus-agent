# 衡简 · Hengjian

**面向科研文献的 AI 研读与写作工作台**

读论文做综述时，最难保留下来的往往是结论背后的条件。两篇论文用的是同一套数据吗？一段回答说的「第二篇」究竟是哪篇？草稿里的数字能回到原文哪一页？

衡简让研究者先选定文献，再向这组材料提问。回答保留文献归属、页码和原文片段，方便读者回到 PDF 核实。核对后的材料可以用于跨篇比较、领域综述、写作和绘图。

**[在线体验](https://research-agent.top/v3/) · [浏览 V3 源码](https://github.com/alonely384-ui/campus-agent/tree/hengjian-v3) · [下载 V3 完整 ZIP](https://github.com/alonely384-ui/campus-agent/archive/refs/heads/hengjian-v3.zip) · [本地安装](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/README.md#本地启动)**

> **版本选择**　最新研读工作台在 `hengjian-v3` 分支。若上方显示 `main`，绿色 Code 按钮默认下载经典版。请使用上面的 V3 下载链接获取新版。[经典版说明](README-classic.md)

[上手示例](#上手示例) · [联合研读](#联合研读) · [研究与写作](#研究与写作) · [系统架构](#系统架构) · [源码与运行](#源码与运行) · [验证与边界](#验证与边界)

## 上手示例

> Transformer Big 比 Base 高 1.1 分，这个数字从哪里来？

1. 打开《Attention Is All You Need》V7，在阅读器左侧选择「表格」→「Table 2」，跳到第 8 页。
2. 看 WMT 2014 英译德这一列。原论文报告的 BLEU 分数分别为 28.4 和 27.3，相差 **1.1 个 BLEU 点**。
3. 把[示例 CSV](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/examples/01-Transformer原论文表2-英德BLEU.csv)导入写作助手，生成柱状图，在图注里注明任务、版本和表号。[原论文第 8 页](https://arxiv.org/pdf/1706.03762v7#page=8)

![衡简阅读器的章节、表格、公式和图注导航](https://raw.githubusercontent.com/alonely384-ui/campus-agent/hengjian-v3/docs/reader.png)

*阅读器中的第 4 页展示两种注意力机制。左侧的「表」「公式」「图」可以直接跳到候选页。上例的 Table 2 位于第 8 页。*

想先试一次绘图，可以直接复制下面两行模型数据和表头，粘贴到「写作助手 → 数据可视化」，选择柱状图并填写图注。CSV 由浏览器解析，ECharts 负责绘图。

~~~csv
模型,WMT14英德BLEU
Transformer Base,27.3
Transformer Big,28.4
~~~

示例图注可写为「WMT 2014 英译德任务中，Transformer Big 的 BLEU 比 Base 高 1.1 分。数据摘自原论文 V7 第 8 页表 2，未进行独立复现。」

## 联合研读

把《Attention Is All You Need》和《Language Models are Few-Shot Learners》按顺序选为第 1、2 篇。以下是可以直接使用的提问示例。

| 操作 | 提问 | 检查重点 |
| --- | --- | --- |
| 第一轮概述 | 分别概述两篇论文的核心方法，每篇给出一处原文依据。 | 点击来源，检查论文标题和页码 |
| 第二轮追问 | 刚才提到的第二篇，具体是如何评估的？ | 核对回答是否聚焦 GPT-3，查阅不同样本设置下的提示条件 |
| 跨篇比较 | 按研究目标、任务、评价指标和局限逐项对比。 | 找出无法直接比较的实验条件，保留缺失项 |

![单篇研读的证据卡，包含原文片段、页码和打开原文入口](https://raw.githubusercontent.com/alonely384-ui/campus-agent/hengjian-v3/docs/evidence.png)

*单篇证据卡示例。点击「打开原文」后，还要查看段落上下文、表头、脚注和对照组。*

普通多篇问答支持选择 **2–8 篇**。后端会校验文献访问权限和版本，并按选文组合保存历史。短材料在上下文预算内使用所选全文。长材料按论文分别检索，结合最近的问题和上轮证据，减少某一篇占满上下文的情况。

## 研究与写作

| 功能 | 研究者可以完成的任务 | 结果如何核对 |
| --- | --- | --- |
| 论文阅读 | 通过目录、表题、图注和公式候选页定位原文 | 回到 PDF 检查版本、版式和符号 |
| 引用星图 | 从一篇论文沿引用关系寻找相关工作 | 打开文献，判断引用的语境和作用 |
| 领域洞察 | 以「显存受限时如何选型」为例，整理量化、稀疏计算与参数高效微调研究 | 分开看训练与推理，核对硬件、精度和待核项 |
| 写作助手 | 按研究主题整理相关工作，生成带文献编号的草稿与实验计划 | 对照证据审查数值、引用归属和计划语气 |
| 数据可视化 | 从 CSV 生成图表、图注与三线表 | 回查原表或实验记录，区分模拟数据与实测数据 |

![引用星图选中论文后，右侧展示关联文献与阅读入口](https://raw.githubusercontent.com/alonely384-ui/campus-agent/hengjian-v3/docs/graph.png)

领域洞察和写作起草各自最多接收 **20 篇**材料。领域报告会标明选读范围。研究者可以优先复核证据不足的条目，再决定是否扩大检索范围或设计新实验。

## 系统架构

~~~mermaid
flowchart TD
    U["浏览器 · 选文与提问"] --> API["FastAPI · Pydantic 请求校验"]
    API --> S["检查访问权限、文档标识与版本"]
    S --> P["PyMuPDF · 提取带页码的文本窗口"]
    P --> A["单篇问答 · 检索相关文段"]
    P --> B["普通多篇问答 · 全文或逐篇检索"]
    P --> C["领域洞察与写作 · 按任务选取证据"]
    A --> M["大模型根据材料组织回答或草稿"]
    B --> M
    C --> M
    M --> V["按任务检查引用、文献归属或数值"]
    V --> R["展示出处与待核内容"]
    R --> PDF["研究者回到 PDF 核对"]
~~~

### 不同问题怎样选择材料

- **单篇问答**默认使用词项重叠检索。配置 `HJ_RETRIEVAL=hybrid` 后，系统以加权倒数排名融合（RRF）合并 BM25 与哈希向量检索的排序。[检索入口](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/cloud_study.py) · [排序实现](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/legacy_rag_bridge.py)
- **多篇问答**把来源编号关联到选定文档。逐项比较模式会解析对比表结构，检查引用是否属于对应文献。[选文校验](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/multi_scope.py) · [多篇问答](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/multi_study.py) · [对比表校验](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/comparison_contract.py)
- **综述与写作**按任务组织证据。领域综述标出待核项，写作模块使用文献编号检查草稿中的引用和数值。[领域洞察](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/insight_service.py) · [写作服务](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/writing_service.py) · [数值核对](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/numeric_validation.py)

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

## 源码与运行

使用 Git 获取最新研读工作台时，请指定 V3 分支。

~~~bash
git clone --branch hengjian-v3 --single-branch https://github.com/alonely384-ui/campus-agent.git hengjian
cd hengjian
~~~

[查看 V3 运行环境与服务配置](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/README.md#独立服务配置)

| 从哪里开始读代码 | 主要内容 |
| --- | --- |
| [site_v3.py](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/site_v3.py) | 应用入口、会话、路由注册与页面资源 |
| [ui/](https://github.com/alonely384-ui/campus-agent/tree/hengjian-v3/ui) | 原生 HTML、CSS、JavaScript，含阅读器、问答、领域洞察和写作工作台 |
| [legacy_read.py](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/legacy_read.py) · [reader.html](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/ui/reader.html) | 表题与图注识别、公式候选行和页码跳转 |
| [examples/](https://github.com/alonely384-ui/campus-agent/tree/hengjian-v3/examples) | V1、V7、扫描版 PDF 和绘图 CSV |
| [verify/](https://github.com/alonely384-ui/campus-agent/tree/hengjian-v3/verify) | 浏览器验证脚本和原测试环境的记录 |

## 验证与边界

- **可直接核查的记录**包括论文列表筛选、CSV 绘图、三线表与图注追加、综述选文和缺少模型配置时的提示。[写作工作台记录](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/verify/studio21-e2e-results.json) · [综述工作台记录](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/verify/insight20-e2e-results.json)
- **自动化测试范围**与分支有关。经典版的 GitHub Actions 运行结果对应 `main`。V3 可从选文范围、跨篇引用和写作校验用例入手。[选文测试](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/test_multi_scope.py) · [多篇测试](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/test_multi_study.py) · [写作测试](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/test_writing_service.py)
- **阅读与判断**需要结合原文。公式导航利用 PDF 文本层识别候选行，扫描件与复杂排版可能漏检。引用能定位到某页，也需要读者判断该页能否支撑论断。历史记录与人工示范按页面标识阅读。

[源码许可协议](LICENSE) · [经典版完整文档](README-classic.md)
