// web-clipper: 网页剪藏为 Markdown（图文公式保真）
// 用法: node clip.mjs <url> [output.md] [input.html]
//
// 前置条件（由 skill 保障）:
//   - npm 依赖 defuddle + linkedom 安装在本机 SSD 缓存目录（默认 ~/.cache/web-clipper，见 load-deps.mjs）
//   - 若传入 input.html（浏览器通道产出的渲染后 HTML）则直接解析，否则直连 fetch
//
// 输出: Markdown 文件（含 YAML frontmatter）+ <同名>.baseline.json + stderr 诊断信息

import { writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { loadDep } from './load-deps.mjs';
import { analyze } from './postcheck.mjs';
import { detectSocialUrl, clipSocial } from './fxembed.mjs';

const { parseHTML } = await loadDep('linkedom');
const { Defuddle } = await loadDep('defuddle', './node');

const url = process.argv[2];
const out = process.argv[3] || 'article.md';
const htmlFile = process.argv[4]; // 可选：外部 HTML（浏览器通道产出）
if (!url) {
	console.error('Usage: node clip.mjs <url> [output.md] [input.html]');
	process.exit(1);
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

// ---------- 1. 获取内容 ----------
// X/Twitter、Bluesky 帖子链接走 FxEmbed 公共 API（免登录/免 Key），直接渲染 Markdown，不抓 HTML。
// 第 4 个参数传 API 响应 .json 夹具时离线渲染（evals 用）。
let social = null;
const socialInfo = detectSocialUrl(url);
if (socialInfo) {
	try {
		social = await clipSocial(url, socialInfo, { fixtureJson: htmlFile && existsSync(htmlFile) ? htmlFile : null });
	} catch (e) {
		console.error(`[fxembed] ✖ ${e.message}`);
		process.exit(1);
	}
	console.error(`[fxembed] ${social.platform} 帖子 ${social.statusCount} 条 → ${socialInfo.apiUrl}`);
}

let html = '';
if (social) {
	// 已由 FxEmbed API 渲染为 Markdown，跳过 HTML 抓取、站点适配与 defuddle
} else if (htmlFile && existsSync(htmlFile)) {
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

let result;
let c;
if (social) {
	result = social;
	c = social.content;
} else {
	const { document } = parseHTML(html);

	function makeMathEl(doc, latex, isBlock) {
		const math = doc.createElement('math');
		math.setAttribute('xmlns', 'http://www.w3.org/1998/Math/MathML');
		math.setAttribute('display', isBlock ? 'block' : 'inline');
		math.setAttribute('data-latex', latex);
		math.textContent = latex; // 必须有内容，否则被空元素清理删除
		return math;
	}

	// ---------- 2. 站点适配层 ----------
	// 2a. 微信公众号（标准编辑/公式插件）: <span data-math-raw="$...$" data-math-display> -> <math data-latex>
	let wechatMathRaw = 0;
	for (const el of Array.from(document.querySelectorAll('[data-math-raw]'))) {
		const raw = el.getAttribute('data-math-raw') || '';
		const display = el.getAttribute('data-math-display') === 'true' || raw.trim().startsWith('$$');
		const latex = raw.replace(/^\$+/, '').replace(/\$+$/, '').trim();
		if (!latex) continue;
		el.replaceWith(makeMathEl(document, latex, display));
		wechatMathRaw++;
	}
	if (wechatMathRaw) console.error(`[adapt] 微信 data-math-raw 公式转换 ${wechatMathRaw} 个`);

	// 2b. 微信公众号（mdnice / Doocs-md 等排版器）: [data-formula="..."] -> <math data-latex>
	// 注意：mdnice 会在外层 <span data-formula> 里再嵌套内层 <span data-formula>，必须跳过有祖先 [data-formula] 的节点防翻倍
	let wechatDataFormula = 0;
	for (const el of Array.from(document.querySelectorAll('[data-formula]'))) {
		if (el.parentElement?.closest?.('[data-formula]')) continue;
		const raw = (el.getAttribute('data-formula') || '').trim();
		if (!raw) continue;
		const latex = raw.replace(/^\$+/, '').replace(/\$+$/, '').trim();
		if (!latex) continue;
		const tag = (el.tagName || '').toLowerCase();
		const isBlock =
			tag === 'section' ||
			tag === 'div' ||
			el.getAttribute('data-type') === 'block' ||
			el.getAttribute('display') === 'block' ||
			raw.startsWith('$$');
		el.replaceWith(makeMathEl(document, latex, isBlock));
		wechatDataFormula++;
	}
	if (wechatDataFormula) console.error(`[adapt] 微信 data-formula 公式转换 ${wechatDataFormula} 个`);

	// 2c. 知乎: .ztext-math[data-tex] -> <math data-latex>
	// 即使浏览器未滚屏触发 MathJax 懒渲染，知乎也已在 DOM 的 data-tex 属性里保留完整 LaTeX 源码。
	let zhihuTex = 0;
	for (const el of Array.from(document.querySelectorAll('.ztext-math[data-tex]'))) {
		const rawAttr = (el.getAttribute('data-tex') || '').trim();
		if (!rawAttr) continue;

		const existingMath = el.querySelector('math');
		const hasBlockMath = existingMath?.getAttribute('display') === 'block';
		const hasEeimgBlock = el.getAttribute('data-eeimg') === '2';
		const startsWithDoubleDollar = rawAttr.startsWith('$$') && rawAttr.endsWith('$$');
		const hasTrailingBreak = /\\\\\s*$/.test(rawAttr) && !/\\begin\{/.test(rawAttr);
		const hasBlockEnv = /\\begin\{(align|aligned|equation|gather|multline|cases|bmatrix|pmatrix|matrix|array)\*?\}/.test(rawAttr);

		// 独占段落的单个 .ztext-math 也视为块级（需检查父 <p> 是否只有这一个非空白子节点）
		const parent = el.parentElement;
		let standaloneInP = false;
		if (parent && (parent.tagName || '').toLowerCase() === 'p') {
			const meaningful = Array.from(parent.childNodes).filter((n) => {
				if (n === el) return true;
				if (n.nodeType === 3) return (n.textContent || '').trim().length > 0;
				return n.nodeType === 1;
			});
			if (meaningful.length === 1 && meaningful[0] === el) standaloneInP = true;
		}

		const isBlock = hasBlockMath || hasEeimgBlock || startsWithDoubleDollar || hasTrailingBreak || hasBlockEnv || standaloneInP;

		let latex = rawAttr.replace(/^\$+/, '').replace(/\$+$/, '').trim();
		// 去除知乎老版本为触发块级公式加在末尾的裸 "\\"
		if (hasTrailingBreak) {
			latex = latex.replace(/\\\\\s*$/, '').trim();
		}
		if (!latex) continue;

		el.replaceWith(makeMathEl(document, latex, isBlock));
		zhihuTex++;
	}
	if (zhihuTex) console.error(`[adapt] 知乎 ztext-math[data-tex] 公式转换 ${zhihuTex} 个`);

	// 2d. 通用图片懒加载兜底：把 data-src / data-original / data-actualsrc / data-lazy-src 提升为 src
	let lazyImgFixed = 0;
	for (const img of Array.from(document.querySelectorAll('img'))) {
		const curSrc = (img.getAttribute('src') || '').trim();
		const realSrc = (
			img.getAttribute('data-src') ||
			img.getAttribute('data-original') ||
			img.getAttribute('data-actualsrc') ||
			img.getAttribute('data-lazy-src') ||
			''
		).trim();
		if (realSrc && (!curSrc || curSrc.startsWith('data:') || curSrc.startsWith('blob:'))) {
			img.setAttribute('src', realSrc);
			lazyImgFixed++;
		}
	}
	if (lazyImgFixed) console.error(`[adapt] 懒加载图片属性提升 ${lazyImgFixed} 张`);

	// 2e. 通用清理：无信息量的文件名 caption/alt（如微信全部图片 alt/caption 都叫 image.png）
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
	result = await Defuddle(document, url, { markdown: true });
	c = result.content || '';

	// ---------- 4. 自动清理（目标是清爽干净的 Markdown）----------
	// 4a. 块级公式内部换行替换为空格：防止飞书 markdown 导入拉平换行导致命令粘连（如 "\qquad\nf(" -> "\qquadf"）
	let formulaNewlines = 0;
	c = c.replace(/\$\$([\s\S]*?)\$\$/g, (m, inner) => {
		const n = (inner.match(/\n/g) || []).length;
		if (!n) return m;
		formulaNewlines += n;
		return `$$${inner.replace(/\n/g, ' ')}$$`;
	});
	if (formulaNewlines) console.error(`[clean] 块级公式内部换行替换为空格 ${formulaNewlines} 处`);

	// 4b. 知乎站内词条链接（zhida 搜索链接带长 token，无信息量）还原为纯文字
	const zhidaLinks = (c.match(/\[[^\]]*\]\(https?:\/\/zhida\.zhihu\.com\/search[^)]*\)/g) || []).length;
	if (zhidaLinks) {
		c = c.replace(/\[([^\]]*)\]\(https?:\/\/zhida\.zhihu\.com\/search[^)]*\)/g, '$1');
		console.error(`[clean] 知乎词条链接还原为纯文字 ${zhidaLinks} 处`);
	}

	// 4c. 知乎外链跳转链接解包：https://link.zhihu.com/?target=<encoded> -> 真实 URL
	let zhihuRedirects = 0;
	c = c.replace(/https?:\/\/link\.zhihu\.com\/\?target=([^)\s"'<>]+)/g, (m, target) => {
		try {
			const decoded = decodeURIComponent(target);
			if (/^https?:\/\//i.test(decoded)) {
				zhihuRedirects++;
				return decoded;
			}
		} catch {}
		return m;
	});
	if (zhihuRedirects) console.error(`[clean] 知乎跳转外链解包 ${zhihuRedirects} 处`);

	// 4c2. 解码 <sup>/<sub> 内的方括号数字实体（defuddle/turndown 会把 <sup>[1]</sup> 转成 <sup>&#91;1&#93;</sup>，
	// 飞书导入会把 <sup> 渲染为 LaTeX 上标，未解码的 &/# 会变成 \char"26\char"2391; 乱码）
	let supEntities = 0;
	c = c.replace(/<(sup|sub)>([^<]*&#(?:91|93|x5[bd]);[^<]*)<\/\1>/gi, (m, tag, inner) => {
		const fixed = inner
			.replace(/&#(?:91|x5b);/gi, '[')
			.replace(/&#(?:93|x5d);/gi, ']');
		if (fixed !== inner) supEntities++;
		return `<${tag}>${fixed}</${tag}>`;
	});
	if (supEntities) console.error(`[clean] 上下标方括号实体还原 ${supEntities} 处`);

	// 4d. 微信尾部推广区块（“往期推荐/往期回顾”），默认截断，环境变量 CLIP_KEEP_TAIL=1 保留
	// 仅在文档后 25% 位置（且 >200 字符）触发，避免误伤正文前中段提及“往期回顾”的句子
	if (!process.env.CLIP_KEEP_TAIL) {
		const tailRe = /\n(?:#{1,6}\s+)?\*?\*?往期(推荐|回顾)/g;
		const minPos = Math.max(200, Math.floor(c.length * 0.75));
		let tailIdx = -1;
		for (const m of c.matchAll(tailRe)) {
			if (m.index >= minPos) {
				tailIdx = m.index;
				break;
			}
		}
		if (tailIdx !== -1) {
			console.error(`[clean] 截断微信尾部推广内容 ${c.length - tailIdx} 字符`);
			c = c.slice(0, tailIdx).replace(/\n+$/, '\n');
		}
	}

}

// ---------- 5. 诊断与统计（单一口径，直接复用 postcheck.mjs）----------
const { stats } = analyze(c);
const inline = stats.formulas_inline;
const block = stats.formulas_block;
const imgs = stats.images;
const headings = stats.headings;
console.error(`[result] title=${result.title || '?'} | wordCount=${result.wordCount || 0} | markdown=${c.length}字符 | 公式=${inline + block}(行内${inline}块级${block}) | 图片=${imgs} | 标题=${headings}`);

// ---------- 6. 质量判读（只提示，不改退出码）----------
const VERIFY_RE = /环境异常|完成验证后即可继续访问|访问异常|请完成验证|验证码|Just a moment|Enable JavaScript|are you a robot/i;
const qualityReasons = [];
if (social) {
	// 社交帖子天然很短：不做 200 字阈值，只拦空内容
	if (c.length < 20) qualityReasons.push(`帖子内容为空或过短（${c.length} 字符）`);
} else {
	if (VERIFY_RE.test(c.slice(0, 800))) qualityReasons.push('命中验证页/挑战页关键词');
	if ((result.wordCount || 0) < 200) qualityReasons.push(`正文 ${result.wordCount || 0} 字 < 200`);
	if (c.length < 300) qualityReasons.push(`Markdown 仅 ${c.length} 字符 < 300`);
}
if (qualityReasons.length) {
	console.error(`[quality] ⚠ 结果可疑：${qualityReasons.join('；')}`);
	if (!social) console.error('[quality] 不要直接入库；先走浏览器通道重试（见 SKILL.md 第 2 步）');
} else if (social) {
	console.error(`[quality] ✓ 社交帖子 ${result.wordCount || 0} 字、图片 ${imgs}`);
} else {
	console.error(`[quality] ✓ 正文 ${result.wordCount || 0} 字、公式 ${inline + block}、图片 ${imgs}`);
}

// YAML frontmatter：defuddle 的元信息全量落盘
const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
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
	'',
].filter((l) => l !== null).join('\n');

writeFileSync(out, fm + c);
console.error(`[result] 已保存 ${out}（含 frontmatter）`);

// 供飞书导入后回读比对的质量基线（存 <out>.baseline.json）
const baseline = { title: result.title || '', formulas: inline + block, images: imgs, headings };
try { writeFileSync(out.replace(/\.md$/, '') + '.baseline.json', JSON.stringify(baseline, null, 2)); } catch {}

// ---------- 7. 清理临时 HTML（仅清理 /tmp 下由浏览器通道产出的临时文件）----------
if (!social && htmlFile && existsSync(htmlFile) && htmlFile.startsWith('/tmp/')) {
	try { rmSync(htmlFile); } catch {}
}
