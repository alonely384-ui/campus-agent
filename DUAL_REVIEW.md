# 单篇和多篇双模型核验

默认关闭。在独立测试服务配置 HJ_DUAL_ENABLED=1、GEMINI_CALLS_ENABLED=1、GEMINI_MODEL、GEMINI_API_KEY、LLM_API_KEY、LLM_MODEL 和 HTTPS 的 LLM_BASE_URL。后两项应指向 DeepSeek。密钥只放服务端环境。登录后 GET /study/dual-status 仅表示配置齐全，不探测余额和网络。

在单篇研读选择论文和 DeepSeek + Gemini。POST /study/ask 设置 dual_review=true。检索后原子预留两次，失败也占用已预留额度。问题和相同原文片段发送给两家，各请求一次，规则检查页码、摘录和部分数值冲突。结果不保证语义一致。仅一路返回会标注，双路失败不给结论。合并结果存一条历史。单篇最多带入当前账户、当前论文的最近 3 轮服务端问答，去掉旧证据编号。含指代的追问还会用最近 2 个问题帮助检索。历史不能替代本轮原文。

多篇选择 2–8 篇后手动选择 DeepSeek + Gemini。切换研读模式会恢复默认模型。POST /study/ask-multiple 设置 dual_review=true。普通多篇延续同组最近最多 6 轮，证据按论文 ID、页码和摘录绑定。按论文分别核验，不自动判定不同表述语义一致。指定第二篇时只提供第二篇的本轮证据。同组历史键不区分排序，篇号按当前顺序理解。

勾选逐项对比表时，只读本轮选文与维度，使用结构化矩阵。两路都返回时逐项比较原文摘录和条件，文字不同即标注待核对，可能包含同义表述。仅一路成功时标注降级。普通单模型不受开关影响。单篇和多篇首轮各预留两次，不随选文数量增加。

离线检查用 python -m pytest -q test_dual_api.py test_dual_followup.py test_deep_review.py test_public_study.py 和 node dual_smoke.cjs（需 Playwright 与 Edge）。页面用最小 DOM 和实际模块，接口与模型响应均模拟。上线前需在隔离环境用公开论文验证两家实际返回。

## 复查费用与数据范围

问题、相关对话和论文片段可能发送给两家服务商。仅使用获准处理的材料。设置 `HJ_RECHECK=1` 后，符合条件的分歧可触发两路复查，每题含首轮最多四次模型请求。预留额度与供应商实际计费分开计算。复查仍未解决的分歧请按待核对处理。

## 检索升级

可选设置 `HJ_RERANK_DIR` 指向包含 model.onnx 和 tokenizer.json 的本地重排模型目录。文件需通过 retrieval_runtime.py 中的摘要校验，加载失败保留原有排序。


- 省赛精华卡及旧服务仍优先处理已适配的普通单篇。新版单篇与双模型在片段 JSON 加编号预估不超过 48000 UTF-8 字节、最多 64 段时读取所有可解析文字。长文按词项、BM25、哈希向量、章节重排，最多 10 段，每页最多 2 段。设置 HJ_RETRIEVAL=legacy 可切回原单篇词项检索，hybrid 或 hybrid_rrf 沿用原单篇混合检索。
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

新版长文单篇（含双模型）和多篇预算不足时使用该通道。短文直读、精华卡、省赛旧服务以及分歧时的数值回查保留各自的路径。单篇 use_dense=false 可以主动禁用，故障时回退到词项检索。单篇检索模式末尾 normal 表示混合检索正常，ablation_no_dense 表示未启用，degraded_dense_failed 表示计算失败。语义相关性不能证明陈述正确，尤其要核对数值与实验条件。
