# 写作与综述历史验证记录

> 此处保留早期接口和错误处理记录，包含当时的未接入状态。当前验收请参阅[公网复测](../docs/SITE.md)和[研读评测](../docs/FINAL.md)。

本轮改动目标：写作助手（ui/studio21）与论文综述（ui/insight20 + insight_service.py）复用论文库已有论文；写作助手 1.6.2 架构图、1.6.3 CSV 图表在新版样式内离线可用。

## 改动文件

- `ui/studio21/writing-local.js`（新）：本地规则能力，不调用模型。CSV 解析（逗号/制表符/分号、引号转义、UTF-8/GBK 由调用方解码）、自动选型（沿用旧版 choose_chart 规则）、ECharts 配置、图注、三线表数据；一句话描述 → SVG 架构图 + Mermaid 文本。
- `ui/studio21/dist/hengjian-studio.browser.js`：`/papers/files` 的 `category` 映射为主题；1.6.2 优先本地 SVG；1.6.3 改为本地解析（支持粘贴/示例 CSV），ECharts resize 后再导出 PNG。
- `ui/studio21/index.html`：主题筛选显示；新增本地 SVG 渲染器选项（默认）；新增「载入示例 CSV」与 CSV 文本框；引入 writing-local.js。
- `ui/insight20/insight-workbench.js`：`available()` 接受 `public/...` 库内论文；材料列表显示「论文库 · 可研读」；空态与错误提示同步。
- `ui/insight20/index.html`：材料说明文案改为「可直接选择论文库已有论文，或自己上传的 PDF」。
- `insight_service.py`：新增 `public_library()`（读 `HJ_PUBLIC_FILES` 白名单，与阅读器同一份）；`materials()` 接受 `public/<key>` 材料并从白名单路径读 PDF；`/insight/documents` 返回库内论文（`public: true`，带 `reader_filename`/`reader_url`）再附本人上传。

## 复跑验证

venv：`.venv/Scripts/python.exe`（含 fastapi / pymupdf / httpx / uvicorn）。Node 26 + 本机 Chrome（Playwright 路径见脚本）。

1. `node verify/studio21.e2e.cjs`
   静态服务模拟 `/v3` 部署与 account-v3.js 注入。11 项通过，无 pageerror：论文库 38 篇、主题来自 category（5 项）、搜索筛选、勾选库内论文（已选 1/6）、1.6.1 框架生成 501 明确提示、1.6.2 本地架构图、1.6.3 本地 CSV 图表（ECharts + 图注 + 三线表 + PNG）、追加三线表到文稿、状态检查。截图：`verify/shots/studio21-*.png`。
2. `python verify/insight_api_test.py`
   TestClient 直测 `insight_service`：12 项通过。库内 3 篇进入 `/insight/documents`；用 `public/demo-*` 单篇/三篇调用 `/insight/analyze` 均到达模型边界（503 `model_not_configured`，说明 PDF 已读入并解析）；非法 ID 422；本人上传路径回归；游客被拒；未配置白名单时退回原行为。
3. `python verify/insight20_e2e.py`
   起完整 `site_v3.app`（临时运行时目录，演示 manifest + 白名单）后跑 Playwright：5 项通过，无 pageerror。材料列表直接列出 3 篇论文库论文并显示「论文库 · 可研读」；勾选后 `1 / 20`；人工示范可加载（6 个页签）；用库内论文发起生成到达模型边界并显示「请配置服务端LLM_API_KEY、LLM_BASE_URL、LLM_MODEL」。截图：`verify/shots/insight20-library-select.png`。
4. `node verify/writing-local-unit.cjs ui/studio21/writing-local.js`
   本地模块冒烟：柱状图自动选型、饼图（数值列）、散点、雷达、架构图 4 步骤拆分与 Mermaid 文本。

## 未解决 / 依赖主线

- `/writing/framework`、`/writing/zh2en`、`/d21/draft` 在 v3 仍为 501（无模型接口）；本轮只保证点击后给出明确提示，不伪造输出。
- `account-v3.js` 的全局点击拦截含 `#draftBtn`、`#btnZh2en`、`input[type=file]`，在 v3 点击会弹账号对话框（起草、中译英、CSV 文件选择都会被拦住）。该文件属共享 JS，本轮未改；写作助手已提供「示例 CSV/粘贴」绕开文件选择框，起草与中译英需主线放行或接后端后调整。
- `ui/studio21/dist/hengjian-studio.browser.js` 是编译产物（TS 源在 hengjian-v3/web/studio21/src）。本轮直接改 bundle，若重新编译需把同样的改动回写到 TS 源。
- 未调用任何付费模型，未部署。
