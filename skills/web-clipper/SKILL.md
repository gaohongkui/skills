---
name: web-clipper
description: >-
  把一个网页剪藏成干净、图文公式都正确的 Markdown 文件，可选导入飞书知识库。
  当用户丢来一个链接并说「剪藏」「保存成 Markdown」「提取正文」「抓取这篇文章」，
  或需要处理知乎、微信公众号、X/Twitter 推文线程、Bluesky 帖子这类带公式和图片的内容时使用。
  Use when the user shares a URL and wants it clipped to Markdown with formulas and images intact
  (including X/Twitter and Bluesky posts/threads via the free FxEmbed API).
license: MIT
compatibility: 需要 Node.js 18+；核心依赖 defuddle + linkedom 建议全局安装（npm install -g）；浏览器通道优先用 Orca 内置浏览器或可选 Playwright chromium。
metadata:
  version: 1.2.0
  category: docs
  tags: [clip, markdown, formula, playwright, feishu, twitter, bluesky]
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
- 要剪藏 **X/Twitter 推文或线程**、**Bluesky 帖子**（链接形如 `x.com/<user>/status/<id>`、`twitter.com/...`、`bsky.app/profile/<handle>/post/<rkey>`）：`clip.mjs` 自动识别并走 FxEmbed 公共 API（免登录、免 Key），见「社交平台帖子」一节。
- 要把文章导入飞书知识库，且公式不能坏。

不适用：整站爬取（这是单篇工具）；需要登录且拿不到会话/cookie 的内容（见「已知边界」）；X 的 `/i/article/` 长文页、个人主页、搜索页（不是帖子链接，不走 FxEmbed）。

## 组成

- `scripts/load-deps.mjs` — 依赖加载器：按 `CLIP_DEPS_DIR` → 全局 npm（`npm install -g`）→ `~/.local/share/web-clipper` → `scripts/` 顺序加载 ESM 包，避免把 `node_modules` 装在 NAS/仓库目录。
- `scripts/clip.mjs` — 核心解析器：取 HTML（直连 fetch 或读浏览器通道产物）→ 站点适配（微信 `data-math-raw` & `data-formula` 去重、知乎 `.ztext-math[data-tex]`、懒加载图片提升）→ defuddle 解析 → 自动清理（块公式拉平、知乎跳转解包、词条去链、后 25% 尾部推广截断）→ 带 YAML frontmatter 的 Markdown，并写出 `<同名>.baseline.json` 质量基线。社交平台链接在这一步自动分流到 `fxembed.mjs`。
- `scripts/fxembed.mjs` — X/Twitter、Bluesky 帖子/线程适配：调 FxEmbed 公共 API（`api.fxtwitter.com` / `api.fxbsky.app`，免鉴权，1000 次/分钟/IP），把 `/2/thread/...` 的 JSON 渲染成 Markdown（多帖线程 → `### 1/N` 分节、图片原图直链、视频缩略图+链接、引用块、投票、链接卡片、社区备注、X Article 正文块），无 npm 依赖。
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

### 第 0 步：社交平台帖子（自动分流，无降级）

`x.com` / `twitter.com` / `mobile.twitter.com` / `fxtwitter.com` / `fixupx.com` 的 `/status/<id>` 链接，以及 `bsky.app/profile/<handle>/post/<rkey>` 链接，`clip.mjs` 会**自动**改走 FxEmbed 公共 API（免登录、免 Key），无需浏览器通道：

```bash
node <skill目录>/scripts/clip.mjs "https://x.com/OpenAI/status/2133960979360985268" "$WORK/article.md"
```

自动完成：识别链接 → `GET api.fxtwitter.com/2/thread/<id>`（或 `api.fxbsky.app/2/thread/<handle>/<rkey>`）→ 渲染 Markdown：
- 单帖直接输出正文；多帖自线程（含你给的是中间某条）按时间序输出全部，每条 `### 1/N · @handle` 分节
- 图片 → 原图直链 Markdown 图片（alt 取 altText）；视频/GIF → 缩略图 + 链接行（如 `▶ 视频 76s`）；不输出 fxtwitter 的 mosaic 拼图
- 引用推文 → `> **引用 @handle**` 块；投票 → 选项/百分比/票数；链接卡片（正文未含该 URL 时）→ `🔗` + 标题链接 + 描述；社区备注 → `> **社区备注**：...`
- 失败（404 已删/私密、400 非法 ID、5xx 两次重试后仍失败）时 stderr 打印 `[fxembed] ✖ ...` 并以退出码 1 结束——**不要**再退回直连抓 X（未登录只能拿到 JS 壳）。

