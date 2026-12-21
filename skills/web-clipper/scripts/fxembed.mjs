// web-clipper: X/Twitter 与 Bluesky 帖子/线程剪藏（FxEmbed 公共 API）
//
// API 文档: https://docs.fxembed.com/api/introduction/
//   - 免登录、免 API Key；公共实例限流 1000 次/分钟/IP
//   - X/Twitter: https://api.fxtwitter.com/2/...   （环境变量 FXEMBED_TWITTER_API 可覆盖为自托管实例）
//   - Bluesky:   https://api.fxbsky.app/2/...      （环境变量 FXEMBED_BLUESKY_API 可覆盖）
//
// 由 clip.mjs 自动调用：检测到 x.com / twitter.com / bsky.app 帖子链接时走这里，
// 不再直连抓取（X 未登录只能拿到 JS 壳），把 API 的 JSON 渲染成干净 Markdown。
// 也导出纯函数 renderSocialPayload()，evals 用离线 JSON 夹具回归。

import { readFileSync } from 'node:fs';

const TWITTER_BASE = (process.env.FXEMBED_TWITTER_API || 'https://api.fxtwitter.com').replace(/\/+$/, '');
const BLUESKY_BASE = (process.env.FXEMBED_BLUESKY_API || 'https://api.fxbsky.app').replace(/\/+$/, '');

const TWITTER_HOST_RE = /^(?:(?:www|mobile|m)\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx|fixvx|twittpr)\.com$/i;
const BLUESKY_HOST_RE = /^(?:www\.)?(?:bsky\.app|fxbsky\.app)$/i;

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const SITE_LABEL = { twitter: 'X (Twitter)', bluesky: 'Bluesky' };
const DOMAIN_LABEL = { twitter: 'x.com', bluesky: 'bsky.app' };

/** 识别 X/Twitter、Bluesky 帖子链接。返回 { platform, apiUrl, ... } 或 null */
export function detectSocialUrl(rawUrl) {
	let u;
	try { u = new URL(String(rawUrl || '').trim()); } catch { return null; }
	if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
	const host = u.hostname.toLowerCase();

	if (TWITTER_HOST_RE.test(host)) {
		const m = u.pathname.match(/\/(?:i\/web\/)?status(?:es)?\/(\d+)/i);
		if (!m) return null; // /i/article/...、个人主页、搜索页等不走这里
		return { platform: 'twitter', id: m[1], apiUrl: `${TWITTER_BASE}/2/thread/${m[1]}` };
	}
	if (BLUESKY_HOST_RE.test(host)) {
		const m = u.pathname.match(/\/profile\/([^/]+)\/post\/([^/]+)/i);
		if (!m) return null;
		const handle = decodeURIComponent(m[1]);
		const rkey = m[2];
		return {
			platform: 'bluesky',
			handle,
			rkey,
			apiUrl: `${BLUESKY_BASE}/2/thread/${handle}/${rkey}`,
		};
	}
	return null;
}

async function fetchFxJson(apiUrl) {
	let lastErr;
	for (let attempt = 1; attempt <= 2; attempt++) {
		try {
			const res = await fetch(apiUrl, {
				headers: { 'User-Agent': UA, 'Accept': 'application/json' },
				signal: AbortSignal.timeout(20000),
			});
			let data = null;
			try { data = await res.json(); } catch {}
			const code = data?.code ?? res.status;
			if (res.ok && code === 200 && data?.status) return data;
			const msg = data?.message ? `：${data.message}` : '';
			lastErr = new Error(`FxEmbed API 返回 ${code}${msg}`);
			if (code < 500) break; // 4xx（私密/已删/不存在）不重试
		} catch (e) {
			lastErr = new Error(`FxEmbed API 请求失败：${e.message}`);
		}
		if (attempt < 2) await new Promise((r) => setTimeout(r, 800));
	}
	throw lastErr;
}

// ---------- 文本工具 ----------
const clean = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function altText(s) {
	const t = oneLine(s).replace(/[[\]]/g, '');
	return t.length > 100 ? `${t.slice(0, 99)}…` : t;
}

function isoDate(st) {
	if (!st) return '';
	if (typeof st.created_timestamp === 'number' && st.created_timestamp > 0) {
		return new Date(st.created_timestamp * 1000).toISOString();
	}
	if (st.created_at) {
		const d = new Date(st.created_at);
		if (!Number.isNaN(d.getTime())) return d.toISOString();
	}
	return '';
}

function blockquote(md) {
	return md.split('\n').map((l) => (l.trim() ? `> ${l}` : '>')).join('\n');
}

