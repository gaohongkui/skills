// web-clipper: 导入前风险扫描 + 质量基线统计 + 与基线比对
// 用法:
//   node postcheck.mjs <article.md> [--baseline <article.baseline.json>]
//   node postcheck.mjs --strip-frontmatter <article.md> [body.md]
//
// 作用：
//   1. 扫描 markdown 中"下游导入方（飞书等）可能出错"的模式，输出 warning（不修改内容）
//   2. 输出质量基线 JSON（公式/图片/标题计数），供导入后回读比对
//   3. 传 --baseline 时，与 clip.mjs 写下的基线比对（同一份统计口径，不重复实现）
//   4. 传 --strip-frontmatter 时，跨平台安全剥离 YAML frontmatter（替代不兼容 macOS 的 GNU sed）
//
// 设计原则：只诊断、不修复；退出码恒为 0（不拦截，只提示）。
// 修内容是猜测语义，交给 Agent 判断。

import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** 剥掉 YAML frontmatter，只留正文 */
export function stripFrontmatter(md) {
	if (!md.startsWith('---\n') && !md.startsWith('---\r\n')) return md;
	const match = md.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/);
	return match ? md.slice(match[0].length) : md;
}

/** 飞书 DocX 导入兼容转换：把飞书 KaTeX 不支持的 \tag{...} 转为 \quad (...)，避免整条公式被过滤 */
export function toFeishuCompat(md) {
	return md.replace(/\$\$([\s\S]*?)\$\$/g, (m, inner) => {
		if (!/\\tag\*?\{/.test(inner)) return m;
		const fixed = inner
			.replace(/\\tag\*\{([^}]+)\}/g, '\\quad $1')
			.replace(/\\tag\{([^}]+)\}/g, '\\quad ($1)');
		return `$$${fixed}$$`;
	});
}

/** 统计 + 风险扫描。计数口径只在这里实现一次，clip.mjs 与 evals 均复用它。 */
export function analyze(raw) {
	const md = stripFrontmatter(raw);
	const warnings = [];
	const stats = { formulas_inline: 0, formulas_block: 0, images: 0, headings: 0, code_blocks: 0 };

	// 挖掉代码块后再统计公式，避免代码里的 $ 干扰
	const noCode = md.replace(/```[\s\S]*?```/g, '```\n```\n');
	// 先数块公式，再剥离块公式后数行内公式，避免单行 $$...$$ 被行内正则重复计数
	stats.formulas_block = (noCode.match(/\$\$[\s\S]+?\$\$/g) || []).length;
	const noBlockFormula = noCode.replace(/\$\$[\s\S]+?\$\$/g, '');
	stats.formulas_inline = (noBlockFormula.match(/(?<!\$)\$(?!\$)[^$\n]+?(?<!\$)\$(?!\$)/g) || []).length;
	stats.images = (md.match(/!\[[^\]]*\]\([^)]+\)/g) || []).length;
	stats.headings = (md.match(/^#{1,6} /gm) || []).length;
	stats.code_blocks = Math.floor((md.match(/^```/gm) || []).length / 2);

	// 1. 块级公式内含换行：飞书导入会把 $$ 内换行拉平，可能产生未定义命令导致整条公式被过滤
	let tagCount = 0;
	for (const m of noCode.matchAll(/\$\$([\s\S]*?)\$\$/g)) {
		if (m[1].includes('\n')) {
			warnings.push(`块级公式内含换行（导入飞书会被拉平，有整条过滤风险）: ${m[1].trim().slice(0, 60)}...`);
		}
		if (/\\tag\*?\{/.test(m[1])) tagCount++;
	}
	if (tagCount) {
		warnings.push(`发现 ${tagCount} 条块级公式含 \\tag{...} 编号（飞书公式块不支持，会被整条过滤；导入飞书前请加 --feishu 自动转为 \\quad (...)）`);
	}

	// 2. 行内公式跨行：$...$ 中间有换行的成对 $，飞书不认
	for (const line of noCode.split('\n')) {
		if (/^[^`]/.test(line) && (line.match(/\$/g) || []).length >= 2 && !line.includes('$$')) {
			if ((line.match(/(?<!\$)\$(?!\$)/g) || []).length % 2 === 1) {
				warnings.push(`行内 $ 疑似未闭合（奇数个）: ${line.trim().slice(0, 60)}...`);
			}
		}
	}

	// 3. 孤立 ** 残留（源文本作者未成功加粗/解析失败），只提示不修
	let starLines = 0;
	for (const line of noCode.split('\n')) {
		if (line.includes('**') && (line.match(/\*\*/g) || []).length % 2 === 1) starLines++;
	}
	if (starLines) warnings.push(`发现 ${starLines} 行 ** 数量为奇数，疑似加粗标记残留（建议人工确认，勿自动改）`);

	// 4. 外链图片域提示：导入时会被下载转存，部分站点防盗链会失败
	const imgDomains = {};
	for (const m of md.matchAll(/!\[[^\]]*\]\(https?:\/\/([^/)]+)/g)) {
		imgDomains[m[1]] = (imgDomains[m[1]] || 0) + 1;
	}
	for (const [d, n] of Object.entries(imgDomains)) {
		warnings.push(`图片外链域 ${d} x${n}（导入飞书将下载转存，防盗链域可能失败）`);
	}

	return { body: md, stats, warnings };
}

