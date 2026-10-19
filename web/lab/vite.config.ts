import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';

// Deliberately separate from SvelteKit: no Convex environment, backend, service worker or account.
export default defineConfig({
	root: fileURLToPath(new URL('.', import.meta.url)),
	tsconfig: fileURLToPath(new URL('tsconfig.json', import.meta.url)),
	plugins: [svelte({ configFile: false })],
	resolve: { dedupe: ['svelte'], conditions: ['browser'] },
	server: { host: '127.0.0.1', port: 5174, fs: { allow: [fileURLToPath(new URL('../..', import.meta.url))] } },
	build: { outDir: '../dist/lab', emptyOutDir: true, chunkSizeWarningLimit: 1500 }
});
