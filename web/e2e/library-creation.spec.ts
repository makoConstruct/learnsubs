import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

let directory: string, base: string, server: ViteDevServer;
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-creation-'));
	const fixture = (name: string, source: string) => { const path = join(directory, name); writeFileSync(path, source); return path; };
	const tsconfig = fixture('tsconfig.json', '{}');
	const client = fixture('client.js', `import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js';
export function useQuery(reference,args) { const name=getFunctionName(reference); const a=typeof args==='function'?args():args;window.queries??=[];window.queries.push({name,args:a}); return {isLoading:false,data:name==='identity:suggest'?[]:name==='settings:open'?{jobs:true,transcribe:true,pipelineFormatVersion:window.pipelineVersion??2}:name==='compatibility:status'?{retention:true,automaticReuse:false}:null}; }
export const useConvexClient=()=>({ mutation:async(reference,args)=>{ const name=getFunctionName(reference); window.calls.push({name,args});
 if(name==='identity:confirm')return {workId:'confirmed-work',title:args.kind==='series'?'Tenmaku no Jaadugar · S03E02':args.title}; if(name==='jobs:create') return 'fixture-job'; if(name==='jobs:uploadUrl') return {url:new URL('/fixture-upload',location.href).href}; return true;
}, action:async()=>{throw new Error('Unexpected action');} });`);
	const audio = fixture('audio.js', `export const audioTracks=async()=>[{number:2,language:'jpn',channels:2,seconds:600}]; export const extractAudio=async()=>new Blob(['fixture']);`);
	const probe = fixture('probe.js', `export const videoDuration=async()=>600; export const probeMedia=async()=>({version:1,video:{start:0,end:600},audio:{start:0,end:600,track:2,language:'ja'}});`);
	const fingerprint = fixture('fingerprint.js', `export function fingerprintAudio(file,track,windows,progress,signal) {window.referenceStarted=true; if(window.failReference) return Promise.reject(new Error('Unsupported codec'));
return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true}));}`);
	const mkv = fixture('mkv.js', `export const mkvSubtitleTracks=async()=>window.subtitleTracks??[];export const mkvSubtitles=async()=>new Map();`);
	const navigation = fixture('navigation.js', `export const goto=async url=>{window.destination=url;};`);
	fixture('mount.js', `import {mount,unmount} from 'svelte'; import Get from '/src/routes/get/+page.svelte'; import {picked} from '/src/lib/picked.svelte.ts';
window.calls=[];picked.file=new File(['fixture movie'],window.filename??'Film.2001.mp4',{type:'video/mp4'});const component=mount(Get,{target:document.querySelector('#app')});window.leave=()=>unmount(component);`);
	server = await createServer({ configFile: false, root: resolve('.'), tsconfig, cacheDir: join(directory, 'vite'),
		plugins: [svelte({ configFile: false })], resolve: { dedupe: ['svelte'], conditions: ['browser'], alias: {
			'convex-svelte': client, '$app/navigation': navigation, '#lib/extract/audio.ts': audio,
			'#lib/subs/mkv.ts': mkv, '#lib/media/probe.ts': probe, '#lib/media/fingerprint-audio.ts': fingerprint
		} }, server: { host: '127.0.0.1', port: 0, hmr: false, ws: false, fs: { allow: [resolve('..'), directory] } } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });
test.beforeEach(async ({ page }) => {
	await page.route('**/creation-test', route => route.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs/${directory}/mount.js"></script>` }));
	await page.route('**/fixture-upload', route => route.fulfill({ status: 200, body: '' }));
	await page.goto(`${base}creation-test`);
});

test('prefills editable anime hints with an unknown season and submits the confirmed identity', async ({ page }) => {
	await page.addInitScript(() => { (window as any).filename = '[SubsPlease] Tenmaku no Jaadugar - 02 (1080p) [3DA1FD4D].mkv'; });
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Series title', exact: true })).toHaveValue('Tenmaku no Jaadugar');
	await expect(page.getByRole('radio', { name: 'TV / anime episode' })).toBeChecked();
	await expect(page.getByText('[SubsPlease] Tenmaku no Jaadugar - 02 (1080p) [3DA1FD4D].mkv', { exact: false })).toBeVisible();
	await expect(page.getByLabel('Season', { exact: true })).toHaveValue('');
	await expect(page.getByLabel('Episode', { exact: true })).toHaveValue('2');
	await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeDisabled();
	await page.getByLabel('Season', { exact: true }).fill('3');
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeEnabled();
	await expect(page.getByText('Video runtime: 10.0 min')).toBeVisible();
	await page.getByLabel('Episode', { exact: true }).fill('0');
	await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeDisabled();
	await page.getByLabel('Episode', { exact: true }).fill('2');
	await page.getByRole('button', { name: 'Make the learnsub' }).click();
	await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args)).toMatchObject({ identity: { title: 'Tenmaku no Jaadugar', kind: 'series', seasonNumber: 3, episodeNumber: 2, unverified: true }, title: 'Tenmaku no Jaadugar · S03E02' });
	const calls = await page.evaluate(() => (window as any).calls);
	expect(calls.some((c: any) => c.name === 'identity:confirm')).toBe(false);
	expect(calls.find((c: any) => c.name === 'jobs:create').args).not.toHaveProperty('year');
	await page.evaluate(() => (window as any).leave());
});

