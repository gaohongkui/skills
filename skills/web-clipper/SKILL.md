---
name: web-clipper
description: >-
  把一个网页剪藏成干净、图文公式都正确的 Markdown 文件，可选导入飞书知识库。
  当用户丢来一个链接并说「剪藏」「保存成 Markdown」「提取正文」「抓取这篇文章」，
  或需要处理知乎、微信公众号这类带公式和图片的文章时使用。
  Use when the user shares a URL and wants it clipped to Markdown with formulas and images intact.
license: MIT
compatibility: 需要 Node.js 18+；核心依赖 defuddle + linkedom 建议全局安装（npm install -g）；浏览器通道优先用 Orca 内置浏览器或可选 Playwright chromium。
metadata:
  version: 1.1.0
  category: docs
  tags: [clip, markdown, formula, playwright, feishu]
  summary-en: Clip a web page into clean Markdown with formulas, images and metadata intact.
allowed-tools: Read Write Bash
---

# Web Clipper

目标：用户丢一个 URL，产出干净、图文公式都正确的 Markdown 文件。

设计前提是**环境自适应**且**仓库零污染**：
- 同一套脚本在桌面环境（Orca 内置浏览器 / 本机 Chrome）和纯命令行服务器（Playwright headless）都能跑；能直连抓取就直连，遇到反爬/登录墙再切浏览器通道。
- **所有 npm 依赖只装在本机 SSD（推荐 `npm install -g` 全局安装）**，绝不在 skill 仓库目录或 NAS/SMB 共享盘里创建 `node_modules` 或 `.npm-cache`。

## 什么时候用

- 用户给一个链接，要 Markdown / 剪藏 / 提取正文 / 存下来。
- 文章里有数学公式或图片，用普通「阅读模式」会丢东西。
- 要把文章导入飞书知识库，且公式不能坏。

不适用：整站爬取（这是单篇工具）；需要登录且拿不到会话/cookie 的内容（见「已知边界」）。

## 组成

- `scripts/load-deps.mjs` — 依赖加载器：按 `CLIP_DEPS_DIR` → 全局 npm（`npm install -g`）→ `~/.local/share/web-clipper` → `scripts/` 顺序加载 ESM 包，避免把 `node_modules` 装在 NAS/仓库目录。
- `scripts/clip.mjs` — 核心解析器：取 HTML（直连 fetch 或读浏览器通道产物）→ 站点适配（微信 `data-math-raw` & `data-formula` 去重、知乎 `.ztext-math[data-tex]`、懒加载图片提升）→ defuddle 解析 → 自动清理（块公式拉平、知乎跳转解包、词条去链、后 25% 尾部推广截断）→ 带 YAML frontmatter 的 Markdown，并写出 `<同名>.baseline.json` 质量基线。
- `scripts/browser-fetch.mjs` — Playwright headless 浏览器通道：无图形环境时用于反爬 / 重 JS / 懒渲染站点取 HTML。
- `scripts/render-trigger.js` — 页内懒渲染触发脚本（滚动 + 逐个触发公式渲染 + 图片懒加载兜底），可被 Playwright 或 Orca 内置浏览器注入执行。
- `scripts/postcheck.mjs` — 导入前体检与单一口径统计（`clip.mjs` 和 `evals/` 均复用它）；支持 `--baseline` 基线比对和 `--strip-frontmatter` 跨平台剥离 frontmatter。
- `evals/` — 离线回归样例（4 组 HTML 夹具 + 期望计数/断言），改脚本后必跑。

## 环境准备（本机 SSD，勿装到 NAS）

支持两种本机安装方式（`load-deps.mjs` 均自动识别）：

```bash
# 方式 A：全局安装（推荐，稳定不易被清理工具误删，且命令行可直接用 defuddle）
npm install -g defuddle linkedom

# 方式 B：独立隔离目录（不想装到全局时可用）
npm --prefix ~/.local/share/web-clipper install defuddle linkedom
```