function authorLabel(a) {
	if (!a) return '';
	const name = oneLine(a.name || '');
	const sn = a.screen_name ? `@${a.screen_name}` : '';
	if (name && sn && name.toLowerCase() !== String(a.screen_name).toLowerCase()) return `${name} (${sn})`;
	return sn || name;
}

/** 粗略字数：CJK 字符逐字计 + 拉丁/数字按词计（与 defuddle wordCount 口径接近） */
function countWords(s) {
	const cjkRe = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/g;
	const cjk = (s.match(cjkRe) || []).length;
	const latin = (s.replace(cjkRe, ' ').match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length;
	return cjk + latin;
}

function stripMarkdown(md) {
	return md
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/^#{1,6}\s*/gm, '')
		.replace(/^[>\-*+]\s*/gm, '')
		.replace(/[*_`~]/g, ' ');
}

// ---------- 媒体 / 引用 / 投票 / 文章 ----------
function renderMedia(media, lines) {
	if (!media) return;
	const items = Array.isArray(media.all) && media.all.length
		? media.all
		: [...(media.photos || []), ...(media.videos || []), ...(media.external ? [media.external] : [])];
	for (const it of items) {
		if (!it || !it.url) continue;
		const type = String(it.type || '').toLowerCase();
		if (type === 'photo') {
			lines.push(`![${altText(it.altText)}](${it.url})`);
		} else if (type === 'video' || type === 'gif') {
			const label = type === 'gif' ? 'GIF' : '视频';
			const dur = it.duration ? ` ${Math.round(it.duration)}s` : '';
			if (it.thumbnail_url) lines.push(`![${label}封面](${it.thumbnail_url})`);
			lines.push(`[▶ ${label}${dur}](${it.url})`);
		} else if (type === 'external') {
			const label = it.type === 'video' ? '外部视频' : '外部媒体';
			if (it.thumbnail_url) lines.push(`![${label}封面](${it.thumbnail_url})`);
			lines.push(`[${label}](${it.url})`);
		}
	}
}

function renderQuote(q, lines) {
	if (!q || q.type === 'tombstone' || (!q.text && !q.author)) return;
	const who = q.author?.screen_name ? `@${q.author.screen_name}` : (oneLine(q.author?.name) || '引用');
	const parts = [`**引用 ${who}**`];
	const qt = clean(q.text ?? q.raw_text?.text ?? '');
	if (qt) parts.push(qt);
	const mediaLines = [];
	renderMedia(q.media, mediaLines);
	parts.push(...mediaLines);
	if (q.url) parts.push(`[原帖](${q.url})`);
	lines.push(blockquote(parts.join('\n\n')));
}

function renderPoll(poll, lines) {
	const choices = poll.choices || [];
	if (!choices.length) return;
	const total = typeof poll.total_votes === 'number' ? poll.total_votes : null;
	const out = [`**投票**${total !== null ? `（共 ${total} 票）` : ''}`];
	for (const c of choices) {
		const pct = typeof c.percentage === 'number' ? `${c.percentage}%` : '';
		const cnt = typeof c.count === 'number' ? `（${c.count} 票）` : '';
		out.push(`- ${oneLine(c.label)} — ${pct}${cnt}`);
	}
	lines.push(out.join('\n'));
}

function renderArticle(article, lines) {
	if (!article) return;
	const blocks = article.content?.blocks;
	if (Array.isArray(blocks) && blocks.length) {
		// Draft.js raw：entityMap 在接口里是数组（也兼容对象），key -> value
		const ent = new Map();
		const em = article.content.entityMap;
		for (const e of Array.isArray(em) ? em : Object.values(em || {})) {
			if (e && e.key !== undefined) ent.set(String(e.key), e.value);
		}
		const mediaById = new Map();
		for (const m of article.media_entities || []) {
			const info = m.media_info || {};
			const u = info.original_img_url || info.media_url_https || info.url;
			if (u) mediaById.set(String(m.media_id ?? m.id), u);
		}
		let listBuf = [];
		const flushList = () => { if (listBuf.length) { lines.push(listBuf.join('\n')); listBuf = []; } };
		for (const b of blocks) {
			const t = clean(b.text);
			const type = b.type || 'unstyled';
			if (type === 'atomic' || !t) {
				for (const r of b.entityRanges || []) {
					const v = ent.get(String(r.key));
					if (!v) continue;
					if (v.type === 'MARKDOWN' && v.data?.markdown) { flushList(); lines.push(clean(v.data.markdown)); }
					else if (v.type === 'MEDIA') {
						flushList();
						for (const it of v.data?.mediaItems || []) {
							const u = mediaById.get(String(it.mediaId));
							if (u) lines.push(`![](${u})`);
						}
					} else if (v.type === 'TWEET' && v.data?.tweetId) { flushList(); lines.push(`https://x.com/i/status/${v.data.tweetId}`); }
				}
				continue;
			}
			if (type === 'header-one') { flushList(); lines.push(`## ${t}`); }
			else if (type === 'header-two') { flushList(); lines.push(`### ${t}`); }
			else if (type === 'header-three') { flushList(); lines.push(`#### ${t}`); }
			else if (type === 'blockquote') { flushList(); lines.push(blockquote(t)); }
			else if (type === 'unordered-list-item') listBuf.push(`- ${t}`);
			else if (type === 'ordered-list-item') listBuf.push(`${listBuf.length + 1}. ${t}`);
			else { flushList(); lines.push(t); }
		}
		flushList();
		if (lines.length) return;
	}
	// 兜底：没有正文块时只给标题/摘要（完整正文在 X 端，API 不提供）
	const cover = article.cover_media?.media_info?.original_img_url;
	if (cover) lines.push(`![](${cover})`);
	if (article.preview_text) lines.push(clean(article.preview_text));
}

