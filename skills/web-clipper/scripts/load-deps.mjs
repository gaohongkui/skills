// load-deps.mjs: 跨路径加载 npm 依赖（优先全局 npm，绝不要求在 NAS 装 node_modules）
// 查找顺序：
//   1. $CLIP_DEPS_DIR/node_modules（显式指定）
//   2. 全局 npm node_modules（npm install -g：NODE_PATH / NPM_CONFIG_PREFIX / <node前缀>/lib/node_modules）
//   3. ~/.local/share/web-clipper/node_modules 或 ~/.cache/web-clipper/node_modules（本机隔离安装）
//   4. <scripts目录>/node_modules（兼容本地磁盘直接 npm install）

import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

function getCandidateNodeModulesDirs() {
	const dirs = [];
	if (process.env.CLIP_DEPS_DIR) dirs.push(join(process.env.CLIP_DEPS_DIR, 'node_modules'));

	if (process.env.NODE_PATH) {
		for (const p of process.env.NODE_PATH.split(delimiter).filter(Boolean)) dirs.push(p);
	}
	if (process.env.NPM_CONFIG_PREFIX) {
		dirs.push(join(process.env.NPM_CONFIG_PREFIX, 'lib', 'node_modules'));
		dirs.push(join(process.env.NPM_CONFIG_PREFIX, 'node_modules'));
	}
	// 与当前 node 可执行文件同前缀的全局目录（Homebrew / nvm / fnm / Volta / Linux /usr/local 等均适用）
	dirs.push(resolve(dirname(process.execPath), '..', 'lib', 'node_modules'));
	dirs.push('/opt/homebrew/lib/node_modules');
	dirs.push('/usr/local/lib/node_modules');

	dirs.push(join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'web-clipper', 'node_modules'));
	dirs.push(join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'web-clipper', 'node_modules'));
	dirs.push(join(__dirname, 'node_modules'));

	return [...new Set(dirs)];
}

function resolveEntry(pkgDir, subpath) {
	const pkgJsonPath = join(pkgDir, 'package.json');
	if (!existsSync(pkgJsonPath)) return null;
	const meta = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));

	let entry = null;
	if (meta.exports) {
		if (typeof meta.exports === 'string') {
			entry = subpath === '.' ? meta.exports : null;
		} else {
			const target = meta.exports[subpath] ?? (subpath === '.' ? meta.exports : null);
			if (typeof target === 'string') entry = target;
			else if (target && typeof target === 'object') {
				entry = target.import || target.node || target.default || target.require || null;
				if (entry && typeof entry === 'object') {
					entry = entry.import || entry.default || entry.require || null;
				}
			}
		}
	}
	if (!entry && subpath === '.') {
		entry = meta.module || meta.main || 'index.js';
	}
	return entry ? join(pkgDir, entry) : null;
}

export async function loadDep(pkg, subpath = '.') {
	const dirs = getCandidateNodeModulesDirs();

	for (const nmDir of dirs) {
		const pkgDir = join(nmDir, pkg);
		const entryPath = resolveEntry(pkgDir, subpath);
		if (entryPath && existsSync(entryPath)) {
			return await import(pathToFileURL(entryPath).href);
		}
	}

	const pkgHint = pkg === 'playwright' ? 'playwright' : 'defuddle linkedom';
	console.error(`[deps] 未找到依赖 "${pkg}"（已查找 ${dirs.join(', ')}）`);
	console.error(`[deps] 请在本机 SSD 安装（不要装在 NAS/仓库内）：`);
	console.error(`       推荐（全局安装）: npm install -g ${pkgHint}`);
	console.error(`       备选（隔离目录）: npm --prefix ~/.local/share/web-clipper install ${pkgHint}`);
	process.exit(2);
}