- 如需使用 Playwright 无头通道（仅无图形界面或无 Orca 浏览器时需要）：
  ```bash
  npm install -g playwright
  npx playwright install chromium
  # Ubuntu/Debian 还需系统依赖：npx playwright install --with-deps chromium
  ```
- 如需自定义依赖路径，可设置 `CLIP_DEPS_DIR=/path/to/deps`。
- Mac 上已装 Chrome 可复用，跳过 chromium 下载：`CLIP_BROWSER_CHANNEL=chrome`。

**证书**：如果你的网络有中间人代理（自签根证书），node fetch 会报 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`。按 Node 版本二选一：
- Node 支持 `--use-system-ca` 时：`NODE_OPTIONS=--use-system-ca`
- 否则：`NODE_EXTRA_CA_CERTS=/path/to/your-ca-bundle.pem`

## 临时文件规范

每次剪藏都在系统本机临时目录建独立工作目录（例如 `WORK=$(mktemp -d /tmp/web-clipper-XXXXXX)`），中间 HTML、Markdown、baseline JSON 和飞书 XML 全部放在 `$WORK` 下，入库验证完毕后整体 `rm -rf "$WORK"` 清理，**不要在仓库或 bot 主目录留下临时文件**。

## 主流程（按 URL 降级尝试）

### 第 1 步：直连抓取

```bash
WORK=$(mktemp -d /tmp/web-clipper-XXXXXX)
node <skill目录>/scripts/clip.mjs "<URL>" "$WORK/article.md"
```

自动完成：带浏览器 UA 的 fetch → 站点适配 → defuddle 解析 → 清理文件名式 caption/alt → 知乎词条去链 & 跳转外链解包 → 可选截断后 25% 公众号尾部推广（`CLIP_KEEP_TAIL=1` 保留）→ 块级公式内换行拉平。

**成功标准**：`clip.mjs` 末行输出 `[quality] ✓`。

输出 `[quality] ⚠ 结果可疑` 说明拿到的是**验证页或残页**（HTTP 200 不代表内容对），不要入库，直接进入第 2 步。若 fetch 403（如知乎）、页面异常短、或公式图片明显缺失，同样进入第 2 步。

### 第 2 步：浏览器通道

优先选用**已有持久登录态的内置浏览器**，无 GUI 环境再退回 Playwright：

#### 通道 A（推荐，Orca 环境 / 登录墙站点如知乎）

使用 Orca 内置浏览器（持久化 Cookie，登录一次长期有效，免装 Playwright）：

1. `orca tab create --url "<URL>"`（或复用已有 tab 并 `orca goto --page <tab-id> --url "<URL>"`）。
2. 等待加载完成（`orca wait --page <tab-id> --selector '.Post-RichTextContainer'`）；若遇登录墙，请用户在浏览器 tab 中登录一次即可持久化。
3. 通过 `orca eval --page <tab-id> --json --expression '...'` 导出正文容器 HTML（`.Post-RichTextContainer, .RichText, #js_content, article`，连同 `<title>` 和 author meta）到 `$WORK/body.html`（需要懒渲染时可先注入 `render-trigger.js`）。
4. 跑核心解析：`node <skill目录>/scripts/clip.mjs "<URL>" "$WORK/article.md" "$WORK/body.html"`。
5. 用完关闭临时 tab（`orca tab close --page <tab-id>`）。

#### 通道 B（无图形界面 / 独立脚本：Playwright headless）

```bash
node <skill目录>/scripts/browser-fetch.mjs "<URL>" "$WORK/body.html"
node <skill目录>/scripts/clip.mjs "<URL>" "$WORK/article.md" "$WORK/body.html"
```

`browser-fetch.mjs` 自动：导航 → 注入 `render-trigger.js` 循环触发懒渲染 → 反爬挑战页检测 → 导出正文容器 HTML。headless 被拦时的升级路径：升级 playwright/chromium → 传入 `CLIP_STORAGE_STATE=/path/state.json` 登录态 → `xvfb-run` 有头模式 → 改用通道 A 或本机 GUI 浏览器。

