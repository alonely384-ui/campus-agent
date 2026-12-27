# 衡简 · 科研文献研读与写作助手

衡简帮助研究者把几篇论文放在一起读，比较方法与实验条件，再沿着回答里的引用回到 PDF，核对每个数字的出处。

[在线体验](https://research-agent.top/v3/) · [浏览 V3 源码](https://github.com/alonely384-ui/campus-agent/tree/hengjian-v3) · [下载 V3 完整 ZIP](https://github.com/alonely384-ui/campus-agent/archive/refs/heads/hengjian-v3.zip) · [本地启动](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/README.md#本地启动)

**当前版本在 `hengjian-v3` 分支。** 下方用一篇论文演示如何从问题走到原文。

## 一次研读示例

> Transformer Big 比 Base 高 1.1 分，这个数字从哪里来？

1. 打开《Attention Is All You Need》V7，在阅读器左侧选择「表格」→「Table 2」，跳到第 8 页。
2. 看 WMT 2014 英译德这一列。原论文报告的 BLEU 分数分别为 28.4 和 27.3，相差 **1.1 个 BLEU 点**。
3. 把[示例 CSV](https://github.com/alonely384-ui/campus-agent/blob/hengjian-v3/examples/01-Transformer原论文表2-英德BLEU.csv)导入写作助手，生成柱状图，在图注里注明任务、版本和表号。[原论文第 8 页](https://arxiv.org/pdf/1706.03762v7#page=8)

![衡简阅读器的章节、表格、公式和图注导航](https://raw.githubusercontent.com/alonely384-ui/campus-agent/hengjian-v3/docs/reader.png)

## 从单篇扩展到多篇

- **联合研读**限定选文范围，支持按文献编号追问，检查回答中的出处归属。
- **领域洞察**围绕研究问题组织阅读计划、对比表和待核项。
- **引用星图与写作**帮助追踪相关工作，把证据带进草稿，再回到原文检查论断。

![单篇研读的证据卡，包含原文片段、页码和打开原文入口](https://raw.githubusercontent.com/alonely384-ui/campus-agent/hengjian-v3/docs/evidence.png)

系统使用 FastAPI、PyMuPDF 和原生 JavaScript。文段定位和引用检查辅助核验，结论是否成立仍需结合原文与实验条件判断。

[查看 V3 实现与启动指南](https://github.com/alonely384-ui/campus-agent/tree/hengjian-v3#readme) · [经典版源码说明](README-classic.md) · [许可协议](LICENSE)
