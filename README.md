<div align="center">

# 衡简 · Hengjian

**面向科研文献的智能研读与写作工作台**

[在线体验](https://research-agent.top/v3/) · [快速开始](#快速开始) · [技术文档](DUAL_REVIEW.md) · [下载源码](https://github.com/alonely384-ui/campus-agent/archive/refs/heads/hengjian-v3.zip)

</div>

衡简将文献发现、PDF 阅读、跨论文分析与学术写作整合在同一工作台。研究者可以从回答中的证据卡返回论文原页，核对实验条件与数据出处，再将多篇文献整理成对比表、综述和研究初稿。

![衡简研读工作台，回答下方的证据卡展示出处、页码与原文摘录](docs/evidence.png)

## 核心技术

### 面向论文的混合检索

系统根据可解析文本长度选择全文阅读或分段检索。长文检索结合 BM25、章节信息与可选的本地多语言 E5 向量，兼顾专业术语的精确匹配和跨语言语义关联。候选片段可通过本地重排模型进一步筛选，原始页码随片段保留。

### 双模型交叉核验

单篇与多篇研读均支持 **DeepSeek + Gemini**。两个模型独立阅读同一组原文，系统校验引用编号、页码和摘录，识别部分数值及实验条件冲突。开启复查后，系统可从对应论文补充证据，保留仍有分歧的结论供研究者核对。

### 跨论文证据归属

多篇研读支持同时选择 **2–8 篇论文**。当全文超出上下文容量时，系统逐篇检索，并在对比任务中按论文和维度分配证据。每项引用关联文档标识、页码与原文摘录，便于追踪同一指标在不同数据集、模型规模和实验设置下的差异。

## 研究工作台

| 模块 | 主要能力 |
| --- | --- |
| 文献发现与引用星图 | 检索主题、查看推荐理由，沿引用关系追踪相关工作 |
| 沉浸式阅读 | 原文与译文对照，按章节、图表及公式候选页定位 |
| 智能问答 | 单篇精读、多篇连续追问、逐项对比与证据回查 |
| 领域洞察 | 围绕研究问题组织阅读计划、方法对比与待核查事项 |
| 写作助手 | 从文献库选材，生成提纲与初稿，核查引用，导入 CSV 制图并导出文稿 |

![阅读中心的章节、图表与公式导航](docs/reader.png)

<details>
<summary>查看引用星图</summary>

![引用星图与关联文献详情](docs/graph.png)

</details>

## 快速开始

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

本地演示提供示例论文、阅读器、引用星图与 CSV 制图。实时问答与生成需要独立配置模型服务，详见[部署与模型配置](DUAL_REVIEW.md)。

## 开发资源

[服务入口](site_v3.py) · [检索引擎](paper_retrieval.py) · [双模型核验](deep_review.py) · [多篇研读](multi_study.py) · [领域洞察](insight_service.py) · [写作服务](writing_service.py) · [示例数据](examples/) · [验证脚本](verify/)
