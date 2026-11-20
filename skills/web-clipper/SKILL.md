---
name: web-clipper
description: >-
  把一个网页剪藏成干净、图文公式都正确的 Markdown 文件，可选导入飞书知识库。
  当用户丢来一个链接并说「剪藏」「保存成 Markdown」「提取正文」「抓取这篇文章」，
  或需要处理知乎、微信公众号这类带公式和图片的文章时使用。
  Use when the user shares a URL and wants it clipped to Markdown with formulas and images intact.
license: MIT
compatibility: 需要 Node.js 18+；浏览器通道另需 Playwright 的 chromium（约 170MB，可选）。
metadata:
  version: 1.0.0
  category: docs
  tags: [clip, markdown, formula, playwright, feishu]
  summary-en: Clip a web page into clean Markdown with formulas, images and metadata intact.
allowed-tools: Read Write Bash
---

# Web Clipper

目标：用户丢一个 URL，产出干净、图文公式都正确的 Markdown 文件。

设计前提是**环境自适应**：同一套脚本在有图形界面的桌面环境和纯命令行的服务器上都能跑——
有浏览器就用浏览器通道，没有就直连抓取。

## 什么时候用

- 用户给一个链接，要 Markdown / 剪藏 / 提取正文 / 存下来。
- 文章里有数学公式或图片，用普通「阅读模式」会丢东西。
- 要把文章导入飞书知识库，且公式不能坏。

不适用：整站爬取（这是单篇工具）；需要登录且拿不到 cookie 的内容（见「已知边界」）。

## 组成

- `scripts/clip.mjs` — 核心解析器：取 HTML（直连 fetch 或读浏览器通道产物）→ 站点适配 →
  defuddle 解析 → 自动清理 → 带 YAML frontmatter 的 Markdown，并写出 `<同名>.baseline.json` 质量基线。
- `scripts/browser-fetch.mjs` — Playwright headless 浏览器通道：反爬 / 重 JS / 懒渲染站点取 HTML，
  无图形环境可用。
- `scripts/render-trigger.js` — 页内懒渲染触发脚本（滚动 + 逐个触发公式渲染 + 图片懒加载兜底），
  被 browser-fetch.mjs 自动注入，也可在别的浏览器通道里手动执行。
- `scripts/postcheck.mjs` — 导入前体检：只诊断不修复，输出 warning 与质量基线；
  带 `--baseline` 时与剪藏时写下的基线比对。
- `evals/` — 回归样例：两个站点的 HTML 夹具 + 期望计数，改脚本后跑一遍就知道有没有退化。

## 环境准备

```bash
cd <skill目录>/scripts
npm install                                  # defuddle + linkedom + playwright 已在 package.json 声明
npx playwright install chromium              # 仅当需要第 2 步；约 170MB，一次性
# Ubuntu/Debian 还需系统依赖：npx playwright install --with-deps chromium
```

Mac 上已装 Chrome 可复用，跳过下载：`CLIP_BROWSER_CHANNEL=chrome`。

**证书**：如果你的网络有中间人代理（自签根证书），node fetch 会报
`UNABLE_TO_VERIFY_LEAF_SIGNATURE`。按 Node 版本二选一：

- Node 支持 `--use-system-ca` 时：`NODE_OPTIONS=--use-system-ca`
- 否则：`NODE_EXTRA_CA_CERTS=/path/to/your-ca-bundle.pem`（自己从系统钥匙串导出）

**下文所有 `node` 命令都带这个前缀**，漏写一次就是证书报错。

## 主流程（按 URL 降级尝试）

### 第 1 步：直连抓取

```bash
cd <skill目录>/scripts
node clip.mjs "<URL>" "<输出路径.md>"
```

自动完成：带浏览器 UA 的 fetch → 站点适配（见「站点适配速查」）→ defuddle 解析 →
清理文件名式 caption/alt → 知乎词条链接还原为纯文字 → 可选截断公众号尾部推广
（`CLIP_KEEP_TAIL=1` 保留）→ 块级公式内换行拉平。

**成功标准**：`clip.mjs` 末行输出 `[quality] ✓`。

输出 `[quality] ⚠ 结果可疑` 说明拿到的是**验证页或残页**（HTTP 200 不代表内容对），
不要入库，直接进入第 2 步。若 fetch 403、页面异常短、或公式图片明显缺失，同样进入第 2 步。

### 第 2 步：浏览器通道

一条命令搞定导航 + 懒渲染 + 导出正文 HTML：

```bash
cd <skill目录>/scripts
node browser-fetch.mjs "<URL>" /tmp/clip_body.html
node clip.mjs "<URL>" "<输出.md>" /tmp/clip_body.html
```

