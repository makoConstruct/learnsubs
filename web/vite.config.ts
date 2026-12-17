import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import type { Plugin } from 'vite';
import { check as checkRequest } from './scripts/console-check.ts';

// Dev-only (`--mode admin`): POST /__admin runs allow-listed internal Convex functions with the deploy key.
// Missing env vars fail the start with a readable message; the admin client itself is built on the first request.
function adminConsole(): Plugin {
	return {
		name: 'admin-console',
		// The console's own public client uses this, fixed at start: $app/env/public follows .svelte-kit/generated,
		// which vitest (any process loading this config) rewrites from .env.local while the console runs.
		config: () => ({ define: { __ADMIN_CONVEX_URL__: JSON.stringify(process.env.PUBLIC_CONVEX_URL ?? '') } }),
		configureServer(server) {
			if (process.env.LEARNSUBS_DEBUGGER) return; // `npm run debug`: the debugger reads its own server, not Convex
			const missing = ['PUBLIC_CONVEX_URL', 'CONVEX_DEPLOY_KEY'].filter(k => !process.env[k]);
			if (missing.length) throw new Error(`Admin console: set ${missing.join(' and ')} (the \`console\` npm script sources ../env).`);
			let client: import('./scripts/admin').AdminClient | undefined;
			server.middlewares.use('/__admin', async (req, res, next) => {
				if (req.method !== 'POST' || (req.url !== '/' && req.url !== '')) return next();
				const reply = (status: number, json: unknown) => {
					res.statusCode = status;
					res.setHeader('content-type', 'application/json');
					res.end(JSON.stringify(json));
				};
				try {
					const addr = server.httpServer?.address();
					const port = typeof addr === 'object' && addr ? addr.port : server.config.server.port;
					const refusal = checkRequest({ method: req.method ?? '', headers: req.headers as Record<string, string | undefined>, remoteAddress: req.socket.remoteAddress }, port);
					if (refusal) return reply(403, { ok: false, error: refusal });
					const { handle, MAX_BODY } = await server.ssrLoadModule('/scripts/console-proxy.ts') as typeof import('./scripts/console-proxy');
					const chunks: Buffer[] = [];
					let size = 0;
					for await (const chunk of req) {
						size += chunk.length;
						if (size > MAX_BODY) return reply(413, { ok: false, error: 'body too large' });
						chunks.push(chunk);
					}
					let body: unknown;
					try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(400, { ok: false, error: 'invalid JSON' }); }
					try {
						client ??= (await server.ssrLoadModule('/scripts/admin.ts') as typeof import('./scripts/admin')).admin().client;
					} catch (e) {
						return reply(500, { ok: false, error: e instanceof Error ? e.message : 'admin client unavailable' });
					}
					reply(200, await handle(body, client));
				} catch (e) {
					reply(500, { ok: false, error: e instanceof Error ? e.message : 'internal error' });
				}
			});
		}
	};
}

// Dev server only: the tweak panel (src/lib/Tweaks.svelte) POSTs its changed CSS variables to /__tweaks, which
// writes them to tweaks.json here, for copying back into app.css. Only from this machine.
function tweaksFile(): Plugin {
	return {
		name: 'tweaks-file',
		apply: 'serve',
		configureServer(server) {
			server.middlewares.use('/__tweaks', async (req, res, next) => {
				if (req.method !== 'POST') return next();
				const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
				const chunks: Buffer[] = [];
				let size = 0;
				for await (const chunk of req) { size += chunk.length; if (size > 256 * 1024) break; chunks.push(chunk); }
				let body: unknown;
				try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = undefined; }
				if (!local || size > 256 * 1024 || !body || typeof body !== 'object') { res.statusCode = 400; return res.end(); }
				const { writeFile } = await import('node:fs/promises');
				await writeFile(new URL('./tweaks.json', import.meta.url), JSON.stringify(body, null, '\t') + '\n');
				res.statusCode = 204;
				res.end();
			});
		}
	};
}

// Dev server only: the sample films (src/lib/samples.ts), which the site's Worker serves from R2, from ../work/samples here.
function sampleMedia(): Plugin {
	return {
		name: 'sample-media',
		apply: 'serve',
		configureServer(server) {
			server.middlewares.use('/media/samples/', async (req, res, next) => {
				const name = (req.url ?? '').slice(1).split('?')[0];
				if (!/^[a-z0-9-]+\.mp4$/.test(name) || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
				const { stat } = await import('node:fs/promises'), { createReadStream } = await import('node:fs');
				const path = new URL(`../work/samples/${name}`, import.meta.url);
				const size = await stat(path).then((s) => s.size, () => null);
				if (size === null) { res.statusCode = 404; return res.end(); }
				const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
				const start = m ? (m[1] ? Number(m[1]) : size - Number(m[2])) : 0, end = m && m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
				res.setHeader('content-type', 'video/mp4');
				res.setHeader('accept-ranges', 'bytes');
				res.setHeader('content-length', String(end - start + 1));
				if (m) { res.statusCode = 206; res.setHeader('content-range', `bytes ${start}-${end}/${size}`); }
				if (req.method === 'HEAD') return res.end();
				createReadStream(path, { start, end }).pipe(res);
			});
		}
	};
}

export default defineConfig(({ mode }) => ({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// LEARNSUBS_BUILD_DIR: only for the build test (scripts/console-build.spec.ts), so it leaves build/ alone
			adapter: adapter({ pages: process.env.LEARNSUBS_BUILD_DIR || 'build', assets: process.env.LEARNSUBS_BUILD_DIR || 'build', fallback: 'index.html' })
		}),
		tweaksFile(),
		sampleMedia(),
		...(mode === 'admin' ? [adminConsole()] : [])
	],
	// the theme defaults live in ../themes/default.json, shared with the Python renderer
	// ../env holds the deploy key and other credentials: keep Vite's default deny list and add it
	server: { fs: { allow: ['..'], deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', 'env', 'env.*'] } },
	// the lazily imported AC-3 WASM decoder (@mediabunny/ac3) is ~1.1 MB on its own
	build: { chunkSizeWarningLimit: 1500 },
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}', 'convex/*.{test,spec}.ts', 'scripts/**/*.spec.ts'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
}));
