import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

let directory: string, base: string, server: ViteDevServer;
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-identity-'));
	const fixture = (name: string, source: string) => { const path = join(directory, name); writeFileSync(path, source); return path; };
	const tsconfig = fixture('tsconfig.json', '{}');
	const client = fixture('client.js', `import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js';
export const useQuery=(reference,args)=>({get data(){if(getFunctionName(reference)==='library:unresolved')return {items:[{id:'entry-1',_id:'entry-1',no:42,title:'Moon',edition:'Blu-ray'}],nextCursor:null};const a=typeof args==='function'?args():args;window.suggestionQuery=a;return a==='skip'?[]:window.ambiguous??[{id:'existing-title',title:a.title,kind:a.kind}];},isLoading:false});
export const useConvexClient=()=>({mutation:async(reference,args)=>{window.calls.push({name:getFunctionName(reference),args});if(window.delay)await new Promise(r=>window.release=r);if(window.fail)throw new Error('server failed');return {workId:'confirmed-work',title:args.kind==='series'?'Moon · S00E02':args.title};}});`);
	fixture('mount.js', `import {mount} from 'svelte'; import Picker from '/src/lib/library/IdentityPicker.svelte'; import Admin from '/src/lib/library/LibraryAdmin.svelte'; window.calls=[];window.selected=null;if(location.search==='?admin')mount(Admin,{target:document.querySelector('#app'),props:{key:'admin-key'}});else mount(Picker,{target:document.querySelector('#app'),props:{initialTitle:'Moon',...(window.hints??{}),onselect:s=>window.selected=s}});`);
	server = await createServer({ configFile: false, root: resolve('.'), tsconfig, cacheDir: join(directory, 'vite'), plugins: [svelte({ configFile: false })],
		resolve: { dedupe: ['svelte', 'convex'], conditions: ['browser'], alias: { 'convex-svelte': client } },
		server: { host: '127.0.0.1', port: 0, hmr: false, ws: false, fs: { allow: [resolve('..'), directory] } } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });
