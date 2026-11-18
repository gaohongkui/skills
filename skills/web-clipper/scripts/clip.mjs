// web-clipper: 网页剪藏为 Markdown（图文公式保真）
// 用法: node clip.mjs <url> [output.md]
//
// 前置条件（由 skill 保障）:
//   - npm 依赖 defuddle + linkedom 已安装在脚本同目录（见 skill 的安装步骤）
//   - 输入的 html-file 存在（浏览器通道产出的渲染后 HTML）；若不传则直接 fetch
//
// 输出: Markdown 文件 + stderr 上的诊断信息（公式数/图片数/元数据）

import { parseHTML } from 'linkedom';
import { Defuddle } from 'defuddle/node';
import { writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const url = process.argv[2];
const out = process.argv[3] || 'article.md';
const htmlFile = process.argv[4]; // 可选：外部 HTML（浏览器通道产出）
if (!url) {
	console.error('Usage: node clip.mjs <url> [output.md] [input.html]');
	process.exit(1);
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

// ---------- 1. 获取 HTML ----------
let html = '';
if (htmlFile && existsSync(htmlFile)) {
	html = readFileSync(htmlFile, 'utf8');
	console.error(`[html] 使用浏览器通道产物 ${htmlFile} (${html.length} 字符)`);
} else {
	const res = await fetch(url, {
		headers: {
			'User-Agent': UA,
			'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
			'Accept-Language': 'zh-CN,zh;q=0.9',
		},
		redirect: 'follow',
	});
	console.error(`[html] fetch ${res.status}, ${res.headers.get('content-type')}`);
	html = await res.text();
	if (html.length < 5000) {
		console.error('[html] 页面过短，疑似反爬挑战页，需要走浏览器通道');
	}
}

const { document } = parseHTML(html);

// ---------- 2. 站点适配层 ----------
// 微信公众号: <span data-math-raw="$...$" data-math-display> -> <math data-latex>
// （defuddle 不识别 data-math-raw，公式会静默丢失；LaTeX 就存在属性里）
let siteAdapted = 0;
for (const el of Array.from(document.querySelectorAll('[data-math-raw]'))) {
	const raw = el.getAttribute('data-math-raw') || '';
	const display = el.getAttribute('data-math-display') === 'true';
	const latex = raw.replace(/^\$+/, '').replace(/\$+$/, '').trim();
	if (!latex) continue;
	const math = document.createElement('math');
	math.setAttribute('xmlns', 'http://www.w3.org/1998/Math/MathML');
	math.setAttribute('display', display ? 'block' : 'inline');
	math.setAttribute('data-latex', latex);
	math.textContent = latex; // 必须有内容，否则被空元素清理删除
	el.replaceWith(math);
	siteAdapted++;
}
if (siteAdapted) console.error(`[adapt] 微信公式转换 ${siteAdapted} 个`);

// 知乎: 已渲染的 ztext-math 内含 MathML，defuddle 直接支持，无需适配。
// 未渲染时（懒加载）必须由浏览器通道先触发滚动渲染（见 SKILL.md）。

// 通用清理：无信息量的文件名 caption/alt（如微信全部图片 alt/caption 都叫 image.png）
// 判据是可靠信号（内容本身就是文件名模式），不是猜测语义；对任意站点成立。
const FILENAME_RE = /^[\w\-. ]+\.(png|jpe?g|webp|gif|avif|svg)$/i;
let captionCleaned = 0;
for (const cap of Array.from(document.querySelectorAll('figcaption'))) {
	if (FILENAME_RE.test((cap.textContent || '').trim())) {
		cap.remove();
		captionCleaned++;
	}
}
for (const img of Array.from(document.querySelectorAll('img[alt]'))) {
	if (FILENAME_RE.test((img.getAttribute('alt') || '').trim())) img.setAttribute('alt', '');
}
if (captionCleaned) console.error(`[clean] 删除文件名式 caption ${captionCleaned} 个`);

// ---------- 3. defuddle 解析 ----------
const result = await Defuddle(document, url, { markdown: true });
let c = result.content || '';

// ---------- 4. 自动清理（目标是清爽干净的 Markdown）----------
// 块级公式内部换行替换为空格：部分下游导入方（如飞书 markdown 导入）会把 $$ 内的
// 换行拉平，导致 "\qquad\nf(" 变成未定义命令 "\qquadf" 而整条公式被静默过滤。
// LaTeX 中换行本身不承载语义（换行语义靠 \\），拉平为空格是安全变换。
let formulaNewlines = 0;
c = c.replace(/\$\$([\s\S]*?)\$\$/g, (m, inner) => {
	const n = (inner.match(/\n/g) || []).length;
	if (!n) return m;
	formulaNewlines += n;
	return `$$${inner.replace(/\n/g, ' ')}$$`;
});
if (formulaNewlines) console.error(`[clean] 块级公式内部换行替换为空格 ${formulaNewlines} 处`);

// 知乎站内词条链接（zhida 搜索链接带长 token，无信息量）还原为纯文字
const zhidaLinks = (c.match(/\[[^\]]*\]\(https?:\/\/zhida\.zhihu\.com\/search[^)]*\)/g) || []).length;
if (zhidaLinks) {
	c = c.replace(/\[([^\]]*)\]\(https?:\/\/zhida\.zhihu\.com\/search[^)]*\)/g, '$1');
	console.error(`[clean] 知乎词条链接还原为纯文字 ${zhidaLinks} 处`);
}
// 微信尾部推广区块（“往期推荐/交流群”之后的都是推广内容），默认截断，环境变量 CLIP_KEEP_TAIL=1 保留
if (!process.env.CLIP_KEEP_TAIL) {
	const tailIdx = c.search(/\n\*?\*?往期(推荐|回顾)/);
	if (tailIdx > 200) {
		console.error(`[clean] 截断微信尾部推广内容 ${c.length - tailIdx} 字符`);
		c = c.slice(0, tailIdx).replace(/\n+$/, '\n');
	}
}