/** 与 clip.mjs 写下的基线比对，返回差异描述（空数组表示一致） */
export function compareBaseline(stats, baseline) {
	const diffs = [];
	const pairs = [
		['formulas', (s) => s.formulas_inline + s.formulas_block],
		['images', (s) => s.images],
		['headings', (s) => s.headings],
	];
	for (const [key, pick] of pairs) {
		if (typeof baseline[key] !== 'number') continue;
		const now = pick(stats);
		if (now !== baseline[key]) diffs.push(`${key}: 剪藏时 ${baseline[key]} → 现在 ${now}`);
	}
	return diffs;
}

function main() {
	const argv = process.argv.slice(2);
	if (argv.includes('--strip-frontmatter')) {
		const feishu = argv.includes('--feishu');
		const args = argv.filter((a) => a !== '--strip-frontmatter' && a !== '--feishu');
		const src = args[0];
		const dst = args[1];
		if (!src) {
			console.error('Usage: node postcheck.mjs --strip-frontmatter [--feishu] <article.md> [body.md]');
			process.exit(1);
		}
		let body = stripFrontmatter(readFileSync(src, 'utf8'));
		if (feishu) body = toFeishuCompat(body);
		if (dst) writeFileSync(dst, body);
		else process.stdout.write(body);
		return;
	}

	const file = argv.find((a) => !a.startsWith('--'));
	const baselineIdx = argv.indexOf('--baseline');
	const baselinePath = baselineIdx !== -1 ? argv[baselineIdx + 1] : null;

	if (!file) {
		console.error('Usage: node postcheck.mjs <article.md> [--baseline <article.baseline.json>]');
		process.exit(0);
	}

	const raw = readFileSync(file, 'utf8');
	const { stats, warnings } = analyze(raw);

	let baseline = null;
	if (baselinePath) {
		if (!existsSync(baselinePath)) {
			warnings.push(`基线文件不存在：${baselinePath}（跳过比对）`);
		} else {
			baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
			const diffs = compareBaseline(stats, baseline);
			if (diffs.length) warnings.push(`与剪藏基线不一致：${diffs.join('；')}`);
		}
	}

	console.log(JSON.stringify({ file, baseline: baseline ?? undefined, stats, warnings }, null, 2));
	if (warnings.length) console.error(`[postcheck] ${warnings.length} 条提示（见上方 JSON）`);
	else console.error('[postcheck] 无风险项');
}

// 仅在被直接执行时跑 CLI，被 clip.mjs / evals 导入时不执行（用 realpathSync 兼容 symlink 路径）
if (process.argv[1]) {
	let entryUrl;
	try { entryUrl = pathToFileURL(realpathSync(process.argv[1])).href; } catch { entryUrl = pathToFileURL(process.argv[1]).href; }
	if (import.meta.url === entryUrl) main();
}