`[quality] ✓ 社交帖子 N 字、图片 N` 即成功（社交帖不做 200 字阈值，只拦空内容）。

> 离线回归：第 4 个参数传 API 响应 `.json` 夹具即可不联网渲染，例如
> `node scripts/clip.mjs "https://x.com/OpenAI/status/2133960979360985268" /tmp/t.md evals/fixtures/fx-twitter-thread.json`

### 第 1 步：直连抓取（普通网页）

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
node <skill目录>/evals/run.mjs                      # 8 组夹具离线跑，不联网（含 4 组 FxEmbed 社交夹具）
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
| X/Twitter 帖子 / 线程 | FxEmbed API（`api.fxtwitter.com/2/thread/<id>`，免登录） | JSON：`status` + `thread[]`，`media.all`（photo/video/gif）、`quote`、`poll`、`card`、`article`、`community_note` | `fxembed.mjs` 渲染 Markdown：`### 1/N · @handle` 分节、原图直链、视频缩略图+链接、引用块/投票/卡片/社区备注 |
| Bluesky 帖子 / 线程 | FxEmbed API（`api.fxbsky.app/2/thread/<handle>/<rkey>`，免登录） | JSON 同构（`status` + `thread[]`，`media.all`） | 同上（`fxembed.mjs` 共用渲染器） |
| 普通博客 / 新闻 | 直连 fetch | MathJax / KaTeX / 公式图片 | defuddle 通用管线 + 懒加载图片属性提升 |

新增站点适配：改 `clip.mjs` 的「站点适配层」，模式统一是**查特有属性 → 替换成 defuddle 认识的标准元素**（`<math data-latex>` / 原生 `<img src>`）。改完补一条 `evals/` 夹具。

## 已知边界

- 登录墙内容（会员文、付费文章）需要登录态：Orca 浏览器直接复用登录会话，Playwright 用 `CLIP_STORAGE_STATE` 传 cookie。
- **以 SVG/CHTML 渲染且 DOM 不保留 TeX 源码的公式还原不出 LaTeX**（如 mathjax.org 默认输出）。这类页面公式会变图片或丢失，属已知限制——不要用正则硬猜。
- 质量判读的字数阈值是 200：极短页面（如官网首页）会被标「可疑」，它是提示不是拦截，人工看一眼即可。
- **FxEmbed 公共 API 是社区免费服务、非 X 官方**：无需注册/Key，限流 1000 次/分钟/IP（超额或想更稳可自托管，用 `FXEMBED_TWITTER_API` / `FXEMBED_BLUESKY_API` 指向自己的实例）。实测 `/2/thread/...` 单帖/线程接口稳定；`/2/profile/.../statuses`、`/2/search`、`/2/status/.../quotes` 等列表/搜索接口会因上游 X 限制返回 500/503，剪藏不受影响。
- FxEmbed 只给帖子本身：**推文内外链文章的正文不抓**（只保留展开后的 URL 与卡片标题/描述），要正文把外链单独再剪一次；X 受保护/已删帖子返回 401/404；`/i/article/` 长文页链接不在识别范围；推文 `text` 中的 t.co 已由 API 展开为真实 URL。
- defuddle 的 `createMarkdownContent` 单独在 Node 里调用会报 `document is not defined`，必须走 `defuddle/node` 的 `Defuddle()` 入口（`clip.mjs` 已如此）。
- 部分下游导入方（如飞书）会把块级公式内的换行拉平，可能拼出未定义命令而整条过滤。`clip.mjs` 已自动拉平根治；遇到旧产物按 `references/lark-import.md` 的修复 SOP 处理。
- 文档 emoji 图标没有开放 API（封面有）。
