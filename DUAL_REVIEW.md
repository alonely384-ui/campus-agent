# 衡简部署与模型配置

## 独立服务配置

开发者可以将 `site_v3.app` 挂载到 `/v3`。配置在模块导入时读取，需先创建存储目录并配置下表中的环境变量。公开文件清单中的相对路径以项目根目录为基准。演示入口为独立的本地配置，云端模型接入请使用独立服务环境。

| 配置 | 用途 |
| --- | --- |
| `HJ_STORAGE`、`HJ_DATABASE` | 本地文件目录和 SQLite 数据库路径 |
| `HJ_ORIGIN` | 与浏览器访问地址的协议、主机和端口一致 |
| `HJ_PUBLIC_FILES` | 公开 PDF 清单路径，每项包含 filename 与 path。public.json 提供目录及图谱快照 |
| `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY` | 服务端模型接口、模型名与访问密钥 |
| `HJ_RETRIEVAL=hybrid` | 切换到旧版单篇混合检索 |

## 双模型核验

在独立服务中设置 `HJ_DUAL_ENABLED=1`、`GEMINI_CALLS_ENABLED=1`、`GEMINI_MODEL` 和 `GEMINI_API_KEY`，并通过上表的 LLM 配置连接 DeepSeek。服务地址使用 HTTPS，密钥仅保存在服务端。登录后可通过 `GET /study/dual-status` 检查配置状态。

| 功能 | 接口 | 上下文范围 |
| --- | --- | --- |
| 单篇研读 | `POST /study/ask` | 当前账户、当前论文最近 3 轮问答，指代追问可借助最近 2 个问题检索 |
| 多篇研读 | `POST /study/ask-multiple` | 同组 2–8 篇论文最近 6 轮问答，篇号按当前顺序解释 |
| 逐项对比 | `POST /study/ask-multiple` | 仅使用本轮选文与比较维度 |

在研读界面选择 **DeepSeek + Gemini**，或在请求中设置 `dual_review=true`。切换模式后需重新选择。问题、相关对话和原文片段可能发送给两家服务商，请仅使用获准处理的材料。

设置 `HJ_RECHECK=1` 可启用分歧复查。系统从相应论文中回查候选证据，保留未解决的分歧。仅一路成功时标注降级，两路均失败时不生成结论。模型意见一致仍需核对原文。

## 检索策略

可选设置 `HJ_RERANK_DIR` 指向包含 model.onnx 和 tokenizer.json 的本地重排模型目录。文件需通过 retrieval_runtime.py 中的摘要校验，加载失败保留原有排序。


- 精华卡及兼容服务仍优先处理已适配的普通单篇。新版单篇与双模型在带编号的片段 JSON 预计不超过 48000 UTF-8 字节、最多 64 段时读取所有可解析文字。长文按词项、BM25、哈希向量、章节重排，最多 10 段，每页最多 2 段。设置 HJ_RETRIEVAL=legacy 可切回原单篇词项检索，hybrid 或 hybrid_rrf 沿用原单篇混合检索。
- HJ_EMBED_DIR 支持下方的本地 E5 ONNX 包，也兼容原 SentenceTransformer 目录（后者另需 sentence-transformers）。默认不下载、不启用。未配置时采用词项和哈希通道，加载失败后回退，不把哈希向量视作语义模型。
- 多篇普通问答保留短文全文、长文逐篇检索和上轮引用。逐项对比超过 300000 字节后按文章、维度交替分配片段，保留原证据编号，最终再次检查请求大小。无法覆盖所有论文会拒绝生成。
- 双模型检测到取值或立场冲突后，在同一份 PDF 回查，最多补充 3 段。规则只查找候选，不代表确认数值适用条件，不自动判定谁正确，规则回查本身不增加模型调用。
- 回归用 python -m pytest -qs test_paper_retrieval.py 。真实 PDF 用例依赖原工作区的 demo-data/papers，缺失时明确跳过。四题对照统计目标字符串首次所在段，不能推断答案准确率。

## 本地多语言 E5 检索

在 PowerShell 中运行以下命令。先在自己的虚拟环境中安装 requirements-e5.txt 并准备权重。脚本只影响当前进程及子进程，启动服务前加载。关闭该窗口即可退出配置。

    . ./enable-e5.ps1
    python -m pytest -qs test_local_e5.py

可传入 -Root 选择外部目录，默认使用工作区 outputs/hj-dense。其下 multilingual-e5-small 目录应包含 [量化权重](https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/onnx/model_quantized.onnx) 和 [分词器](https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/tokenizer.json)。加载时校验两个文件，推理不联网。仓库不含模型文件。实测用例需要原工作区的 2106.09685v2.pdf。

查询和原文分别带 query 和 passage 前缀，按掩码均值池化，归一化为 384 维向量，按余弦相似度排序并与词项通道融合。每段最多编码 512 个 token，原文证据仍保留原切片。进程内按内容摘要缓存最近 2048 个片段的向量，不缓存查询向量。配置 HJ_STORAGE 后，支持通过 e5-v1.sqlite3 持久化片段向量和预热。多篇分别计算，长文较多时首轮会更慢。

新版长文单篇（含双模型）和多篇全文超过上下文容量时使用该通道。短文直读、精华卡、兼容服务以及分歧时的数值回查保留各自的路径。单篇 use_dense=false 可以主动禁用，故障时回退到词项检索。单篇检索模式末尾 normal 表示混合检索正常，ablation_no_dense 表示未启用，degraded_dense_failed 表示计算失败。语义相关性不能证明陈述正确，尤其要核对数值与实验条件。
