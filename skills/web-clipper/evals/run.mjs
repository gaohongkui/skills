#!/usr/bin/env node
// 回归测试：把每个样例的 HTML 夹具喂给 clip.mjs，比对计数与基线。
// 用法: node evals/run.mjs [--out /tmp/dir]
// 退出码: 0 全过；1 有样例回退。这是测试，不是 postcheck —— 测试该失败就失败。

import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from '../scripts/postcheck.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const outIdx = process.argv.indexOf('--out');
const outDir = outIdx !== -1 ? resolve(process.argv[outIdx + 1]) : '/tmp/web-clipper-evals';
mkdirSync(outDir, { recursive: true });

const { cases } = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'));
let failed = 0;

for (const c of cases) {
	const fixture = join(here, c.fixture);
	if (!existsSync(fixture)) {
		console.log(`✖ ${c.name}: 夹具缺失 ${c.fixture}`);
		failed++;
		continue;
	}
	const out = join(outDir, `${c.name}.md`);
	const run = spawnSync(process.execPath, [join(root, 'scripts/clip.mjs'), c.sourceUrl, out, fixture], {
		encoding: 'utf8',
	});
	const stderr = `${run.stdout || ''}\n${run.stderr || ''}`;
	const quality = stderr.split('\n').find((l) => l.includes('[quality]')) || '';
	const rawOut = readFileSync(out, 'utf8');
	const { body, stats } = analyze(rawOut);

	const diffs = [];
	for (const key of ['formulas_inline', 'formulas_block', 'images', 'headings']) {
		if (c.expect[key] !== undefined && stats[key] !== c.expect[key]) {
			diffs.push(`${key} 期望 ${c.expect[key]} 实际 ${stats[key]}`);
		}
	}
	const words = Number((stderr.match(/wordCount=(\d+)/) || [])[1] || 0);
	if (c.expect.minWords && words < c.expect.minWords) {
		diffs.push(`wordCount 期望 ≥${c.expect.minWords} 实际 ${words}`);
	}
	for (const s of c.mustContain || []) {
		if (!body.includes(s)) diffs.push(`正文缺少预期片段: ${JSON.stringify(s)}`);
	}
	for (const s of c.mustNotContain || []) {
		if (body.includes(s)) diffs.push(`正文仍残留应清理片段: ${JSON.stringify(s)}`);
	}

	if (diffs.length) {
		failed++;
		console.log(`✖ ${c.name} (${c.site})`);
		for (const d of diffs) console.log(`    ${d}`);
		console.log(`    ${quality.trim()}`);
	} else {
		console.log(`✔ ${c.name} (${c.site})  公式 ${stats.formulas_inline + stats.formulas_block} / 图片 ${stats.images} / ${words} 字`);
		console.log(`    ${quality.trim()}`);
	}
}

console.log('');
console.log(failed ? `${failed}/${cases.length} 个样例回退` : `${cases.length}/${cases.length} 个样例通过`);
process.exit(failed ? 1 : 0);
