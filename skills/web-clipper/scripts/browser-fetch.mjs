// browser-fetch.mjs: 无图形环境浏览器通道（Playwright headless）
// 用途：反爬/重JS/懒渲染站点的 HTML 获取，输出渲染完成的正文 HTML 文件
// 用法: node browser-fetch.mjs <url> <output.html>
//
// 依赖: playwright（npm install playwright && npx playwright install chromium）
//       ECS 无图形界面用 headless chromium；Mac 上可用 CLIP_BROWSER_CHANNEL=chrome 复用系统 Chrome 免下载
// 登录态（可选）: CLIP_STORAGE_STATE=/path/state.json （Playwright storageState 格式，含 cookie）

import { writeFileSync, readFileSync } from 'node:fs';
import { loadDep } from './load-deps.mjs';

const { chromium } = await loadDep('playwright');

const url = process.argv[2];
const out = process.argv[3];
if (!url || !out) {
	console.error('Usage: node browser-fetch.mjs <url> <output.html>');
	process.exit(1);
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const launchOpts = {
	headless: true,
	args: [
		'--disable-blink-features=AutomationControlled', // 降低 headless 特征
		'--no-sandbox', // 容器/低权限环境需要
	],
};
if (process.env.CLIP_BROWSER_CHANNEL) launchOpts.channel = process.env.CLIP_BROWSER_CHANNEL;

const ctxOpts = { userAgent: UA, locale: 'zh-CN', viewport: { width: 1280, height: 900 } };
if (process.env.CLIP_STORAGE_STATE) ctxOpts.storageState = process.env.CLIP_STORAGE_STATE;

const browser = await chromium.launch(launchOpts);
try {
	const context = await browser.newContext(ctxOpts);
	const page = await context.newPage();

	console.error(`[nav] ${url}`);
	await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
	// 等 JS 跑完（networkidle 尽力而为，不强求）
	try { await page.waitForLoadState('networkidle', { timeout: 10000 }); } catch { /* 超时继续 */ }
	await page.waitForTimeout(1500);

	// 懒渲染触发：注入 render-trigger.js（本身是返回 JSON 字符串的 async IIFE 表达式）
	const triggerSrc = readFileSync(new URL('./render-trigger.js', import.meta.url), 'utf8');
	let info = {};
	for (let round = 0; round < 3; round++) {
		const res = await page.evaluate(triggerSrc);
		try { info = JSON.parse(res); } catch { info = {}; }
		const m = typeof info.zhihuMath === 'string' ? info.zhihuMath.match(/^(\d+)\/(\d+)$/) : null;
		if (!m || m[1] === m[2]) break; // 全部渲染完成或非知乎
		await page.waitForTimeout(1000);
	}
	console.error(`[render] ${JSON.stringify(info)}`);

	// 导出正文 HTML（选择器与 SKILL.md 里列出的其他通道保持一致）
	const html = await page.evaluate(() => {
		const c = document.querySelector('.Post-RichTextContainer, .RichText, #js_content, article');
		return c ? c.outerHTML : document.body.innerHTML;
	});

	// 反爬挑战页检测
	const challenged = html.length < 3000 || /zse-ck|验证|异常/.test(html.slice(0, 2000));
	if (challenged) {
		console.error(`[warn] 疑似反爬挑战页（${html.length} 字符），headless 被识别或需登录态`);
	}

	writeFileSync(out, html);
	console.error(`[html] 已保存 ${out} (${html.length} 字符)${challenged ? ' [疑似被拦截]' : ''}`);
} finally {
	await browser.close();
}