browser-fetch.mjs 自动：导航 → 注入 render-trigger.js 循环触发懒渲染 → 反爬挑战页检测 →
导出正文容器 HTML。被拦截时 stderr 会提示 `[warn] 疑似反爬挑战页`。

**headless 被拦时的升级路径**，按序尝试：

1. 升级 playwright 与 chromium（新版 headless 特征更少）。
2. 登录态：在有登录环境的机器导出 cookie（Playwright storageState JSON），
   `CLIP_STORAGE_STATE=/path/state.json`。
3. 有头模式跑在虚拟显示上：`xvfb-run node browser-fetch.mjs ...`（需把脚本里 headless 改为 false）。
4. 都失败：告诉用户该站点在无图形环境下受限，建议在有 GUI 的机器上剪。

### 第 3 步：质量验证

```bash
cd <skill目录>/scripts
node postcheck.mjs "<输出.md>" --baseline "<输出>.baseline.json"
```

输出 stats（公式 / 图片 / 标题 / 代码块）和 warnings。重点看：

- **块级公式内含换行** → 产物是旧版生成的，重跑一次（新版已自动拉平）。
- **与基线不一致** → 说明产物和剪藏时不一样，先查是不是重复跑了导入或手工改过。
- **公式数偏少** → 知乎应等于 `ztext-math` 元素数，公众号应约等于 `data-math-raw` 元素数；
  缺就重跑浏览器通道（懒渲染没触发完）。
- **图片数偏少** → 查懒加载属性，必要时在 clip.mjs 的站点适配层补规则。
- **孤立 `**`** → 建议人工确认，**不要自动改**（改它是猜作者语义）。

## 回归测试

改动 `clip.mjs`、`postcheck.mjs` 或夹具之后必跑：

```bash
cd <skill目录>
node evals/run.mjs                      # 夹具离线跑，不联网
node evals/run.mjs --out /tmp/evals     # 保留产物便于对比
```

两个样例（微信公众号、知乎）各自锁定公式 / 图片 / 标题数与最小字数，期望值来自剪藏基线。
用的都是渲染后 HTML 的**快照**，不请求网络——真实 URL 会失效、会被反爬挡，夹具不会。

## 导入飞书知识库（可选）

需要本机已认证的 `lark-cli`，步骤、元信息高亮块、回读验证与公式修复 SOP 见
[`references/lark-import.md`](references/lark-import.md)。不用飞书就跳过整节。

## 站点适配速查

| 站点 | 通道 | 公式形态 | 处理 |
| --- | --- | --- | --- |
| 微信公众号 | 直连 fetch（必须带 UA） | `<span data-math-raw="$...$">` | clip.mjs 自动转 `<math data-latex>` |
| 知乎 | 浏览器通道（直连必被 403） | `ztext-math` 懒渲染成带 annotation 的 MathML | render-trigger 触发渲染，defuddle 直接解析 |
| 普通博客 / 新闻 | 直连 fetch | MathJax / KaTeX / 公式图片 | defuddle 通用管线 |

新增站点适配：改 `clip.mjs` 的「站点适配层」，模式统一是**查特有属性 → 替换成 defuddle
认识的标准元素**（`<math data-latex>` / 原生 `<img src>`）。改完补一条 evals 夹具。

## 已知边界

- 登录墙内容（会员文、付费文章）需要登录态：`CLIP_STORAGE_STATE` 传 cookie；有图形界面时直接用带会话的浏览器。
- headless 反爬通过率低于有头浏览器，被识别时按第 2 步的升级路径处理。
- **以 SVG/CHTML 渲染的公式还原不出 LaTeX**。MathJax 默认输出的是排版结果而不是 TeX 源码，defuddle 只能从 MathML 的 `<annotation>` 取原文。实测 mathjax.org 首页 2586 字、公式 0。这类页面公式会变图片或丢失，属已知限制——不要用正则硬猜。
- 质量判读的字数阈值是 200：一页只有 88 字的合法首页（如 katex.org）也会被标「可疑」。它是提示不是拦截，人工看一眼即可。
- defuddle 的 `createMarkdownContent` 单独在 Node 里调用会报 `document is not defined`，
  必须走 `defuddle/node` 的 `Defuddle()` 入口（clip.mjs 已如此）。
- 脚本目录的 `package.json` 必须 `"type": "module"`；在新目录重建时别忘。
- 部分下游导入方（如飞书）会把块级公式内的换行拉平，可能拼出未定义命令而整条过滤。
  clip.mjs 已自动拉平根治；遇到旧产物按 `references/lark-import.md` 的修复 SOP 处理。
- 文档 emoji 图标没有开放 API（封面有）。