// ---------- 6. 诊断与统计 ----------
// 先剥块公式再数行内，否则单行 $$...$$ 会被行内正则重复计数（虚高导致回读比对误判）
const noBlockFormula = c.replace(/\$\$[^$]+\$\$/g, '');
const inline = (noBlockFormula.match(/(?<!\$)\$(?!\$)[^$\n]+?(?<!\$)\$(?!\$)/g) || []).length;
const block = (c.match(/\$\$[^$]+\$\$/g) || []).length;
const imgs = (c.match(/!\[[^\]]*\]\([^)]+\)/g) || []).length;
const headings = (c.match(/^#{1,6} /gm) || []).length;
console.error(`[result] title=${result.title || '?'} | wordCount=${result.wordCount || 0} | markdown=${c.length}字符 | 公式=${inline + block}(行内${inline}块级${block}) | 图片=${imgs} | 标题=${headings}`);

// ---------- 7. 质量判读（只提示，不改退出码）----------
// 反爬验证页是最常见的「假成功」：HTTP 200、文件写出来了，正文只有几十字。
// 实测某公众号链接返回「环境异常，完成验证后即可继续访问」，
// 旧版本照样报 fetch 200 + 已保存，产出 66 字符的「成功」文件。
const VERIFY_RE = /环境异常|完成验证后即可继续访问|访问异常|请完成验证|验证码|Just a moment|Enable JavaScript|are you a robot/i;
const qualityReasons = [];
if (VERIFY_RE.test(c.slice(0, 800))) qualityReasons.push('命中验证页/挑战页关键词');
if ((result.wordCount || 0) < 200) qualityReasons.push(`正文 ${result.wordCount || 0} 字 < 200`);
if (c.length < 300) qualityReasons.push(`Markdown 仅 ${c.length} 字符 < 300`);
if (qualityReasons.length) {
	console.error(`[quality] ⚠ 结果可疑：${qualityReasons.join('；')}`);
	console.error('[quality] 不要直接入库；先走浏览器通道重试（见 SKILL.md 第 2 步）');
} else {
	console.error(`[quality] ✓ 正文 ${result.wordCount || 0} 字、公式 ${inline + block}、图片 ${imgs}`);
}

// YAML frontmatter：defuddle 的元信息全量落盘（此前只写 content 全丢了）
const esc = (s) => String(s || '').replace(/"/g, '\\"');
const fm = [
	'---',
	`title: "${esc(result.title)}"`,
	result.author ? `author: "${esc(result.author)}"` : null,
	result.site ? `site: "${esc(result.site)}"` : null,
	result.published ? `published: "${esc(result.published)}"` : null,
	`source: "${esc(url)}"`,
	result.domain ? `domain: "${esc(result.domain)}"` : null,
	result.language ? `language: "${esc(result.language)}"` : null,
	result.description ? `description: "${esc(result.description)}"` : null,
	`word_count: ${result.wordCount || 0}`,
	`clipped_at: "${new Date().toISOString().slice(0, 10)}"`,
	'---',
	'',
].filter((l) => l !== null).join('\n');

writeFileSync(out, fm + c);
console.error(`[result] 已保存 ${out}（含 frontmatter）`);

// 供飞书导入后回读比对的质量基线（存 <out>.baseline.json）
const baseline = { title: result.title || '', formulas: inline + block, images: imgs, headings };
try { writeFileSync(out.replace(/\.md$/, '') + '.baseline.json', JSON.stringify(baseline, null, 2)); } catch {}

// 5. 清理临时 HTML（成功后）
if (htmlFile && existsSync(htmlFile) && htmlFile.startsWith('/tmp/')) {
	try { rmSync(htmlFile); } catch {}
}