### 第 3 步：质量验证

```bash
node <skill目录>/scripts/postcheck.mjs "$WORK/article.md" --baseline "$WORK/article.baseline.json"
```

输出 stats（公式 / 图片 / 标题 / 代码块）和 warnings。重点看：

- **块级公式内含换行** → 产物是旧版生成的，重跑一次（新版已自动拉平）。
- **与基线不一致** → 说明产物和剪藏时不一样，先查是不是重复跑了导入或手工改过。
- **公式数偏少** → 知乎应等于 `.ztext-math` 元素数，公众号应约等于 `[data-math-raw]` 或顶层 `[data-formula]` 元素数。
- **图片数偏少** → 查懒加载属性，必要时在 `clip.mjs` 的站点适配层补规则。
- **孤立 `**`** → 建议人工确认，**不要自动改**（改它是猜作者语义）。

## 回归测试

改动 `clip.mjs`、`postcheck.mjs`、`load-deps.mjs` 或夹具之后必跑：

```bash
node <skill目录>/evals/run.mjs                      # 4 组夹具离线跑，不联网
node <skill目录>/evals/run.mjs --out /tmp/evals     # 保留产物便于对比
```

## 导入飞书知识库（可选）

需要本机已认证的 `lark-cli`，步骤、元信息高亮块、回读验证与公式修复 SOP 见 [`references/lark-import.md`](references/lark-import.md)。不用飞书就跳过整节。

## 站点适配速查

| 站点 | 通道 | 公式与图片形态 | 处理 |
| --- | --- | --- | --- |
| 微信公众号（标准） | 直连 fetch（带 UA） | `<span data-math-raw="$...$">` + `data-src` 图片 | `clip.mjs` 自动转 `<math data-latex>` 并提升懒加载 `data-src` |
| 微信公众号（mdnice / Doocs-md） | 直连 fetch（带 UA） | 嵌套 `[data-formula="..."]` + `data-src` 图片 | `clip.mjs` 跳过嵌套子元素防翻倍，`<section>` 转块级、`<span>` 转行内 |
| 知乎 | 通道 A（Orca 浏览器）或通道 B（直连必 403） | `.ztext-math[data-tex]`（支持 `data-eeimg="2"` 与老版末尾 `\\`） | 无需等待 MathJax 全部懒渲染即可直接从 `data-tex` 无损还原；自动解包 `link.zhihu.com` 并清理 `zhida` 词条链 |
| 普通博客 / 新闻 | 直连 fetch | MathJax / KaTeX / 公式图片 | defuddle 通用管线 + 懒加载图片属性提升 |

新增站点适配：改 `clip.mjs` 的「站点适配层」，模式统一是**查特有属性 → 替换成 defuddle 认识的标准元素**（`<math data-latex>` / 原生 `<img src>`）。改完补一条 `evals/` 夹具。

## 已知边界

- 登录墙内容（会员文、付费文章）需要登录态：Orca 浏览器直接复用登录会话，Playwright 用 `CLIP_STORAGE_STATE` 传 cookie。
- **以 SVG/CHTML 渲染且 DOM 不保留 TeX 源码的公式还原不出 LaTeX**（如 mathjax.org 默认输出）。这类页面公式会变图片或丢失，属已知限制——不要用正则硬猜。
- 质量判读的字数阈值是 200：极短页面（如官网首页）会被标「可疑」，它是提示不是拦截，人工看一眼即可。
- defuddle 的 `createMarkdownContent` 单独在 Node 里调用会报 `document is not defined`，必须走 `defuddle/node` 的 `Defuddle()` 入口（`clip.mjs` 已如此）。
- 部分下游导入方（如飞书）会把块级公式内的换行拉平，可能拼出未定义命令而整条过滤。`clip.mjs` 已自动拉平根治；遇到旧产物按 `references/lark-import.md` 的修复 SOP 处理。
- 文档 emoji 图标没有开放 API（封面有）。