test.beforeEach(async ({ page }) => {
	await page.route('**/identity-test*', route => route.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs/${directory}/mount.js"></script>` }));
	await page.goto(`${base}identity-test`);
});

test('confirms the entered film title and editing requires confirmation again', async ({ page }) => {
	await page.getByRole('textbox', { name: 'Film title', exact: true }).fill('  Moon revised  ');
	await page.getByRole('button', { name: 'Confirm film', exact: true }).click();
	await expect(page.getByRole('status')).toContainText('confirmed');
	expect(await page.evaluate(() => (window as any).calls)).toEqual([{ name: 'identity:confirm', args: { title: 'Moon revised', kind: 'movie' } }]);
	expect(await page.evaluate(() => (window as any).selected)).toEqual({ workId: 'confirmed-work', title: 'Moon revised' });
	await page.getByRole('textbox', { name: 'Film title', exact: true }).fill('Another film');
	expect(await page.evaluate(() => (window as any).selected)).toBeNull();
});

test('episode hints require an explicit season and confirm exact specials coordinates', async ({ page }) => {
	await page.addInitScript(() => { (window as any).hints = { initialKind: 'series', initialEpisodeNumber: 2 }; });
	await page.reload();
	await expect(page.getByLabel('Season', { exact: true })).toHaveValue('');
	await expect(page.getByLabel('Episode', { exact: true })).toHaveValue('2');
	const confirm = page.getByRole('button', { name: 'Confirm episode', exact: true });
	await expect(confirm).toBeDisabled();
	await page.getByLabel('Season', { exact: true }).fill('0');
	await page.getByLabel('Episode', { exact: true }).fill('0');
	await expect(confirm).toBeDisabled();
	await page.getByLabel('Episode', { exact: true }).fill('2');
	await confirm.click();
	await expect(page.getByRole('status')).toContainText('confirmed');
	expect(await page.evaluate(() => (window as any).calls.at(-1))).toEqual({ name: 'identity:confirm', args: { title: 'Moon', kind: 'series', seasonNumber: 0, episodeNumber: 2 } });
	expect(await page.evaluate(() => (window as any).selected)).toEqual({ workId: 'confirmed-work', title: 'Moon · S00E02' });
	await page.getByLabel('Episode', { exact: true }).fill('3');
	expect(await page.evaluate(() => (window as any).selected)).toBeNull();
});

test('switching film and TV invalidates confirmation and omits episode fields for films', async ({ page }) => {
	await page.getByRole('button', { name: 'Confirm film', exact: true }).click();
	await expect(page.getByRole('status')).toContainText('confirmed');
	await page.getByRole('radio', { name: 'TV / anime episode' }).check();
	expect(await page.evaluate(() => (window as any).selected)).toBeNull();
	await page.getByLabel('Season', { exact: true }).fill('4');
	await page.getByLabel('Episode', { exact: true }).fill('5');
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Confirm film', exact: true }).click();
	await expect(page.getByRole('status')).toContainText('confirmed');
	expect(await page.evaluate(() => (window as any).calls.at(-1).args)).toEqual({ title: 'Moon', kind: 'movie' });
});

test('an explicitly selected local suggestion supplies its identity until the title is edited', async ({ page }) => {
	await page.getByRole('button', { name: 'Use Moon', exact: true }).click();
	await page.getByRole('button', { name: 'Confirm film', exact: true }).click();
	await expect(page.getByRole('status')).toContainText('confirmed');
	expect(await page.evaluate(() => (window as any).calls.at(-1).args)).toEqual({ title: 'Moon', kind: 'movie', existingId: 'existing-title' });
	await page.getByRole('textbox', { name: 'Film title', exact: true }).fill('Moon revised');
	await page.getByRole('button', { name: 'Confirm film', exact: true }).click();
	await expect(page.getByRole('status')).toContainText('confirmed');
	expect(await page.evaluate(() => (window as any).calls.at(-1).args)).toEqual({ title: 'Moon revised', kind: 'movie' });
});

test('a late confirmation cannot restore an identity after the title is edited', async ({ page }) => {
	await page.evaluate(() => { (window as any).delay = true; });
	await page.getByRole('button', { name: 'Confirm film', exact: true }).click();
	await expect.poll(() => page.evaluate(() => typeof (window as any).release)).toBe('function');
	await page.getByRole('textbox', { name: 'Film title', exact: true }).fill('New title');
	await page.evaluate(() => { (window as any).release(); });
	await expect(page.getByRole('button', { name: 'Confirm film', exact: true })).toBeEnabled();
	expect(await page.evaluate(() => (window as any).selected)).toBeNull();
});

test('same-title suggestions show editions and inspect links before explicit selection', async ({ page }) => {
	await page.addInitScript(() => { (window as any).ambiguous = [
		{ id: 'old-film', title: 'Moon', kind: 'movie', examples: [{ no: 10, edition: 'Moon.1980.DVD.mkv' }] },
		{ id: 'new-film', title: 'Moon', kind: 'movie', examples: [{ no: 20, edition: 'Moon.2009.BluRay.mkv' }] }
	]; });
	await page.reload();
	const old = page.getByRole('listitem').filter({ hasText: 'Moon.1980.DVD.mkv' });
	const newer = page.getByRole('listitem').filter({ hasText: 'Moon.2009.BluRay.mkv' });
	await expect(old.getByRole('link', { name: 'View versions' })).toHaveAttribute('href', '/library/old-film');
	await expect(newer.getByRole('link', { name: 'View versions' })).toHaveAttribute('href', '/library/new-film');
	await newer.getByRole('button', { name: 'Use Moon' }).click();
	await page.getByRole('button', { name: 'Confirm film', exact: true }).click();
	await expect(page.getByRole('status')).toContainText('confirmed');
	expect(await page.evaluate(() => (window as any).calls.at(-1).args.existingId)).toBe('new-film');
});

test('admin linking requires the current confirmed identity and preserves the entry ID', async ({ page }) => {
	await page.goto(`${base}identity-test?admin`);
	await page.getByRole('button', { name: 'Identify', exact: true }).click();
	const link = page.getByRole('button', { name: 'Link this entry', exact: true });
	await expect(link).toBeDisabled();
	await page.getByRole('button', { name: 'Confirm film', exact: true }).click();
	await expect(link).toBeEnabled();
	await page.getByRole('textbox', { name: 'Film title', exact: true }).fill('Corrected title');
	await expect(link).toBeDisabled();
	await page.getByRole('button', { name: 'Confirm film', exact: true }).click();
	await link.click();
	await expect(page.getByRole('status')).toContainText('linked to Corrected title');
	expect(await page.evaluate(() => (window as any).calls.at(-1))).toEqual({ name: 'library:linkEntry', args: { key: 'admin-key', entryId: 'entry-1', workId: 'confirmed-work' } });
});