function renderStatusBody(st) {
	const lines = [];
	const text = clean(st.text ?? st.raw_text?.text ?? '');
	if (text) lines.push(text);
	renderMedia(st.media, lines);
	if (st.quote) renderQuote(st.quote, lines);
	if (st.poll?.choices?.length) renderPoll(st.poll, lines);
	if (st.card?.url && !text.includes(st.card.url)) {
		const title = oneLine(st.card.title || '').replace(/[[\]]/g, '');
		const desc = oneLine(st.card.description || '');
		lines.push(`🔗 ${title ? `[${title}](${st.card.url})` : st.card.url}${desc ? ` — ${desc}` : ''}`);
	}
	if (st.article) renderArticle(st.article, lines);
	if (st.community_note?.text) lines.push(blockquote(`**社区备注**：${clean(st.community_note.text)}`));
	return lines.filter(Boolean).join('\n\n');
}

function deriveTitle(root, platform) {
	if (root?.article?.title) return oneLine(root.article.title);
	const text = clean(root?.text ?? root?.raw_text?.text ?? '');
	const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean) || '';
	const who = root?.author?.screen_name ? `@${root.author.screen_name}` : '';
	if (!firstLine) return `${who ? `${who} 的` : ''}${SITE_LABEL[platform] || platform} 帖子`;
	const short = firstLine.length > 60 ? `${firstLine.slice(0, 59)}…` : firstLine;
	return who ? `${who}：${short}` : short;
}

/** 把 FxEmbed API 的 thread 响应渲染成 clip.mjs 需要的 result 对象（纯函数，可离线测试） */
export function renderSocialPayload(payload, url, info = {}) {
	const platform = info.platform || payload?.status?.provider || (payload?.status?.at_uri ? 'bluesky' : 'twitter');
	const thread = (Array.isArray(payload?.thread) ? payload.thread : []).filter(Boolean);
	const statuses = thread.length ? thread : [payload?.status].filter(Boolean);
	if (!statuses.length) throw new Error('FxEmbed API 响应里没有帖子内容');

	const root = statuses[0];
	const multi = statuses.length > 1;
	const blocks = statuses.map((st, i) => {
		const body = renderStatusBody(st);
		if (!multi) return body;
		const sn = st.author?.screen_name ? ` · @${st.author.screen_name}` : '';
		return `### ${i + 1}/${statuses.length}${sn}\n\n${body}`;
	});
	const content = `${blocks.filter(Boolean).join('\n\n').trim()}\n`;
	const rootText = clean(root.text ?? root.raw_text?.text ?? '');

	return {
		title: deriveTitle(root, platform),
		author: authorLabel(root.author),
		site: SITE_LABEL[platform] || platform,
		published: isoDate(root),
		domain: DOMAIN_LABEL[platform] || '',
		language: root.lang || '',
		description: oneLine(rootText).slice(0, 200),
		wordCount: countWords(stripMarkdown(content)),
		content,
		statusCount: statuses.length,
		platform,
		sourceUrl: url,
	};
}

/**
 * 剪藏一个 X/Twitter 或 Bluesky 帖子链接。
 * @param {string} url
 * @param {object} [info] detectSocialUrl(url) 的结果
 * @param {{fixtureJson?: string}} [opts] fixtureJson: 离线夹具（API 响应 JSON 路径），不联网
 */
export async function clipSocial(url, info = detectSocialUrl(url), opts = {}) {
	if (!info) throw new Error('不是可识别的 X/Twitter 或 Bluesky 帖子链接');
	const payload = opts.fixtureJson
		? JSON.parse(readFileSync(opts.fixtureJson, 'utf8'))
		: await fetchFxJson(info.apiUrl);
	return renderSocialPayload(payload, url, info);
}