test('requires an explicit manual fallback and cancels the private job when leaving reference extraction', async ({ page }) => {
 await expect(page.getByRole('radio', { name: 'TV / anime episode' })).toBeChecked();
 await page.getByRole('radio', { name: 'Film', exact: true }).check();
	const make = page.getByRole('button', { name: 'Make the learnsub' });
	await expect(make).toBeDisabled();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await expect(make).toBeEnabled();
	await make.click();
	await expect.poll(() => page.evaluate(() => (window as any).referenceStarted)).toBe(true);
	await page.evaluate(() => (window as any).leave());
	await expect.poll(() => page.evaluate(() => (window as any).calls.some((c: any) => c.name === 'jobs:cancelUpload'))).toBe(true);
	const calls = await page.evaluate(() => (window as any).calls);
	const created = calls.find((c: any) => c.name === 'jobs:create');
	expect(calls.find((c: any) => c.name === 'jobs:cancelUpload').args).toEqual({ jobId: 'fixture-job', key: created.args.key });
	expect(calls.some((c: any) => c.name === 'jobs:start' || c.name === 'jobs:uploadUrl')).toBe(false);
});

test('failed optional reference extraction still creates the exact-file learnsub', async ({ page }) => {
 await expect(page.getByRole('radio', { name: 'TV / anime episode' })).toBeChecked();
 await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.evaluate(() => { (window as any).failReference = true; });
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await page.getByRole('button', { name: 'Make the learnsub' }).click();
	await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
	await page.evaluate(() => (window as any).leave());
	const calls = await page.evaluate(() => (window as any).calls);
	expect(calls.find((c: any) => c.name === 'jobs:create').args).toMatchObject({ audioTrack: 2, lang: 'ja', minutes: 10 });
	expect(calls.some((c: any) => c.name === 'jobs:start')).toBe(true);
	expect(calls.some((c: any) => c.name === 'jobs:cancelUpload')).toBe(false);
});


test('additional gloss keeps supplied English and forwards the generation choice', async ({ page }) => {
 await expect(page.getByRole('radio', { name: 'TV / anime episode' })).toBeChecked();
 await page.getByRole('radio', { name: 'Film', exact: true }).check();
 await page.evaluate(()=>{(window as any).failReference=true;});
 const inputs=page.locator('input[type=file][accept=".srt,.ass,.ssa,.vtt"]');
 await inputs.nth(1).setInputFiles({name:'english.srt',mimeType:'text/plain',buffer:Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHello\n')});
 const gloss=page.getByRole('checkbox',{name:/Generate gloss subtitles/});
 await expect(gloss).not.toBeChecked(); await gloss.check();
 await expect(page.getByText(/alongside the English subtitles/)).toBeVisible();
 await page.getByRole('button',{name:'Continue without a match',exact:true}).click();
 await page.getByRole('button',{name:'Make the learnsub'}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).destination)).toBe('/job/fixture-job');
 const calls=await page.evaluate(()=>(window as any).calls);
 expect(calls.find((c:any)=>c.name==='jobs:create').args).toMatchObject({generateGloss:true,formatVersion:2});
 expect(calls.some((c:any)=>c.name==='jobs:uploadUrl' && c.args.role==='en_subs')).toBe(true);
});

test('web-only releases submit legacy jobs and hide unsupported additional gloss', async ({ page }) => {
	await page.addInitScript(() => { (window as any).pipelineVersion = 1; (window as any).failReference = true; });
	await page.reload();
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.locator('input[type=file][accept=".srt,.ass,.ssa,.vtt"]').nth(1).setInputFiles({
		name: 'english.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHello\n')
	});
	await expect(page.getByRole('checkbox', { name: /Generate gloss subtitles/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await page.getByRole('button', { name: 'Make the learnsub' }).click();
	await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
	const calls = await page.evaluate(() => (window as any).calls);
	expect(calls.find((c: any) => c.name === 'jobs:create').args).toMatchObject({ formatVersion: 1, generateGloss: false });
	expect(calls.some((c: any) => c.name === 'jobs:uploadUrl' && c.args.role === 'en_subs')).toBe(true);
});

test('creation prefers English dialogue over an earlier default signs-and-songs track', async ({ page }) => {
 await page.addInitScript(() => {
  (window as any).filename = 'S01E05-Covert Operations [DF40B67D].mkv';
  (window as any).subtitleTracks = [
   { number: 4, codec: 'S_TEXT/ASS', language: 'en', name: 'Signs & Songs', isDefault: true, isForced: false },
   { number: 5, codec: 'S_TEXT/ASS', language: 'en', name: 'Dialogue', isDefault: false, isForced: false }
  ];
 });
 await page.reload();
 await expect(page.getByRole('combobox', { name: 'English subtitles', exact: true })).toHaveValue('t5');
 await page.getByRole('combobox', { name: 'English subtitles', exact: true }).selectOption('t4');
 await page.getByRole('radio', { name: 'TV / anime episode' }).check();
 await page.getByLabel('Series title', { exact: true }).fill('apothecary');
 await expect(page.getByRole('combobox', { name: 'English subtitles', exact: true })).toHaveValue('t4');
});
