import { test, expect, type Page } from '@playwright/test';
import { englishUi } from './english-ui';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileKey, fingerprint } from '../src/lib/fingerprint';
import { wrapKey } from '../src/lib/media/key-envelope';
import { splitTimings } from '../src/lib/learnsub/layers';
import { levelGlyphs } from '../src/lib/learnsub/level';
import type { Timings } from '../src/lib/learnsub/versions';
import { seal } from '../src/lib/sealed';

const cues: Timings['source']['cues'] = [[2000, 5000, 'unused'], [7000, 10000, 'unused']];
const units: Timings['translations'][number]['units'] = [
	{ start: 2, end: 5, src: [[0, [0, 7], 3, 3.5]], tr: [[0, [0, 5]]], influence: [[1]] },
	{ start: 7, end: 10, src: [[1, [0, 5], 8, 8.5]], tr: [[1, [0, 6]]], influence: [[1]] }
];
const source: Timings['source'] = { cues, texts: ['Bonjour', 'Merci'] };
const subtitles: Timings['translations'][number] = { kind: 'subtitles', language: 'en', cues, texts: ['Hello', 'Thanks'], units };
const timings: Timings = { format: 'learnsub-timings', version: 3, lang: 'fr', audioTrack: 1, source, translations: [subtitles] };
/** The same in Japanese, with readings. */
const japanese: Timings = { ...timings, lang: 'ja', translations: [{ ...subtitles, units: units.map(u => ({ ...u, read: [['かな', 'kana']] })) }] };
let directory: string, base: string, videoPath: string, server: ViteDevServer;
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-offsets-'));
	const fixture = (name: string, source: string) => { const path = join(directory, name); writeFileSync(path, source); return path; };
	videoPath = join(directory, 'copy.mp4');
	execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=320x180:r=24:d=12',
		'-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=12',
		'-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-c:a', 'aac',
		'-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=fra', videoPath]);
	const config = fixture('tsconfig.json', '{}');
	// With window.followGoto, goto goes on to the page it names (mount.js's follow), as the site would: only /get so far.
	const router = fixture('router.js', `export const page={url:new URL(location.href),params:{id:'job-1'}};export const goto=async url=>{window.destination=url;if(window.followGoto)await window.follow(url);};
export const replaceState=url=>{history.replaceState(history.state,'',url);};`);
	const env = fixture('env.js', `export const PUBLIC_CONVEX_URL='https://fixture.convex.cloud';`);
	const client = fixture('client.js', `import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js';
export const useQuery=(ref,args)=>({get data(){const name=getFunctionName(ref),a=typeof args==='function'?args():args;if(a==='skip')return null;
if(name==='entries:byNo')return {_id:window.entryId??'entry-1',no:42,title:'Offset fixture',lang:'fr',...(window.entryNoTrack?{}:{audioTrack:1})};
if(name==='entries:byId')return {_id:'entry-1',no:42,title:'Download fixture',lang:'ja',audioTrack:1};
if(name==='jobs:get')return {_id:'job-1',status:'done',title:'episode',...window.jobFields,...(window.removedEntry?{}:{entryId:'entry-1'}),...(window.jobSource&&{sourceId:window.jobSource}),...(window.memberOffset!==undefined&&{memberOffsetSeconds:window.memberOffset}),stages:[],audioTrack:1};
if(name==='jobs:log')return [];
if(name==='entries:layers')return window.familySources?{sources:window.familySources}:null;
if(name==='entries:byFile')return window.fileRows??null;
if(name==='economy:offer'){window.offerAsked=a;(window.offersAsked??=[]).push(a);return window.glossOffer===undefined?{kind:'anon',left:3}:window.glossOffer;}
if(name==='compatibility:candidates')return window.matchCandidates??null;
if(name==='economy:me')return window.me??null;
if(name==='compatibility:status')return window.compatStatus??{retention:false,automaticReuse:false};return null;},isLoading:false});
export const useConvexClient=()=>({query:async(ref,args)=>{const name=getFunctionName(ref);
if(name==='compatibility:fileAccess')return window.fileAccess??{status:'compatible',audioTrack:2,subtitleOffsetSeconds:1};
if(name==='jobs:isFile'){await window.fileCheck;return true;}
if(name==='entries:layers')return (await fetch('/offset-layers')).json();
if(name==='entries:layerUrls'){window.layersOpened=true;return (await fetch('/offset-layer-urls?source='+args.sourceId)).json();}throw new Error('Unexpected query '+name);},
mutation:async(ref,args)=>{const name=getFunctionName(ref);(window.archiveCalls??=[]).push({name,args});if(name==='jobs:addTranslation'){if(window.addRefused)throw {data:{code:window.addRefused}};return 'job-9';}
if(name==='jobs:uploadUrl'){if(window.refuseUpload===args.role)throw new Error('refused');return {key:'k',url:location.origin+'/subs-upload'};}if(name==='jobs:start'){if(window.startRefused)throw {data:{code:window.startRefused}};return null;}if(name==='jobs:cancelUpload')return true;throw new Error('Unexpected mutation '+name);},
action:async(ref,args)=>{const name=getFunctionName(ref);(window.archiveCalls??=[]).push({name,args});
if(name==='compatibility:registerEntry'&&window.registerAnswers){if(window.registerRefused)throw {data:{code:window.registerRefused}};return null;}
if(name==='stripe:charge'){if(window.chargeRefused)throw {data:{code:'make.cardDeclined'}};return null;}
if(name==='compatibility:assess'&&window.verdict){if(window.accessAfterMatch)window.fileAccess=window.accessAfterMatch;return window.verdict;}
throw new Error('Unexpected action '+name);}});`);
	// The read through the file, counted and, with window.scanGate, held.
	const embedded = fixture('embedded.js', `import * as real from '/src/lib/subs/embedded.ts';export * from '/src/lib/subs/embedded.ts';
export const embeddedSubtitleFiles=async(file,progress)=>{window.subsScans=(window.subsScans??0)+1;await window.scanGate;return real.embeddedSubtitleFiles(file,progress);};`);
	fixture('mount.js', `import {mount,unmount} from 'svelte';import '/src/app.css';import Watch from '/src/routes/watch/+page.svelte';import Job from '/src/routes/job/[id]/+page.svelte';
import Get from '/src/routes/get/+page.svelte'; // imported here, not when followed: a dependency first seen later is optimized again, under a second copy of Svelte
import {rememberKey} from '/src/lib/saveas.ts';import {page as routed} from '$app/state';
import Player from '/src/lib/render/Player.svelte';import {picked} from '/src/lib/picked.svelte.ts';import {Session,identity} from '/src/lib/cowatch/session.svelte.ts';
identity.chosen=true;Session.start=async()=>({token:'test',url:'https://fixture.invalid',leave:async()=>{},putOn:async(file,fp,meta)=>{window.shared=JSON.parse(JSON.stringify(meta));}});
Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}});
if(window.jobKey)await rememberKey('job:job-1',window.jobKey);
let app=mount(location.pathname.includes('job-result')?Job:Watch,{target:document.querySelector('#app')});
window.follow=async(url)=>{history.pushState({},'',url);routed.url=new URL(location.href);await unmount(app);app=mount(Get,{target:document.querySelector('#app')});};
window.openGuest=async(key)=>{const file=picked.file;await unmount(app);app=mount(Player,{target:document.querySelector('#app'),props:{file,learnsub:window.shared.learnsub,lang:window.shared.lang,...(key&&{subtitleKey:key,sync:{bind:()=>()=>{},canControl:true}})}});};`);
	server = await createServer({ configFile: false, root: resolve('.'), tsconfig: config, cacheDir: join(directory, 'vite'),
		plugins: [svelte({ configFile: false })], resolve: { dedupe: ['svelte'], conditions: ['browser'], alias: {
			'#lib/subs/embedded.ts': embedded, 'convex-svelte': client, '$app/state': router, '$app/navigation': router, '$app/env/public': env,
			'#lib': resolve('src/lib')
		} }, server: { host: '127.0.0.1', port: 0, hmr: false, ws: false, fs: { allow: [resolve('..'), directory] } } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });

const keyOf = (video: string | { buffer: Buffer }) => fileKey(new Blob([typeof video === 'string' ? readFileSync(video) : video.buffer]));
type Served = { _id: string; kind: 'transcript' | 'subtitles'; createdAt: number; anchorOffsetSeconds?: number; mine?: boolean; timings: Timings };
/** Serves `sources` as a family's layers, sealed with `key`. */
async function serveFamily(page: Page, sources: Served[], key: string) {
	const split = sources.map((s) => splitTimings(s.timings));
	const bodies = await Promise.all(split.map(({ source: spoken, translations }) => Promise.all([spoken, ...translations].map(async (layer) => Buffer.from(await (await seal(layer, key)).arrayBuffer())))));
	await page.route('**/offset-layers', r => r.fulfill({ json: { sources: sources.map(({ _id, kind, createdAt, anchorOffsetSeconds = 0, mine = false }, i) => ({ _id, kind, level: kind === 'subtitles' ? 3 : 2, mine, createdAt, anchorOffsetSeconds, cues: split[i].source.cues.length, words: split[i].source.words.length,
		translations: split[i].translations.map((x, n) => ({ _id: `${_id}-${n}`, kind: x.kind, language: x.language, cues: 1, createdAt })) })) } }));
	await page.route('**/offset-layer-urls*', r => {
		const i = sources.findIndex((s) => s._id === new URL(r.request().url()).searchParams.get('source'));
		return r.fulfill({ json: i < 0 ? null : { source: `/offset-layer/${i}-0`, translations: split[i].translations.map((_, n) => `/offset-layer/${i}-${n + 1}`) } });
	});
	await page.route('**/offset-layer/*', r => { const [i, n] = r.request().url().split('/').at(-1)!.split('-').map(Number); return r.fulfill({ contentType: 'application/octet-stream', body: bodies[i][n] }); });
}
/** Serves `source` as an entry's layers, sealed with `key`. */
const serveLayers = (page: Page, source: Timings, key: string) => serveFamily(page, [{ _id: 'source-1', kind: 'transcript', createdAt: 1, timings: source }], key);
/** A key this browser kept when the job started. */
const JOB_KEY = 'ab'.repeat(32);
async function serveJob(page: Page, source: Timings = timings) {
	await page.addInitScript((key) => { (window as any).jobKey = key; }, JOB_KEY);
	await serveLayers(page, source, JOB_KEY);
}

async function open(page: Page, source: Timings = timings, video: string | { name: string; mimeType: string; buffer: Buffer } = videoPath, sealedWith?: string) {
	page.on('pageerror', error => { throw error; });
	await serveLayers(page, source, sealedWith ?? await keyOf(video));
	await visit(page, video);
}
/** Goes to the entry's player page and chooses `video`. */
async function pick(page: Page, video: string | { name: string; mimeType: string; buffer: Buffer } = videoPath) {
	await page.route('**/offset-test*', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await page.goto(`${base}offset-test?entry=42`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(video);
}
async function visit(page: Page, video: string | { name: string; mimeType: string; buffer: Buffer } = videoPath) {
	await pick(page, video);
	await played(page);
}
/** The player is up, with a picture to show. */
async function played(page: Page) {
	await expect(page.locator('.learn-player')).toBeVisible();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
}
/** Same picture and sound, another fingerprint. */
/** A film with one audio track, French, named if `title` is given. */
function oneTrack(name: string, title?: string) {
	const path = join(directory, name);
	execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', videoPath, '-map', '0:v', '-map', '0:a:1', '-c', 'copy', ...(title ? ['-metadata:s:a:0', `title=${title}`] : []), path]);
	return path;
}
const anotherFile = () => ({ name: 'another.mp4', mimeType: 'video/mp4', buffer: Buffer.concat([readFileSync(videoPath), Buffer.alloc(16)]) });
/** What this browser keeps for the film it has opened. */
const keptKey = (page: Page) => page.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('plain-subs:')) ?? '');
const kept = (page: Page) => page.evaluate(() => { const k = Object.keys(localStorage).find((k) => k.startsWith('plain-subs:')); return k ? JSON.parse(localStorage.getItem(k)!) : {}; });
async function seek(page: Page, time: number) {
	await page.locator('video').evaluate((v: HTMLVideoElement, t) => { v.currentTime = t; }, time);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false);
}

/** The subtitles run `offset` seconds ahead of their own times: the first cue, at 2 s, comes on at 2 - offset. */
async function expectOffset(page: Page, offset: number) {
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	const shown = page.locator('.subs-layer[data-position="bottom"] .blk');
	await seek(page, 2 - offset - 0.2);
	await expect(shown).toHaveCount(0);
	await seek(page, 2 - offset + 0.2);
	await expect(shown).toHaveCount(1);
}
/** The translation chip: what is under the spoken words, then what is, or could be, at the picture's top. */
const translationChip = (page: Page) => page.getByRole('group', { name: 'Translation', exact: true });
const lower = (page: Page) => translationChip(page).locator('> :first-child');
const upper = (page: Page) => translationChip(page).locator('button[aria-pressed]');
const putLower = (page: Page, name: string) => page.getByRole('button', { name: `Lower translation: ${name}`, exact: true }).click();

test('applies the stored correction to rendering, navigation and loops, and shares it', async ({ page }) => {
	await open(page);
	await expect(page.getByLabel('Audio track')).toHaveValue('2');
	await expectOffset(page, 1);
	// Paused, the line is drawn still (the study look), so a word's timing shows only while playing: played slowly enough
	// to stay about where it is sought.
	const video = page.locator('video');
	await video.evaluate((v: HTMLVideoElement) => { v.playbackRate = 0.0625; });
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
	await seek(page, 1.25);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	const idleWord = await page.locator('.subs-layer .fill span').first().getAttribute('style');
	await seek(page, 2.25);
	expect(await page.locator('.subs-layer .fill span').first().getAttribute('style')).not.toBe(idleWord);
	await video.evaluate((v: HTMLVideoElement) => { v.pause(); v.playbackRate = 1; });
	await page.locator('media-container').focus();
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(6, 1);
	await seek(page, 2);
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Repeating 1.00–4.00 s');
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await page.getByRole('button', { name: 'Watch together', exact: true }).click();
	await expect.poll(() => page.evaluate(() => (window as any).shared?.learnsub?.subtitleOffsetSeconds)).toBe(1);
	expect(await page.evaluate(() => (window as any).shared.learnsub.audioTrack)).toBe(2);
	expect(await page.evaluate(() => (window as any).shared.learnsub.units[0].start)).toBe(2);
	expect(await page.evaluate(() => (window as any).shared.learnsub.translations.map((t: any) => [t.kind, t.language]))).toEqual([['subtitles', 'en']]);
	await page.evaluate(() => (window as any).openGuest());
	await expectOffset(page, 1);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
});

test('applies a correction only on the audio track it was measured on', async ({ page }) => {
	await open(page);
	await expectOffset(page, 1);
	await page.getByLabel('Audio track').selectOption('1');
	await expectOffset(page, 0);
	await page.getByLabel('Audio track').selectOption('2');
	await expectOffset(page, 1);
});

test('exports ASS with the active file correction', async ({ page }) => {
	await open(page);
	await page.evaluate(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
	const pending = page.waitForEvent('download');
	await page.locator('.downloads > summary').click();
	await page.getByRole('button', { name: 'Subtitles for VLC/mpv (.ass)', exact: true }).click();
	const download = await pending;
	expect(download.suggestedFilename()).toBe('copy.learnsub.en.ass');
	const ass = readFileSync((await download.path())!, 'utf8');
	expect(ass).toContain('Dialogue: 0,0:00:01.00,0:00:04.00,');
	expect(ass).toContain('\\t(920,1000,');
});

test('a cowatch session\'s learnsub is timed by the offset it was passed, and nothing is kept for it', async ({ page }) => {
	await open(page);
	await page.getByRole('button', { name: 'Watch together', exact: true }).click();
	await expect.poll(() => page.evaluate(() => (window as any).shared?.learnsub?.subtitleOffsetSeconds)).toBe(1);
	await page.evaluate(() => { (window as any).shared.learnsub.subtitleOffsetSeconds = 0.25; return (window as any).openGuest('a-film'); });
	await expectOffset(page, 0.25);
	expect(await kept(page)).toEqual({});
});

test('completed jobs offer watch first and export readings only through the download menu', async ({ page }, testInfo) => {
	page.on('pageerror', error => { throw error; });
	await page.route('**/job-result', r => r.fulfill({ contentType: 'text/html', body: `<main><div id="app"></div></main><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await serveJob(page, japanese);
	await page.goto(`${base}job-result`);
	await expect(page.getByRole('link', { name: 'Watch it' })).toHaveAttribute('href', '/watch?entry=42');
	await expect(page.getByRole('checkbox', { name: 'Furigana' })).toBeHidden();
	await page.locator('.downloads > summary').click();
	await page.getByRole('checkbox', { name: 'Furigana' }).check();
	await page.getByRole('checkbox', { name: 'Romaji' }).check();
	await page.screenshot({ path: testInfo.outputPath('job-downloads-desktop.png'), fullPage: true });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.screenshot({ path: testInfo.outputPath('job-downloads-mobile.png'), fullPage: true });
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await page.evaluate(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
	const assPending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Subtitles for VLC/mpv (.ass)' }).click();
	const assDownload = await assPending;
	expect(assDownload.suggestedFilename()).toBe('episode.learnsub.en.ass');
	expect(readFileSync((await assDownload.path())!, 'utf8')).toContain('kana');
});


test('a job\'s downloads offer reading aids, off, to a viewer whose own language is the spoken one', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('native-language', 'ja'));
	await page.route('**/job-result', r => r.fulfill({ contentType: 'text/html', body: `<main><div id="app"></div></main><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await serveJob(page, japanese);
	await page.goto(`${base}job-result`);
	await expect(page.getByRole('link', { name: 'Watch it' })).toBeVisible();
	await page.locator('.downloads > summary').click();
	await expect(page.getByRole('button', { name: 'Subtitles for VLC/mpv (.ass)' })).toBeVisible();
	await expect(page.getByRole('checkbox', { name: 'Furigana' })).not.toBeChecked();
	await expect(page.getByRole('checkbox', { name: 'Romaji' })).not.toBeChecked();
});

const aids = (page: Page) => Promise.all([page.getByRole('checkbox', { name: 'Furigana' }).isChecked(), page.getByRole('checkbox', { name: 'Romaji' }).isChecked()]);
test('with nothing kept, the player\'s reading aids are on for a spoken language that isn\'t the viewer\'s own', async ({ page }) => {
	await open(page, japanese);
	expect(await aids(page)).toEqual([true, true]);
});

test('with nothing kept, the player\'s reading aids are shown but off when the spoken language is the viewer\'s own', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('native-language', 'ja'));
	await open(page, japanese);
	expect(await aids(page)).toEqual([false, false]);
});

test('learning the spoken language doesn\'t turn the reading aids on for the viewer\'s own', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'ja'); localStorage.setItem('learning-language', 'ja'); });
	await open(page, japanese);
	expect(await aids(page)).toEqual([false, false]);
});

test('learning another language doesn\'t turn the reading aids off', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('learning-language', 'fr'));
	await open(page, japanese);
	expect(await aids(page)).toEqual([true, true]);
});

test('a viewer\'s reading-aid choice survives a reload, and the untouched switch keeps its default', async ({ page }) => {
	await open(page, japanese);
	await page.getByRole('checkbox', { name: 'Furigana' }).uncheck();
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('readings')!))).toEqual({ above: false });
	await visit(page);
	expect(await aids(page)).toEqual([false, true]);
});

test('reading aids kept under their earlier names stay as they were kept', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('readings', JSON.stringify({ furigana: true, romaji: false })));
	await open(page, japanese);
	expect(await aids(page)).toEqual([true, false]);
});

test('the furigana have a size of their own, kept with the others', async ({ page }) => {
	await open(page, japanese);
	await seek(page, 3);
	const rt = page.locator('rt').first(), size = () => rt.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
	const before = await size();
	await page.getByRole('combobox', { name: 'Furigana' }).selectOption('150');
	await expect.poll(size).toBeCloseTo(before * 1.5, 1);
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('subtitle-sizes')!))).toMatchObject({ above: 150 });
	await visit(page);
	await expect(page.getByRole('combobox', { name: 'Furigana' })).toHaveValue('150');
});

test('dual translations switch without moving playback, export the selected track, and share both', async ({ page }) => {
 const dual:Timings={format:'learnsub-timings',version:3,lang:'fr',audioTrack:2,subtitleOffsetSeconds:1,source,translations:[
  {...subtitles},
  {...subtitles,kind:'gloss',texts:['Howdy','Thanks']}]};
 // One at a time: an English gloss and subtitles would otherwise open together.
 await page.addInitScript(()=>localStorage.setItem('translation-preference',JSON.stringify({both:false})));
 await open(page,dual);
 await expect(lower(page)).toHaveText('English');
 await expect(upper(page)).toHaveText('English gloss');
 await expect(upper(page)).toHaveAttribute('aria-pressed','false');
 await seek(page,2);
 await expect(page.locator('.subs-layer')).toContainText('Hello');
 await putLower(page,'English gloss');
 await expect(lower(page)).toHaveText('English gloss');
 await expect(page.locator('.subs-layer')).toContainText('Howdy');
 await expect(page.locator('.subs-layer')).not.toContainText('Hello');
 expect(await page.locator('video').evaluate((v:HTMLVideoElement)=>v.currentTime)).toBeCloseTo(2,1);
 await page.evaluate(()=>{Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true});});
 const download=page.waitForEvent('download');
 await page.locator('.downloads > summary').click();
 await page.getByRole('button',{name:'Subtitles for VLC/mpv (.ass)'}).click();
 const ass=readFileSync((await (await download).path())!,'utf8');
 expect(ass).toContain('Howdy'); expect(ass).not.toContain('Hello'); expect(ass).toContain('Dialogue: 0,0:00:01.00,0:00:04.00,');
 await page.getByRole('button',{name:'Watch together',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).shared?.learnsub?.translations?.map((t:any)=>`${t.kind}:${t.language}:${t.units.length}`))).toEqual(['subtitles:en:2','gloss:en:2']);
 await page.evaluate(()=>(window as any).openGuest());
 // This browser's Player, so it opens on the kind just chosen (translation-preference.ts).
 await expect(lower(page)).toHaveText('English gloss');
 await expectOffset(page,1);
});

test('a German-speaking viewer opens on the German gloss alone, with the supplied subtitles above it when showing both', async ({page})=>{
 await page.addInitScript(()=>localStorage.setItem('native-language','de'));
 const german:Timings={format:'learnsub-timings',version:3,lang:'fr',audioTrack:2,source,translations:[
  {...subtitles},
  {...subtitles,kind:'gloss',language:'de',texts:['Hallo','Danke!']}]};
 await open(page,german);
 await expect(lower(page)).toHaveText('German gloss');
 await expect(upper(page)).toHaveText('English');
 await expect(upper(page)).toHaveAttribute('aria-pressed','false');
 await seek(page,2.5);
 await expect(page.locator('.subs-layer')).toContainText('Hallo');
 await upper(page).click();
 await expect(upper(page)).toHaveAttribute('aria-pressed','true');
 await expect(lower(page)).toHaveText('German gloss');
 await expect(page.locator('.subs-layer[data-position="bottom"]')).toContainText('Hallo');
 await expect(page.locator('.subs-layer[data-position="top"]')).toContainText('Hello');
 await page.getByRole('button',{name:'Watch together',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).shared?.learnsub?.translations?.map((t:any)=>`${t.kind}:${t.language}`))).toEqual(['subtitles:en','gloss:de']);
 await page.evaluate(()=>(window as any).openGuest());
 // Without German subtitles too, showing both isn't kept: the guest's player opens on the gloss alone.
 await expect(lower(page)).toHaveText('German gloss');
 await expect(upper(page)).toHaveAttribute('aria-pressed','false');
});

test('gloss-only files open directly without an empty English option', async ({page})=>{
 const glossOnly:Timings={format:'learnsub-timings',version:3,lang:'fr',audioTrack:2,source,translations:[
  {...subtitles,kind:'gloss',texts:['Howdy','Thanks']}]};
 await open(page,glossOnly);
 await seek(page,2.5); await expect(page.locator('.subs-layer')).toContainText('Howdy');
 await expect(lower(page)).toHaveText('English gloss');
 await expect(upper(page)).toHaveCount(0);
});


test('a finished job whose entry was removed says it was taken out of the archive, and asks for nothing', async ({page})=>{
 page.on('pageerror', error=>{throw error;});
 await page.addInitScript(()=>{(window as any).removedEntry=true;});
 await page.route('**/job-result', r=>r.fulfill({contentType:'text/html',body:`<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>`}));
 await page.goto(`${base}job-result`);
 await expect(page.getByRole('heading',{name:'This learnsub has been taken out of the archive.'})).toBeVisible();
 await expect(page.getByText('Choose the video',{exact:true})).toHaveCount(0);
});


test('a finished job with no key here asks for the video, and takes the key from it', async ({page})=>{
 page.on('pageerror', error=>{throw error;});
 await page.addInitScript(()=>{const w=window as any;w.fileCheck=new Promise(resolve=>{w.passFileCheck=resolve;});});
 await page.route('**/job-result', r=>r.fulfill({contentType:'text/html',body:`<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>`}));
 await serveLayers(page,timings,await keyOf(videoPath));
 await page.goto(`${base}job-result`);
 await expect(page.getByText('Choose the video',{exact:true})).toBeVisible();
 await page.locator('input[type=file]').setInputFiles(videoPath);
 await expect(page.getByRole('status',{name:'Loading…'})).toBeVisible();
 await expect(page.getByText('Reading the subtitles in your video')).toHaveCount(0);
 await page.evaluate(()=>(window as any).passFileCheck());
 await expect(page.getByRole('status',{name:'Loading…'})).toHaveCount(0);
 await expect(page.getByText('Choose the video',{exact:true})).toHaveCount(0);
 await expect.poll(()=>page.evaluate(()=>(window as any).layersOpened)).toBe(true);
 await page.locator('.downloads > summary').click();
 await expect(page.getByRole('button',{name:'Subtitles for VLC/mpv (.ass)'})).toBeVisible();
 expect(await page.evaluate(async()=>(await import(/* @vite-ignore */ '/src/lib/saveas.ts')).recallKey('job:job-1'))).toMatch(/^[0-9a-f]{64}$/);
});


test('a file whose key opens no layer is told so, and can look for a match', async ({page})=>{
 page.on('pageerror', error=>{throw error;});
 await page.addInitScript(()=>{(window as any).matchCandidates=[{entryId:'entry-2',no:43,title:'Another copy',registered:true}];});
 await page.route('**/offset-test*', r=>r.fulfill({contentType:'text/html',body:`<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>`}));
 await serveLayers(page,timings,'cd'.repeat(32));
 await page.goto(`${base}offset-test?entry=42`);
 await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
 await expect(page.getByText(/this learnsub was made from another copy of this video/)).toBeVisible();
 await expect(page.locator('.learn-player')).toHaveCount(0);
 await expect(page.getByRole('link',{name:'Another copy · 0043'})).toBeVisible();
});

test('the Tight display button, on unless turned off, shows the film at its own height with no black bars; turning it off is remembered, and it isn\'t offered on a phone', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await open(page);
	const viewport = page.locator('.viewport'), tight = page.getByRole('button', { name: 'Tight display' });
	const ratio = async () => { const b = (await viewport.boundingBox())!; return b.width / b.height; };
	const film = await page.locator('video').evaluate((v: HTMLVideoElement) => v.videoWidth / v.videoHeight);
	await expect(tight).toHaveAttribute('aria-pressed', 'true');
	await expect.poll(async () => Math.abs(await ratio() - film)).toBeLessThan(0.02);
	if (process.env.SHOT_DIR) await page.locator('.learn-player').screenshot({ path: `${process.env.SHOT_DIR}/tight.png` });
	await tight.click();
	await expect(tight).toHaveAttribute('aria-pressed', 'false');
	await expect.poll(async () => Math.abs(await ratio() - film)).toBeGreaterThan(0.05); // the window's height: bars beside or under the picture
	await page.reload();
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await expect(page.getByRole('button', { name: 'Tight display' })).toHaveAttribute('aria-pressed', 'false');
	await page.getByRole('button', { name: 'Tight display' }).click();
	await expect.poll(async () => Math.abs(await ratio() - film)).toBeLessThan(0.02);
	await page.setViewportSize({ width: 600, height: 900 });
	await expect(page.getByRole('button', { name: 'Tight display' })).toBeHidden();
});

test('the playback speeds open upwards from the control, and inside the window with Tight display on', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await open(page);
	const speed = page.getByLabel('Playback speed');
	test.skip(!await speed.evaluate(() => CSS.supports('appearance', 'base-select')), 'this browser draws the menu itself');
	/** The list's top and bottom against the control's, once it is open. */
	const list = async () => {
		await speed.click();
		await expect(speed.locator('option').first()).toBeVisible();
		const boxes = await speed.locator('option').evaluateAll((all) => all.map((o) => o.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom })));
		return { top: Math.min(...boxes.map((b) => b.top)), bottom: Math.max(...boxes.map((b) => b.bottom)), control: (await speed.boundingBox())! };
	};
	const up = await list();
	expect(up.bottom).toBeLessThanOrEqual(up.control.y);
	expect(up.top).toBeGreaterThanOrEqual(0);
	if (process.env.SHOT_DIR) await page.locator('.learn-player').screenshot({ path: `${process.env.SHOT_DIR}/speeds.png` });
	await speed.locator('option', { hasText: '1.5×' }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.5);
	await page.getByRole('button', { name: 'Tight display' }).click();
	const tight = await list();
	expect(tight.bottom <= tight.control.y || tight.top >= tight.control.y + tight.control.height).toBe(true); // on the side with more room
	expect(tight.top).toBeGreaterThanOrEqual(0);
	expect(tight.bottom).toBeLessThanOrEqual(900);
	if (process.env.SHOT_DIR) await page.locator('.learn-player').screenshot({ path: `${process.env.SHOT_DIR}/speeds-tight.png` });
});

test('offers a viewer whose language the entry lacks a gloss in it, and starts the job with the video\'s key', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'de'); });
	await open(page);
	const add = page.getByRole('button', { name: 'Add a gloss in German' });
	await expect(add).toBeVisible();
	await add.click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBe('/job/job-9');
	const call = await page.evaluate(() => (window as unknown as { archiveCalls: { name: string; args: Record<string, unknown> }[] }).archiveCalls.find((c) => c.name === 'jobs:addTranslation'));
	expect(call?.args).toMatchObject({ sourceId: 'source-1', target: 'de', key: expect.stringMatching(/^[0-9a-f]{64}$/), fp: expect.any(String), size: expect.any(Number), upTo: 0 });
	// The job page opens the result without asking for the video again.
	expect(await page.evaluate(async () => (await import(/* @vite-ignore */ '/src/lib/saveas.ts')).recallKey('job:job-9'))).toBe(call?.args.key);
});

test('offers a gloss in another language, on request, when the entry has the viewer\'s', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'en'); });
	await open(page);
	await expect(page.getByRole('button', { name: /^Add a gloss in (?!another)/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'Add a gloss in another language' }).click();
	const language = page.getByRole('combobox', { name: 'Translated into' });
	await expect(language).toHaveValue('');
	// Its English is subtitles, not a gloss: an English gloss is in the list, to be had beside them (design part 4), but
	// isn't offered unasked.
	await expect(language.locator('option[value="en"]')).toHaveCount(1);
	await expect(page.getByRole('button', { name: /^Add a gloss in (?!another)/ })).toHaveCount(0);
	await language.selectOption('ko');
	await page.getByRole('button', { name: 'Add a gloss in Korean' }).click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBe('/job/job-9');
	expect((await addCalls(page))[0]?.args).toMatchObject({ sourceId: 'source-1', target: 'ko', upTo: 0 });
	if (process.env.SHOT_DIR) await page.locator('.add-gloss').screenshot({ path: `${process.env.SHOT_DIR}/other-gloss.png` });
});

test('leaves out of the list of glosses to add a language the entry has a gloss in', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'en'); });
	await open(page, { ...timings, translations: [subtitles, { ...subtitles, kind: 'gloss', texts: ['Howdy', 'Thanks'] }] });
	await page.getByRole('button', { name: 'Add a gloss in another language' }).click();
	const language = page.getByRole('combobox', { name: 'Translated into' });
	await expect(language.locator('option[value="ko"]')).toHaveCount(1);
	await expect(language.locator('option[value="en"]')).toHaveCount(0); // it has an English gloss already
});

test('a gloss language carried from the listing starts chosen', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'en'); });
	await serveLayers(page, timings, await keyOf(videoPath));
	await page.route('**/offset-test*', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await page.goto(`${base}offset-test?entry=42&gloss=ko`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await expect(page.locator('.learn-player')).toBeVisible();
	await expect(page.getByRole('combobox', { name: 'Translated into' })).toHaveValue('ko');
	await expect(page.getByRole('button', { name: 'Add a gloss in Korean' })).toBeVisible();
});

test('the viewer\'s own missing language starts chosen, and can be changed', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'de'); });
	await open(page);
	await expect(page.getByRole('combobox', { name: 'Translated into' })).toHaveValue('de');
	await expect(page.getByRole('button', { name: 'Add a gloss in another language' })).toHaveCount(0);
	if (process.env.SHOT_DIR) await page.locator('.add-gloss').screenshot({ path: `${process.env.SHOT_DIR}/own-gloss.png` });
	await page.getByRole('combobox', { name: 'Translated into' }).selectOption('it');
	await page.getByRole('button', { name: 'Add a gloss in Italian' }).click();
	await expect.poll(async () => (await addCalls(page))[0]?.args.target).toBe('it');
});

test('asks before adding a gloss in the film\'s own language', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'fr'); });
	await open(page);
	// Not offered unasked in the language the film is spoken in: only from the list.
	await expect(page.getByText('translation yet')).toHaveCount(0);
	await page.getByRole('button', { name: 'Add a gloss in another language' }).click();
	await page.getByRole('combobox', { name: 'Translated into' }).selectOption('fr');
	await page.getByRole('button', { name: 'Add a gloss in French' }).click();
	await expect(page.getByRole('heading', { name: 'Gloss French into French?' })).toBeVisible();
	expect(await page.evaluate(() => (window as unknown as { archiveCalls?: { name: string }[] }).archiveCalls?.some((c) => c.name === 'jobs:addTranslation') ?? false)).toBe(false);
	// No gloss: the question goes, and nothing is added.
	await page.getByRole('button', { name: 'No gloss' }).click();
	await expect(page.getByRole('heading', { name: 'Gloss French into French?' })).toHaveCount(0);
	expect(await page.evaluate(() => (window as unknown as { archiveCalls?: { name: string }[] }).archiveCalls?.some((c) => c.name === 'jobs:addTranslation') ?? false)).toBe(false);
	await page.getByRole('button', { name: 'Add a gloss in French' }).click();
	await page.getByRole('button', { name: 'Yes, gloss it anyway' }).click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBe('/job/job-9');
});

/** Opens the fixture for a German-speaking viewer, whom the entry lacks a gloss for, with this offer. */
async function openGloss(page: Page, offer: unknown, refused?: string) {
	await page.addInitScript(([o, r]) => { localStorage.setItem('native-language', 'de'); Object.assign(window, { glossOffer: o, addRefused: r }); }, [offer, refused] as const);
	await open(page);
	return page.getByRole('button', { name: 'Add a gloss in German' });
}
const addCalls = (page: Page) => page.evaluate(() => ((window as unknown as { archiveCalls?: { name: string; args: Record<string, unknown> }[] }).archiveCalls ?? []).filter((c) => c.name === 'jobs:addTranslation'));

test('a paid gloss shows its price beside the button, and accepts that high', async ({ page }) => {
	const add = await openGloss(page, { kind: 'paid', low: 10000, high: 20000, balance: 500000 });
	await expect(page.locator('.add-gloss')).toContainText('Estimated cost $0.01–$0.02. You have $0.50.');
	expect(await page.evaluate(() => (window as unknown as { offerAsked: unknown }).offerAsked)).toMatchObject({ lang: 'fr', addition: true });
	await add.click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBe('/job/job-9');
	expect((await addCalls(page))[0].args).toMatchObject({ target: 'de', upTo: 20000 });
});

test('a gloss is priced on the source\'s own dialogue, which the job is told', async ({ page }) => {
	const add = await openGloss(page, { kind: 'paid', low: 10000, high: 20000, balance: 500000 });
	// Bonjour, Merci: 12 characters, whatever the film's minutes.
	expect(await page.evaluate(() => (window as unknown as { offerAsked: unknown }).offerAsked)).toMatchObject({ srcChars: 12, addition: true });
	await add.click();
	await expect.poll(() => addCalls(page).then((c) => c.length)).toBe(1);
	expect((await addCalls(page))[0].args).toMatchObject({ srcChars: 12, upTo: 20000 });
});

test('a signed-out viewer who would have to pay for a gloss can sign in there, and can\'t add', async ({ page }) => {
	const add = await openGloss(page, { kind: 'signIn', account: 0 });
	const email = page.locator('.add-gloss').getByRole('textbox', { name: 'Email', exact: true });
	await expect(page.locator('.add-gloss p.needs')).toHaveText('Sign in to add this German gloss translation.');
	await expect(page.locator('.add-gloss').getByRole('link')).toHaveCount(0);
	await expect(page.locator('.add-gloss').getByRole('button', { name: 'Email me a sign-in link' })).toBeVisible();
	// The button isn't greyed out: pressing it points at signing in, and adds nothing.
	await add.click();
	await expect(email).toBeFocused();
	expect(await addCalls(page)).toEqual([]);
});

test('a viewer whose balance doesn\'t cover the gloss sees why, and can\'t add', async ({ page }) => {
	const add = await openGloss(page, { kind: 'credit', high: 20000, balance: 10000 });
	await expect(page.locator('.add-gloss p.needs.error')).toHaveText('This could cost up to $0.02, and you have $0.01.');
	await add.click();
	await expect(page.locator('.add-gloss p.needs')).toBeInViewport();
	expect(await addCalls(page)).toEqual([]);
});

test('short of credit with a saved card, the gloss tops up first, by the amount chosen beside its button', async ({ page }) => {
	await page.addInitScript(() => Object.assign(window, { me: { cards: true, card: '4242', available: 10000 } }));
	const add = await openGloss(page, { kind: 'credit', low: 10000, high: 4_500_000, balance: 10000, need: 4_490_000 });
	await expect(add).toContainText('$0.01–$4.50');
	const box = page.locator('.add-gloss [role=group]');
	await expect(box).toContainText('Credit is too low. Top up by');
	await expect(box).toContainText('$4.49 plus a $0.45 card fee');
	await box.getByRole('spinbutton').fill('12');
	await expect(box).toContainText('$12.00 plus a $0.86 card fee');
	await add.click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBe('/job/job-9');
	const calls = await page.evaluate(() => (window as unknown as { archiveCalls: { name: string; args: Record<string, unknown> }[] }).archiveCalls);
	expect(calls.map((c) => c.name).filter((n) => n === 'stripe:charge' || n === 'jobs:addTranslation')).toEqual(['stripe:charge', 'jobs:addTranslation']);
	expect(calls.find((c) => c.name === 'stripe:charge')!.args).toMatchObject({ amount: 12_000_000 });
	expect((await addCalls(page))[0].args).toMatchObject({ upTo: 4_500_000 });
});

test('a declined top-up adds no gloss', async ({ page }) => {
	await page.addInitScript(() => Object.assign(window, { me: { cards: true, card: '4242', available: 10000 }, chargeRefused: true }));
	const add = await openGloss(page, { kind: 'credit', low: 10000, high: 20000, balance: 10000, need: 4_000_000 });
	await add.click();
	await expect(page.locator('.add-gloss [role=alert]')).toContainText('couldn’t be charged');
	expect(await addCalls(page)).toEqual([]);
});

test('the gloss button waits for the offer', async ({ page }) => {
	const add = await openGloss(page, null);
	await add.click();
	await expect(add).toHaveAttribute('aria-busy', 'true');
	expect(await addCalls(page)).toEqual([]);
});

test('a gloss whose price changed before the click says so and stays on the page', async ({ page }) => {
	const add = await openGloss(page, { kind: 'paid', low: 10000, high: 20000, balance: 500000 }, 'make.costChanged');
	await add.click();
	await expect(page.locator('.add-gloss [role=alert]')).toContainText('This would now cost more than you were shown');
	await expect(add).toBeEnabled();
	expect(await page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBeUndefined();
});

/** The fixture with `tracks` of subtitles: [language, title, SRT or ASS of the copy's own times]. Its offset of 1 s puts the source's 2-5 s and 7-10 s at the copy's 1-4 s and 6-9 s. */
/** `from` (the two-track film unless given) with `tracks` added as text tracks, each [language, title, text]. */
function withSubtitles(name: string, tracks: [string, string, string][], from = videoPath) {
	const path = join(directory, name), format = (text: string) => (text.startsWith('[Script Info]') ? 'ass' : 'srt');
	const inputs = tracks.flatMap(([, , text], i) => { const file = join(directory, `${name}-${i}.${format(text)}`); writeFileSync(file, text); return ['-i', file]; });
	execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', from, ...inputs, '-map', '0', ...tracks.flatMap((_, i) => ['-map', `${i + 1}:s`]), '-c', 'copy', ...tracks.flatMap(([, , text], i) => [`-c:s:${i}`, format(text)]),
		...tracks.flatMap(([language, title], i) => [`-metadata:s:s:${i}`, `language=${language}`, `-metadata:s:s:${i}`, `title=${title}`]), path]);
	return path;
}
const FULL_TRACK = '1\n00:00:01,000 --> 00:00:04,000\nHallo\n\n2\n00:00:06,000 --> 00:00:09,000\nDanke\n';
const SIGNS_TRACK = '1\n00:00:01,000 --> 00:00:01,500\nEin Schild\n';
const openSubs = async (page: Page, video: string, o: Record<string, unknown> = {}) => {
	await page.addInitScript((o) => { localStorage.setItem('native-language', 'de'); Object.assign(window, o); }, o);
	await open(page, timings, video);
};
const calls = (page: Page, name: string) => page.evaluate((name) => ((window as unknown as { archiveCalls?: { name: string; args: Record<string, unknown> }[] }).archiveCalls ?? []).filter((c) => c.name === name).map((c) => c.args), name);
const addSubs = (page: Page) => page.getByRole('button', { name: 'Add translation subtitles from this video' });
const scans = (page: Page) => page.evaluate(() => (window as unknown as { subsScans?: number }).subsScans ?? 0);
/** The offer's first click, which reads the tracks. */
const readTracks = async (page: Page) => {
	await addSubs(page).click();
	await expect(page.locator('.add-subs select').first()).toBeVisible();
};

test('adds a track of the video: its text on the source\'s timeline, at the price shown, with the key that opened the entry', async ({ page }) => {
	const film = withSubtitles('subs.mkv', [['spa', 'Signs', SIGNS_TRACK], ['deu', 'Full', FULL_TRACK], ['fra', 'Film', FULL_TRACK], ['eng', 'Has', FULL_TRACK]]);
	let uploaded = '', type = '';
	await page.route('**/subs-upload', (r) => { uploaded = r.request().postData() ?? ''; type = r.request().headers()['content-type']; return r.fulfill({ status: 200 }); });
	await openSubs(page, film, { glossOffer: { kind: 'paid', low: 10000, high: 20000, balance: 500000 } });
	await expect(addSubs(page)).toBeVisible();
	await expect(page.locator('.add-subs select')).toHaveCount(0);
	expect(await scans(page)).toBe(0); // nothing is read through the file before the click
	await readTracks(page);
	expect(await scans(page)).toBe(1);
	const options = page.locator('.add-subs select').first().locator('option');
	// Not the film's language, nor one the source has subtitles in.
	await expect(options).toHaveText([/spa · Signs · 1 lines · not a full dialogue track$/, /deu · Full · 2 lines$/]);
	expect(await options.evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).disabled))).toEqual([true, false]);
	await expect(page.locator('.add-subs select').first()).toHaveValue(/\d+/);
	await expect(page.locator('.add-subs')).toContainText('Estimated cost $0.01–$0.02. You have $0.50.');
	await expect(page.locator('.add-subs').getByLabel('Translated into')).toHaveValue('de');
	expect(await page.evaluate(() => (window as unknown as { offersAsked: Record<string, unknown>[] }).offersAsked.at(-1)))
		.toMatchObject({ lang: 'fr', addition: true, hasTrSubs: true, hasSrcSubs: false, trChars: 'HalloDanke'.length });
	await addSubs(page).click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBe('/job/job-9');
	const [added] = await calls(page, 'jobs:addTranslation');
	expect(added).toMatchObject({ sourceId: 'source-1', target: 'de', kind: 'subtitles', trChars: 'HalloDanke'.length, key: expect.stringMatching(/^[0-9a-f]{64}$/), fp: expect.any(String), size: expect.any(Number) });
	expect(added).not.toHaveProperty('upTo');
	expect(await calls(page, 'jobs:uploadUrl')).toEqual([{ jobId: 'job-9', key: added.key, role: 'tr_subs', bytes: new TextEncoder().encode(uploaded).length }]);
	expect(uploaded).toContain('00:00:02,000 --> 00:00:05,000\nHallo');
	expect(uploaded).toContain('00:00:07,000 --> 00:00:10,000\nDanke');
	expect(type).toContain('text/plain');
	expect(await calls(page, 'jobs:start')).toEqual([{ jobId: 'job-9', key: added.key, upTo: 20000 }]);
	expect(await calls(page, 'jobs:cancelUpload')).toEqual([]);
	expect(await page.evaluate(async () => (await import(/* @vite-ignore */ '/src/lib/saveas.ts')).recallKey('job:job-9'))).toBe(added.key);
});

test('an added track\'s signs go with it, on the source\'s timeline, in the language it is added in', async ({ page }) => {
	const head = '[Script Info]\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n'
		+ 'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,0\n'
		+ 'Style: Sign,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,0\n\n'
		+ '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
	const typeset = head + 'Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,Hallo\nDialogue: 0,0:00:04.30,0:00:05.30,Sign,,0,0,0,,{\\pos(320,40)}Bäckerei\n'
		+ 'Dialogue: 0,0:00:06.00,0:00:09.00,Default,,0,0,0,,Danke\n';
	const uploads: { url: string; body: string; type: string }[] = [];
	await page.route('**/subs-upload', (r) => { uploads.push({ url: r.request().url(), body: r.request().postData() ?? '', type: r.request().headers()['content-type'] }); return r.fulfill({ status: 200 }); });
	await openSubs(page, withSubtitles('typeset.mkv', [['deu', 'Full', typeset]]));
	await readTracks(page);
	await expect(page.locator('.add-subs').getByLabel('Translated into')).toHaveValue('de');
	await addSubs(page).click();
	await expect.poll(async () => (await calls(page, 'jobs:start')).length).toBe(1);
	const asked = await calls(page, 'jobs:uploadUrl');
	expect(asked.map((a) => a.role)).toEqual(['tr_subs', 'signs']);
	expect(uploads).toHaveLength(2);
	expect(uploads[0].body).toContain('Bäckerei'); // the subtitles as they are, signs and all
	expect(asked[1].bytes).toBe(new TextEncoder().encode(uploads[1].body).length);
	expect(uploads[1].type).toContain('application/json');
	expect(JSON.parse(uploads[1].body)).toEqual({ de: { from: 'tr_subs', signs: [[5300, 6300, 'Bäckerei']] } });
});

for (const failing of ['the upload URL', 'the upload'] as const) test(`an added track's signs are left out when ${failing} fails, and the addition goes on`, async ({ page }) => {
	const head = '[Script Info]\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n'
		+ 'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,0\n'
		+ 'Style: Sign,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,0\n\n'
		+ '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
	const typeset = head + 'Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,Hallo\nDialogue: 0,0:00:04.30,0:00:05.30,Sign,,0,0,0,,{\\pos(320,40)}Bäckerei\n'
		+ 'Dialogue: 0,0:00:06.00,0:00:09.00,Default,,0,0,0,,Danke\n';
	const sent: string[] = [];
	await page.route('**/subs-upload', (r) => {
		const signs = (r.request().headers()['content-type'] ?? '').includes('json');
		sent.push(signs ? 'signs' : 'tr_subs');
		return r.fulfill({ status: signs ? 500 : 200 });
	});
	await openSubs(page, withSubtitles('typeset-failing.mkv', [['deu', 'Full', typeset]]), failing === 'the upload URL' ? { refuseUpload: 'signs' } : {});
	await readTracks(page);
	await addSubs(page).click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBe('/job/job-9');
	expect((await calls(page, 'jobs:uploadUrl')).map((a) => a.role)).toEqual(['tr_subs', 'signs']);
	expect(sent).toEqual(failing === 'the upload URL' ? ['tr_subs'] : ['tr_subs', 'signs']);
	expect(await calls(page, 'jobs:start')).toHaveLength(1);
	expect(await calls(page, 'jobs:cancelUpload')).toEqual([]);
});

test('a plain track uploads no signs', async ({ page }) => {
	await page.route('**/subs-upload', (r) => r.fulfill({ status: 200 }));
	await openSubs(page, withSubtitles('plain.mkv', [['deu', 'Full', FULL_TRACK]]));
	await readTracks(page);
	await addSubs(page).click();
	await expect.poll(async () => (await calls(page, 'jobs:start')).length).toBe(1);
	expect((await calls(page, 'jobs:uploadUrl')).map((a) => a.role)).toEqual(['tr_subs']);
});

test('an untagged track with nothing to tell its language by is read as the viewer\'s, and can be changed', async ({ page }) => {
	await openSubs(page, withSubtitles('untagged.mkv', [['und', '', FULL_TRACK]]));
	await readTracks(page);
	await expect(addSubs(page)).toBeEnabled();
	await expect(page.locator('.add-subs').getByLabel('Translated into')).toHaveValue('de');
	await page.route('**/subs-upload', (r) => r.fulfill({ status: 200 }));
	await addSubs(page).click();
	await expect.poll(async () => (await calls(page, 'jobs:start')).length).toBe(1);
	expect((await calls(page, 'jobs:addTranslation'))[0]).toMatchObject({ target: 'de', kind: 'subtitles' });
});

test('an untagged track\'s text says its language, and the viewer\'s choice is what is added', async ({ page }) => {
	const italian = '1\n00:00:01,000 --> 00:00:04,000\nNon so cosa vuoi da me, ma questo non è il momento per parlarne.\n\n2\n00:00:06,000 --> 00:00:09,000\nNon è il momento, ti dico che non lo so.\n';
	await openSubs(page, withSubtitles('untagged.mkv', [['und', '', italian]]));
	await readTracks(page);
	const language = page.locator('.add-subs').getByLabel('Translated into');
	await expect(language).toHaveValue('it');
	await language.selectOption('es');
	await page.route('**/subs-upload', (r) => r.fulfill({ status: 200 }));
	await addSubs(page).click();
	await expect.poll(async () => (await calls(page, 'jobs:start')).length).toBe(1);
	expect((await calls(page, 'jobs:addTranslation'))[0]).toMatchObject({ target: 'es', kind: 'subtitles' });
});

test('a track that could be offered but turns out unusable shows why, and can\'t start', async ({ page }) => {
	// Another cut's track and one only a sign's length: their tags can't tell, their text does.
	await openSubs(page, withSubtitles('unusable.mkv', [['spa', 'Signs', SIGNS_TRACK], ['ita', 'Another cut', '1\n00:01:00,000 --> 00:02:00,000\nAltro\n']]));
	await readTracks(page);
	await expect(page.locator('.add-subs select').first().locator('option')).toHaveText([/not a full dialogue track$/, /not a full dialogue track$/]);
	await expect(addSubs(page)).toBeDisabled();
});

test('no button when no track could be offered, and nothing is read', async ({ page }) => {
	// The commonest case: the file that made the entry, its track already on the source.
	await openSubs(page, withSubtitles('made.mkv', [['fra', 'Film', FULL_TRACK], ['eng', 'Has', FULL_TRACK], ['spa', 'Commentary', FULL_TRACK]]));
	await page.waitForTimeout(500);
	await expect(addSubs(page)).toHaveCount(0);
	expect(await scans(page)).toBe(0);
});

test('shows the read\'s progress, and leaving for another source stops it; what was read isn\'t read again', async ({ page }) => {
	const film = withSubtitles('family.mkv', [['deu', 'Full', FULL_TRACK]]), es = { ...subtitles, language: 'es' }, de = { ...subtitles, language: 'de' };
	await page.addInitScript(() => { localStorage.setItem('native-language', 'pt'); const w = window as any; w.scanGate = new Promise((go) => { w.openGate = go; }); });
	page.on('pageerror', error => { throw error; });
	await serveFamily(page, [{ _id: 'a', kind: 'subtitles', createdAt: 2, timings: { ...timings, translations: [es] } }, { _id: 'b', kind: 'transcript', createdAt: 1, timings: { ...timings, translations: [de] } }], await keyOf(film));
	await keepChoice(page, 'a', 3);
	await visit(page, film);
	const choose = chooser(page);
	await expect(addSubs(page)).toBeVisible(); // a has no German subtitles
	await addSubs(page).click();
	await expect(page.locator('.add-subs [role=status]')).toContainText('Reading the subtitles in your video…');
	await choose.selectOption('b');
	await expect(choose).toHaveValue('b');
	await expect(addSubs(page)).toHaveCount(0); // b has German subtitles: the header check, again
	await page.evaluate(() => (window as any).openGate());
	await choose.selectOption('a');
	await expect(addSubs(page)).toBeVisible();
	await expect(page.locator('.add-subs select')).toHaveCount(0); // that read stopped
	await readTracks(page);
	expect(await scans(page)).toBe(2);
	await choose.selectOption('b');
	await expect(choose).toHaveValue('b');
	await expect(page.locator('.add-subs')).toHaveCount(0);
	await choose.selectOption('a');
	await expect(page.locator('.add-subs select').first()).toBeVisible();
	expect(await scans(page)).toBe(2);
});

test('choosing another source clears a refusal', async ({ page }) => {
	await page.route('**/subs-upload', (r) => r.fulfill({ status: 200 }));
	const film = withSubtitles('cleared.mkv', [['deu', 'Full', FULL_TRACK]]);
	await page.addInitScript(() => { localStorage.setItem('native-language', 'pt'); (window as any).startRefused = 'make.costChanged'; });
	await serveFamily(page, [{ _id: 'a', kind: 'subtitles', createdAt: 2, timings }, { _id: 'b', kind: 'transcript', createdAt: 1, timings }], await keyOf(film));
	await keepChoice(page, 'a', 3);
	await visit(page, film);
	await readTracks(page);
	await addSubs(page).click();
	await expect(page.locator('.add-subs [role=alert]')).toBeVisible();
	await chooser(page).selectOption('b');
	await expect(page.locator('.add-subs select').first()).toBeVisible();
	await expect(page.locator('.add-subs [role=alert]')).toHaveCount(0);
});

test('no button without embedded tracks', async ({ page }) => {
	await openSubs(page, videoPath);
	await expect(page.getByRole('button', { name: 'Add a gloss in German' })).toBeVisible();
	await page.waitForTimeout(500);
	await expect(addSubs(page)).toHaveCount(0);
});

test('a refused start says why and cancels the upload', async ({ page }) => {
	await page.route('**/subs-upload', (r) => r.fulfill({ status: 200 }));
	await openSubs(page, withSubtitles('refused.mkv', [['deu', 'Full', FULL_TRACK]]), { startRefused: 'make.costChanged' });
	await readTracks(page);
	await addSubs(page).click();
	await expect(page.locator('.add-subs [role=alert]')).toContainText('This would now cost more than you were shown');
	await expect.poll(async () => (await calls(page, 'jobs:cancelUpload')).length).toBe(1);
	expect(await page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBeUndefined();
	await expect(addSubs(page)).toBeEnabled();
});

test('a viewer who must pay and hasn\'t signed in can\'t add', async ({ page }) => {
	await openSubs(page, withSubtitles('signin.mkv', [['deu', 'Full', FULL_TRACK]]), { glossOffer: { kind: 'signIn', account: 0 } });
	await readTracks(page);
	await expect(addSubs(page)).toBeDisabled();
	await expect(page.locator('.add-subs').getByText('Sign in to add these subtitles.')).toBeVisible();
	await expect(page.locator('.add-subs').getByRole('textbox', { name: 'Email', exact: true })).toBeVisible();
	await expect(page.locator('.add-subs').getByRole('button', { name: 'Email me a sign-in link' })).toBeVisible();
});

test('a job adding subtitles doesn\'t call itself a gloss', async ({ page }) => {
	page.on('pageerror', error => { throw error; });
	const fields = { kind: 'subtitles', target: 'de', entryId: 'entry-1', sourceId: 'source-1' };
	await serveJob(page);
	await page.addInitScript((f) => { Object.assign(window, { jobFields: f }); }, { ...fields, status: 'running' });
	await page.route('**/job-result*', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await page.goto(`${base}job-result`);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Adding subtitles in German');
	await expect(page.locator('.mast')).not.toContainText(/gloss/i);
});

const registrations = (page: Page) => page.evaluate(() => ((window as any).archiveCalls ?? []).filter((c: any) => c.name === 'compatibility:registerEntry').map((c: any) => c.args));
async function withRegistration(page: Page, o: Record<string, unknown> = {}) {
	await page.addInitScript((o) => { Object.assign(window, { fileAccess: { status: 'exact', audioTrack: 1, subtitleOffsetSeconds: 0 }, matchCandidates: [{ entryId: 'entry-1', no: 42, title: 'Offset fixture', registered: false }],
		compatStatus: { retention: true, automaticReuse: true }, registerAnswers: true }, o); }, o);
}
/** Holds reference reading at the worker, to see when it starts and that it's stopped. */
const holdReading = (page: Page) => page.addInitScript(() => {
	const w = window as any, Real = Worker;
	w.Worker = class extends Real {
		postMessage(message: any) { if (message?.windows !== undefined || message?.profile) { w.readingAt = document.querySelector('video')?.readyState; w.readReference = () => super.postMessage(message); } else super.postMessage(message); }
		terminate() { w.readingStopped = true; super.terminate(); }
	};
});
const leavePlaying = async (page: Page) => {
	await page.locator('video').evaluate((v: HTMLVideoElement) => v.play());
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.2);
};

test('opening the exact file of an entry with no reference registers it once, with no button', async ({ page }) => {
	await withRegistration(page);
	await open(page);
	await expect.poll(() => registrations(page).then((r) => r.length)).toBe(1);
	const [call] = await registrations(page);
	expect(call).toMatchObject({ entryId: 'entry-1', fp: expect.any(String), key: await keyOf(videoPath), profile: { audio: { track: 1 } }, reference: { version: 1, windows: [expect.objectContaining({ start: expect.any(Number) })] } });
	await expect(page.getByRole('button', { name: /reference/i })).toHaveCount(0);
	await expect(page.locator('details', { hasText: 'future reuse' })).toHaveCount(0);
	// Another track for listening reads nothing more, and the same file opened again in this visit isn't read again.
	await page.getByLabel('Audio track').selectOption('2');
	await page.getByRole('button', { name: 'Change video', exact: true }).click();
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await expect(page.locator('.learn-player')).toBeVisible();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await page.waitForTimeout(500);
	expect(await registrations(page)).toHaveLength(1);
});

test('the reference is the entry\'s own track, not one the viewer is listening to', async ({ page }) => {
	await holdReading(page);
	await withRegistration(page);
	await open(page);
	await expect.poll(() => page.evaluate(() => typeof (window as any).readReference)).toBe('function');
	await page.getByLabel('Audio track').selectOption('2');
	await page.evaluate(() => (window as any).readReference());
	await expect.poll(() => registrations(page).then((r) => r.map((c: any) => c.profile.audio.track))).toEqual([1]);
});

test('a registration that fails is noted for reports, and playback carries on', async ({ page }) => {
	await withRegistration(page, { registerRefused: 'cowatch.compatBadAudio' });
	await open(page);
	await leavePlaying(page);
	await expect.poll(() => registrations(page).then((r) => r.length)).toBe(1);
	await expect(page.locator('video')).toBeVisible();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(page.locator('.error')).toHaveCount(0);
	await expect.poll(() => page.evaluate(async () => (await import(/* @vite-ignore */ '/src/lib/report/log.ts')).entries().map((e: { kind: string; text: string }) => e.text).join())).toContain('cowatch.compatBadAudio');
	await page.waitForTimeout(300);
	expect(await registrations(page)).toHaveLength(1);
});

const countReadings = (page: Page) => page.addInitScript(() => {
	const w = window as any, Real = Worker;
	w.readings = 0;
	w.Worker = class extends Real { postMessage(message: any) { if (message?.profile) w.readings++; super.postMessage(message); } };
});

test('a reference the server refuses as unusable isn\'t read again for this file in this browser', async ({ page }) => {
	await countReadings(page);
	await withRegistration(page, { registerRefused: 'cowatch.compatBadAudio' });
	await open(page);
	await expect.poll(() => registrations(page).then((r) => r.length)).toBe(1);
	await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('no-reference:')).length)).toBe(1);
	expect(await page.evaluate(() => (window as any).readings)).toBe(1);
	await visit(page);
	await page.waitForTimeout(500);
	expect(await registrations(page)).toEqual([]);
	expect(await page.evaluate(() => (window as any).readings)).toBe(0);
	// The file's own record goes with what this browser forgets; then it's asked again.
	await page.evaluate(async () => (await import(/* @vite-ignore */ '/src/lib/saveas.ts')).forgetData());
	expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('no-reference:')))).toEqual([]);
	await visit(page);
	await expect.poll(() => registrations(page).then((r) => r.length)).toBe(1);
});

test('a registration that failed for a passing reason is tried again on the next visit', async ({ page }) => {
	await countReadings(page);
	await withRegistration(page, { registerRefused: 'cowatch.compatUnreadable' });
	await open(page);
	await expect.poll(() => registrations(page).then((r) => r.length)).toBe(1);
	await page.waitForTimeout(200);
	expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('no-reference:')))).toEqual([]);
	await visit(page);
	await expect.poll(() => registrations(page).then((r) => r.length)).toBe(1);
});

test('reading the reference starts once the video is ready, and stops on another file', async ({ page }) => {
	await holdReading(page);
	await withRegistration(page);
	await open(page);
	await expect.poll(() => page.evaluate(() => typeof (window as any).readReference)).toBe('function');
	expect(await page.evaluate(() => (window as any).readingAt)).toBeGreaterThanOrEqual(2);
	await page.getByRole('button', { name: 'Change video', exact: true }).click();
	await expect.poll(() => page.evaluate(() => (window as any).readingStopped)).toBe(true);
	await page.evaluate(() => (window as any).readReference());
	await page.waitForTimeout(300);
	expect(await registrations(page)).toEqual([]);
});

test('an entry with no track of its own and a file with several isn\'t read for a reference; a file with one is', async ({ page }) => {
	await withRegistration(page, { entryNoTrack: true, fileAccess: { status: 'exact', subtitleOffsetSeconds: 0 } });
	await open(page);
	await page.waitForTimeout(500);
	expect(await registrations(page)).toEqual([]);
	await page.getByRole('button', { name: 'Change video', exact: true }).click();
	const one = oneTrack('single.mp4');
	await serveLayers(page, timings, await keyOf(one));
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(one);
	await expect.poll(() => registrations(page).then((r) => r.map((c: any) => c.profile.audio.track))).toEqual([1]);
});

test('a file opened as a compatible copy can say it\'s the wrong match; an exact one has nothing to say', async ({ page }) => {
	await open(page);
	await expect(page.getByRole('button', { name: 'Wrong match?' })).toBeVisible();
	await page.addInitScript(() => { (window as any).fileAccess = { status: 'exact', audioTrack: 1, subtitleOffsetSeconds: 0 }; });
	await visit(page);
	await expect(page.locator('.learn-player')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Wrong match?' })).toHaveCount(0);
});

for (const [why, o] of [
	['the file is a compatible copy', { fileAccess: { status: 'compatible', audioTrack: 1, subtitleOffsetSeconds: 0 } }],
	['the entry has a reference', { matchCandidates: [{ entryId: 'entry-1', no: 42, title: 'Offset fixture', registered: true, windows: [] }] }],
	['retention is off', { compatStatus: { retention: false, automaticReuse: false } }]
] as const) test(`nothing is registered when ${why}`, async ({ page }) => {
	await withRegistration(page, o);
	await open(page);
	await page.waitForTimeout(500);
	expect(await registrations(page)).toEqual([]);
});

/** A copy whose own key opens nothing, with the family's reference to compare it with. */
async function anotherCopy(page: Page, o: Record<string, unknown>, video = videoPath) {
	page.on('pageerror', error => { throw error; });
	await page.addInitScript((o) => { Object.assign(window, { fileAccess: { status: 'exact', audioTrack: 1, subtitleOffsetSeconds: 0 }, compatStatus: { retention: true, automaticReuse: true },
		matchCandidates: [{ entryId: 'entry-1', no: 42, title: 'Offset fixture', lang: 'fr', registered: true, windows: [{ start: 0, duration: 12 }] }] }, o); }, o);
	await page.route('**/offset-test*', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await serveLayers(page, timings, JOB_KEY);
	await page.goto(`${base}offset-test?entry=42`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(video);
}
const assessments = (page: Page) => page.evaluate(() => ((window as any).archiveCalls ?? []).filter((c: any) => c.name === 'compatibility:assess').map((c: any) => c.args));
const MATCHED = { status: 'compatible', reason: 'matches', subtitleOffsetSeconds: 0, entryNo: 42 };

test('a copy that opens nothing is checked with no click, and opens once it matches', async ({ page }) => {
	const fp = await fingerprint(new File([readFileSync(videoPath)], 'video.mp4'));
	const wrappedKey = await wrapKey(JOB_KEY, await keyOf(videoPath), `file:entry-1:${fp}`);
	await anotherCopy(page, { verdict: MATCHED, accessAfterMatch: { status: 'compatible', wrappedKey, audioTrack: 1, subtitleOffsetSeconds: 0 } });
	await expect(page.locator('.learn-player')).toBeVisible();
	// The track in the entry's language (French, the second), not the number the entry's file had it under.
	const [call] = await assessments(page);
	expect(call).toMatchObject({ entryId: 'entry-1', profile: { audio: { track: 2 } } });
	await expect(page.getByText(/this learnsub was made from another copy of this video/)).toHaveCount(0);
});

test('a match that still won\'t open isn\'t checked again', async ({ page }) => {
	await anotherCopy(page, { verdict: MATCHED });
	await expect.poll(() => assessments(page).then((a) => a.length)).toBe(1);
	await expect(page.getByText(/this learnsub was made from another copy of this video/)).toBeVisible();
	await expect(page.getByRole('link', { name: 'Offset fixture · 0042' })).toBeVisible(); // by its entry's number: no file name is shown
	await page.waitForTimeout(1000);
	expect(await assessments(page)).toHaveLength(1);
});

test('a copy whose only track is a commentary isn\'t checked', async ({ page }) => {
	await anotherCopy(page, { verdict: MATCHED }, oneTrack('commentary.mkv', 'Commentary'));
	await expect(page.getByText(/this learnsub was made from another copy of this video/)).toBeVisible();
	await expect(page.getByRole('link', { name: 'Offset fixture · 0042' })).toBeVisible(); // by its entry's number: no file name is shown
	await page.waitForTimeout(500);
	expect(await assessments(page)).toEqual([]);
});

test('where copies can\'t be checked, the line that says so links to Get a learnsub', async ({ page }) => {
	await anotherCopy(page, { compatStatus: { retention: true, automaticReuse: false } });
	const line = page.getByText('These versions need their original files', { exact: false });
	await expect(line.getByRole('link', { name: 'Get a learnsub' })).toHaveAttribute('href', '/get');
	expect(await assessments(page)).toEqual([]);
});

test('a learnsub that fails to open for a passing reason offers no other copies', async ({ page }) => {
	page.on('pageerror', error => { throw error; });
	await page.addInitScript(() => { Object.assign(window, { fileAccess: { status: 'exact', audioTrack: 1, subtitleOffsetSeconds: 0 }, compatStatus: { retention: true, automaticReuse: true },
		matchCandidates: [{ entryId: 'entry-1', no: 42, title: 'Offset fixture', lang: 'fr', registered: true, windows: [{ start: 0, duration: 12 }] }] }); });
	await page.route('**/offset-test*', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await serveLayers(page, timings, await keyOf(videoPath));
	await page.route('**/offset-layer/*', r => r.fulfill({ status: 503 }));
	await page.goto(`${base}offset-test?entry=42`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await expect(page.getByText('Something went wrong. Please try again.', { exact: false })).toBeVisible();
	await expect(page.getByText('Existing learnsubs for this title')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Wrong match?' })).toHaveCount(0);
	expect(await assessments(page)).toEqual([]);
});

test('a copy that doesn\'t match stays told so, with the report at hand', async ({ page }) => {
	await anotherCopy(page, { verdict: { status: 'incompatible', reason: 'audio' } });
	await expect(page.getByRole('status').filter({ hasText: 'This copy’s audio doesn’t match this learnsub.' })).toBeVisible();
	await expect(page.getByText(/this learnsub was made from another copy of this video/)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Wrong match?' })).toBeVisible();
	expect(await assessments(page)).toHaveLength(1);
});

test.beforeEach(({ page }) => englishUi(page));

/** A family of a transcript and newer supplied subtitles made from a member 0.5s from the anchor; each has its own translations. */
const worded = (...tracks: [Timings['translations'][number]['kind'], string, string][]): Timings =>
	({ ...timings, translations: tracks.map(([kind, language, text]) => ({ ...subtitles, kind, language, texts: [text, 'Thanks'] })) });
const family = (a: Timings = worded(['subtitles', 'en', 'Hello']), b: Timings = worded(['subtitles', 'en', 'Howdy'])): Served[] => [
	{ _id: 'source-a', kind: 'transcript', createdAt: new Date(2026, 2, 15, 12).getTime(), timings: a },
	{ _id: 'source-b', kind: 'subtitles', createdAt: new Date(2026, 3, 20, 12).getTime(), anchorOffsetSeconds: 0.5, timings: b }
];
const TRANSCRIBED = `${levelGlyphs(2)} Transcribed Mar 15, 2026`, SUPPLIED = `${levelGlyphs(3)} Supplied subtitles Apr 20, 2026`; // serveFamily's levels
const chooser = (page: Page) => page.getByRole('combobox', { name: 'Spoken subtitle source', exact: true });
/** The panel that offers a family's versions, named by the entry's title. */
const panel = (page: Page) => page.getByRole('region', { name: 'Offset fixture' });
/** Opens the family's film with no version picked yet: the panel shows where the player would. */
async function meetPanel(page: Page, sources: Served[] = family()) {
	page.on('pageerror', error => { throw error; });
	await serveFamily(page, sources, await keyOf(videoPath));
	await pick(page);
	await expect(panel(page)).toBeVisible();
}
/** Picks the panel's first version, the best, and waits for the player. */
async function openBest(page: Page) {
	await panel(page).getByRole('button').first().click();
	await played(page);
}
/** Opens the family's film on its best version, picked on the panel. */
async function openFamily(page: Page, sources: Served[] = family()) {
	await meetPanel(page, sources);
	await openBest(page);
}
/** The kept choice's source, or null. */
const remembered = (page: Page) => page.evaluate(() => { const kept = localStorage.getItem('learnsub-source:entry-1'); return kept && JSON.parse(kept).id; });
const playback = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement & { marked?: boolean }) => ({ time: v.currentTime, paused: v.paused, same: !!v.marked }));

const keepChoice = (page: Page, id: string, at: number) =>
	page.addInitScript(([id, at]) => localStorage.setItem('learnsub-source:entry-1', JSON.stringify({ id, at })), [id, at] as const);

test('a family with no choice kept offers its versions, best first, each with its mark, and opens nothing', async ({ page }) => {
	const [transcript, supplied] = family();
	await meetPanel(page, [transcript, { ...supplied, mine: true }]);
	const rows = panel(page).getByRole('button');
	await expect(rows).toHaveText([/Supplied subtitles Apr 20, 2026 · Made by you\s*English/, /Transcribed Mar 15, 2026\s*English/]);
	await expect(rows.nth(0).locator('[data-level]')).toHaveAttribute('data-level', '3');
	await expect(rows.nth(1).locator('[data-level]')).toHaveAttribute('data-level', '2');
	await expect(page.locator('.learn-player')).toHaveCount(0);
	await expect(page.getByText('Loading the timings…')).toHaveCount(0);
	if (process.env.SHOT_DIR) for (const width of [1280, 375]) for (const colorScheme of ['light', 'dark'] as const) {
		await page.setViewportSize({ width, height: 800 });
		await page.emulateMedia({ colorScheme });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		await page.screenshot({ path: `${process.env.SHOT_DIR}/panel-${width}-${colorScheme}.png`, fullPage: true });
	}
});

test('a family with no versions says its learnsub isn\'t available, with no panel and nothing left loading', async ({ page }) => {
	page.on('pageerror', error => { throw error; });
	await serveFamily(page, [], await keyOf(videoPath));
	await pick(page);
	await expect(page.locator('p.error')).toContainText('this entry has no timings');
	await expect(panel(page)).toHaveCount(0);
	await expect(page.getByText('Loading the timings…')).toHaveCount(0);
});

test('a version chosen on the panel opens, and is opened again with no panel', async ({ page }) => {
	await meetPanel(page);
	await panel(page).getByRole('button', { name: /^Transcribed/ }).click();
	await expect(page.locator('.learn-player')).toBeVisible();
	await expect(panel(page)).toHaveCount(0);
	await expect(chooser(page)).toHaveValue('source-a');
	expect(await remembered(page)).toBe('source-a');
	await visit(page);
	await expect(chooser(page)).toHaveValue('source-a');
	await expect(panel(page)).toHaveCount(0);
});

test('a choice kept before a higher version was made asks again', async ({ page }) => {
	await keepChoice(page, 'source-a', family()[1].createdAt - 1);
	await meetPanel(page);
});

test('with the best version always opened, no panel shows and the best opens over a kept choice', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('best-version', 'true'));
	await keepChoice(page, 'source-a', Date.now());
	page.on('pageerror', error => { throw error; });
	await serveFamily(page, family(), await keyOf(videoPath));
	await visit(page);
	await expect(panel(page)).toHaveCount(0);
	await expect(chooser(page)).toHaveValue('source-b');
	await expect(page.getByRole('checkbox', { name: 'Always open the best version' })).toBeChecked();
	if (process.env.SHOT_DIR) for (const colorScheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme });
		await page.locator('.player-bar').screenshot({ path: `${process.env.SHOT_DIR}/playing-on-row-1280-${colorScheme}.png` });
	}
});

test('ticking "Always open the best version" on the panel opens the best and keeps the preference', async ({ page }) => {
	await meetPanel(page);
	await panel(page).getByRole('checkbox', { name: 'Always open the best version' }).click(); // the panel goes as it opens
	await expect(page.locator('.learn-player')).toBeVisible();
	await expect(chooser(page)).toHaveValue('source-b');
	expect(await page.evaluate(() => localStorage.getItem('best-version'))).toBe('true');
});

test('one source shows no chooser', async ({ page }) => {
	await open(page);
	await expect(chooser(page)).toHaveCount(0);
});

test('two sources show their kind and date, never a file name, and the one picked on the panel opens with its offset', async ({ page }) => {
	await openFamily(page);
	await expect(chooser(page).locator('option')).toHaveText([TRANSCRIBED, SUPPLIED]);
	// A screen reader is told each version's label, not its mark's bars.
	await expect(chooser(page).getByRole('option')).toHaveCount(2);
	await expect(chooser(page).getByRole('option', { name: 'Transcribed Mar 15, 2026', exact: true })).toHaveCount(1);
	await expect(chooser(page).getByRole('option', { name: 'Supplied subtitles Apr 20, 2026', exact: true })).toHaveCount(1);
	await expect(chooser(page)).toHaveValue('source-b');
	// Its offset is the file's (1) less the source's (0.5).
	await expectOffset(page, 0.5);
	await seek(page, 3);
	await expect(page.locator('.subs-layer')).toContainText('Howdy');
	expect(await remembered(page)).toBe('source-b');
	if (process.env.SHOT_DIR) for (const width of [1280, 375]) for (const colorScheme of ['light', 'dark'] as const) {
		await page.setViewportSize({ width, height: 900 });
		await page.emulateMedia({ colorScheme });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		await page.screenshot({ path: `${process.env.SHOT_DIR}/playing-${width}-${colorScheme}.png`, fullPage: true });
	}
});

test('a version the viewer made says so in the chooser', async ({ page }) => {
	const [transcript, supplied] = family();
	await openFamily(page, [transcript, { ...supplied, mine: true }]);
	await expect(chooser(page).locator('option')).toHaveText([TRANSCRIBED, `${SUPPLIED} · Made by you`]);
});

test('choosing a source reloads its translations with the player and the time unchanged, and survives a reload', async ({ page }) => {
	await openFamily(page);
	await seek(page, 3);
	await page.locator('video').evaluate((v: HTMLVideoElement & { marked?: boolean }) => { v.marked = true; });
	await chooser(page).selectOption({ label: TRANSCRIBED });
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await expect(page.locator('.subs-layer')).not.toContainText('Howdy');
	expect(await playback(page)).toEqual({ time: 3, paused: true, same: true });
	expect(await remembered(page)).toBe('source-a');
	await visit(page);
	await expect(chooser(page)).toHaveValue('source-a');
	await seek(page, 3);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await expectOffset(page, 1);
});

test('choosing a source mid-playback keeps playing from where it was', async ({ page }) => {
	await openFamily(page);
	await seek(page, 3);
	await page.locator('video').evaluate((v: HTMLVideoElement & { marked?: boolean }) => { v.marked = true; v.muted = true; return v.play(); });
	await expect.poll(async () => (await playback(page)).time).toBeGreaterThan(3.1);
	const before = await playback(page);
	await chooser(page).selectOption({ label: TRANSCRIBED });
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	const after = await playback(page);
	expect(after).toMatchObject({ paused: false, same: true });
	expect(after.time).toBeGreaterThanOrEqual(before.time);
});

test('a new source opens on the translation a fresh open would, with the kind the viewer last chose', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('translation-preference', JSON.stringify({ both: false })));
	await openFamily(page, family(worded(['subtitles', 'en', 'Hello'], ['gloss', 'en', 'Glosa']), worded(['subtitles', 'en', 'Howdy'], ['gloss', 'en', 'Gloss'])));
	await putLower(page, 'English gloss');
	await seek(page, 3);
	await expect(page.locator('.subs-layer')).toContainText('Gloss');
	await chooser(page).selectOption({ label: TRANSCRIBED });
	await expect(page.locator('.subs-layer')).toContainText('Glosa');
	await expect(lower(page)).toHaveText('English gloss');
});

test('a source that won\'t load leaves the current one on, says so beside the chooser, and isn\'t remembered', async ({ page }) => {
	await page.addInitScript(() => { (window as unknown as { matchCandidates: object[] }).matchCandidates = [{ entryId: 'entry-2', no: 43, title: 'Another copy', registered: true }]; });
	await openFamily(page);
	await seek(page, 3);
	await page.route('**/offset-layer/0-*', r => r.abort());
	await chooser(page).selectOption({ label: TRANSCRIBED });
	await expect(page.getByRole('alert')).toContainText('try again');
	await expect(chooser(page)).toHaveValue('source-b');
	await expect(page.locator('.subs-layer')).toContainText('Howdy');
	await expect(page.getByRole('link', { name: 'Another copy · 0043' })).toHaveCount(0);
	expect(await remembered(page)).toBe('source-b'); // as picked on the panel
	// Going on clears it.
	await page.unroute('**/offset-layer/0-*');
	await chooser(page).selectOption({ label: TRANSCRIBED });
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the add-gloss offer follows the selected source\'s translations, and adds to it', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'de'); });
	await openFamily(page, family(worded(['subtitles', 'en', 'Hello'], ['gloss', 'de', 'Hallo']), worded(['subtitles', 'en', 'Howdy'])));
	await expect(chooser(page)).toHaveValue('source-a'); // the viewer's language comes before subtitles
	const add = page.getByRole('button', { name: 'Add a gloss in German' });
	await expect(add).toHaveCount(0);
	await chooser(page).selectOption({ label: SUPPLIED });
	await expect(add).toBeVisible();
	await add.click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBe('/job/job-9');
	const call = await page.evaluate(() => (window as unknown as { archiveCalls: { name: string; args: Record<string, unknown> }[] }).archiveCalls.find((c) => c.name === 'jobs:addTranslation'));
	expect(call?.args).toMatchObject({ sourceId: 'source-b', target: 'de' });
});

test('a job opens its own source, not the default', async ({ page }) => {
	page.on('pageerror', error => { throw error; });
	await page.addInitScript((key) => { Object.assign(window, { jobKey: key, jobSource: 'source-a' }); }, JOB_KEY);
	await serveFamily(page, family(), JOB_KEY);
	const asked: (string | null)[] = [];
	page.on('request', (r) => { if (r.url().includes('/offset-layer-urls')) asked.push(new URL(r.url()).searchParams.get('source')); });
	await page.route('**/job-result', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await page.goto(`${base}job-result`);
	await expect.poll(() => asked).toEqual(['source-a']);
});

test('a job\'s Watch opens the source it made, remembered for a family with several, and nothing is remembered for one with one', async ({ page }) => {
	page.on('pageerror', error => { throw error; });
	await serveFamily(page, family(), JOB_KEY);
	await page.route('**/job-result', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	const clickWatch = async (sources: string[]) => {
		await page.addInitScript(([key, sources]) => { Object.assign(window, { jobKey: key, jobSource: 'source-a', familySources: (sources as string[]).map((_id) => ({ _id, level: _id === 'source-b' ? 3 : 2, mine: false, createdAt: 1 })) }); }, [JOB_KEY, sources] as const);
		await page.goto(`${base}job-result`);
		const watch = page.getByRole('link', { name: 'Watch' });
		await expect(watch).toHaveAttribute('href', '/watch?entry=42');
		await watch.evaluate((a) => a.addEventListener('click', (e) => e.preventDefault()));
		await watch.click();
	};
	await clickWatch(['source-a']);
	expect(await remembered(page)).toBeNull();
	await clickWatch(['source-a', 'source-b']);
	expect(await remembered(page)).toBe('source-a');
});

test('a job\'s subtitle download is timed for its member against its source', async ({ page }) => {
	page.on('pageerror', error => { throw error; });
	const firstCue = async (memberOffset: number) => {
		await page.addInitScript(([key, memberOffset]) => { Object.assign(window, { jobKey: key, jobSource: 'source-b', memberOffset }); }, [JOB_KEY, memberOffset] as const);
		await page.goto(`${base}job-result`);
		await page.evaluate(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
		await page.locator('.downloads > summary').click();
		const download = page.waitForEvent('download');
		await page.getByRole('button', { name: 'Subtitles for VLC/mpv (.ass)' }).click();
		const [, h, m, sec] = /Dialogue: 0,(\d+):(\d+):([\d.]+),/.exec(readFileSync((await (await download).path())!, 'utf8'))!;
		return +h * 3600 + +m * 60 + +sec;
	};
	await serveFamily(page, family(), JOB_KEY);
	await page.route('**/job-result', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	const onTheMember = await firstCue(0.5); // the source's own member: as made
	expect(onTheMember - await firstCue(2)).toBeCloseTo(1.5, 2); // this member's cues come 1.5 s earlier, as /watch's do
});

test('a video given to a job from a compatible copy opens with the family key it unwraps', async ({ page }) => {
	page.on('pageerror', error => { throw error; });
	const bytes = readFileSync(videoPath), own = await keyOf(videoPath), fp = await fingerprint(new File([bytes], 'video.mp4'));
	const wrappedKey = await wrapKey(JOB_KEY, own, `file:entry-1:${fp}`);
	await page.addInitScript((wrappedKey) => { Object.assign(window, { fileAccess: { status: 'compatible', wrappedKey, audioTrack: 1, subtitleOffsetSeconds: 0 } }); }, wrappedKey);
	await serveLayers(page, timings, JOB_KEY);
	await page.route('**/job-result', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await page.goto(`${base}job-result`);
	await page.locator('input[type=file]').setInputFiles(videoPath);
	await page.locator('.downloads > summary').click();
	await expect(page.getByRole('button', { name: 'Subtitles for VLC/mpv (.ass)' })).toBeEnabled();
	await expect(page.locator('p.dim', { hasText: /copy/ })).toHaveCount(0);
	expect(await page.evaluate(async () => (await import(/* @vite-ignore */ '/src/lib/saveas.ts')).recallKey('job:job-1'))).toBe(JOB_KEY);
});

test('a remembered source that won\'t open gives way to the default, and is forgotten', async ({ page }) => {
	await page.addInitScript(() => { if (!sessionStorage.getItem('set')) { sessionStorage.setItem('set', '1'); localStorage.setItem('learnsub-source:entry-1', JSON.stringify({ id: 'source-a', at: Date.now() })); } });
	await serveFamily(page, family(), await keyOf(videoPath));
	await page.route('**/offset-layer/0-*', r => r.abort());
	await visit(page);
	await expect(chooser(page)).toHaveValue('source-b');
	await expect(page.locator('p.error')).toHaveCount(0);
	expect(await remembered(page)).toBeNull();
});

test('the best source picked on the panel that won\'t open says so, isn\'t remembered, and another opens from the panel', async ({ page }) => {
	await meetPanel(page);
	await page.route('**/offset-layer/1-*', r => r.abort());
	await panel(page).getByRole('button', { name: /^Supplied/ }).click();
	await expect(page.getByRole('alert')).toContainText("Couldn't open the learnsub");
	await expect(panel(page)).toBeVisible();
	expect(await remembered(page)).toBeNull();
	await panel(page).getByRole('button', { name: /^Transcribed/ }).click();
	await played(page);
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expectOffset(page, 1);
	expect(await remembered(page)).toBe('source-a');
});

test('another source picked on the panel that won\'t open isn\'t swapped for the best: it says so, and another opens from the panel', async ({ page }) => {
	await meetPanel(page);
	const asked: (string | null)[] = [];
	page.on('request', (r) => { if (r.url().includes('/offset-layer-urls')) asked.push(new URL(r.url()).searchParams.get('source')); });
	await page.route('**/offset-layer/0-*', r => r.abort());
	await panel(page).getByRole('button', { name: /^Transcribed/ }).click();
	await expect(page.getByRole('alert')).toContainText("Couldn't open the learnsub");
	await expect(panel(page)).toBeVisible();
	await expect(page.locator('.learn-player')).toHaveCount(0);
	expect(asked).toEqual(['source-a']);
	expect(await remembered(page)).toBeNull();
	await panel(page).getByRole('button', { name: /^Supplied/ }).click();
	await played(page);
	await expect(chooser(page)).toHaveValue('source-b');
	await expect(page.getByRole('alert')).toHaveCount(0);
	expect(await remembered(page)).toBe('source-b');
});

test('a key that opens no layer is told at once, with no other source tried or offered', async ({ page }) => {
	page.on('pageerror', error => { throw error; });
	await page.addInitScript(() => { localStorage.setItem('learnsub-source:entry-1', JSON.stringify({ id: 'source-a', at: Date.now() })); (window as unknown as { matchCandidates: object[] }).matchCandidates = [{ entryId: 'entry-2', no: 43, title: 'Another copy', registered: true }]; });
	await serveFamily(page, family(), 'cd'.repeat(32));
	const asked: (string | null)[] = [];
	page.on('request', (r) => { if (r.url().includes('/offset-layer-urls')) asked.push(new URL(r.url()).searchParams.get('source')); });
	await page.route('**/offset-test*', r => r.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs${directory}/mount.js"></script>` }));
	await page.goto(`${base}offset-test?entry=42`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await expect(page.getByText(/this learnsub was made from another copy of this video/)).toBeVisible();
	await expect(page.getByRole('link', { name: 'Another copy · 0043' })).toBeVisible();
	await expect(chooser(page)).toHaveCount(0);
	expect(asked).toEqual(['source-a']);
	expect(await remembered(page)).toBe('source-a');
});

test('the gloss button waits for a source on its way, and a switch clears what the last one asked', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'fr'); });
	await openFamily(page, family(worded(['subtitles', 'en', 'Hello']), worded(['subtitles', 'en', 'Howdy'])));
	const add = page.getByRole('button', { name: 'Add a gloss in French' });
	// The film's own language, chosen from the list (it isn't offered unasked), asks first; a switch of source clears the choice.
	const chooseFrench = async () => {
		await page.getByRole('button', { name: 'Add a gloss in another language' }).click();
		await page.getByRole('combobox', { name: 'Translated into' }).selectOption('fr');
	};
	await chooseFrench();
	await add.click();
	const asks = page.getByRole('alertdialog'), refused = page.locator('.add-gloss [role=alert]');
	await page.evaluate(() => { (window as unknown as { addRefused: string }).addRefused = 'x'; });
	await asks.getByRole('button', { name: 'Yes, gloss it anyway' }).click();
	await expect(refused).toBeVisible();
	let pass = () => {};
	const held = new Promise<void>((resolve) => { pass = resolve; });
	await page.route('**/offset-layer/0-*', async (r) => { await held; await r.fallback(); });
	await chooser(page).selectOption({ label: TRANSCRIBED });
	await expect(asks).toHaveCount(0);
	await expect(refused).toHaveCount(0);
	// A press while the source is on its way waits for it, then goes on as any press would.
	await chooseFrench();
	await add.click();
	await expect(add).toHaveAttribute('aria-busy', 'true');
	await expect(asks).toHaveCount(0);
	pass();
	await expect(asks).toBeVisible();
	await expect(add).toHaveAttribute('aria-busy', 'false');
});

/** A French film with one audio track and a plainly labelled French text track: the subtitles a new version in the
 * family would be made from. Its German track is offered to be added as a translation once the tracks have been read:
 * what says the notice has been decided (headsRead). */
const frenchSubtitles = () => withSubtitles('french-subs.mkv', [['fra', 'French', FULL_TRACK], ['deu', 'Deutsch', FULL_TRACK]], oneTrack('french.mp4'));
/** The same tracks in an MP4, as tx3g: /watch can read them, /get can't make a version from them. */
function frenchMp4() {
	const path = join(directory, 'french-subs.mp4'), srt = join(directory, 'french-subs.srt');
	writeFileSync(srt, FULL_TRACK);
	execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', oneTrack('french.mp4'), '-i', srt, '-i', srt, '-map', '0', '-map', '1:s', '-map', '2:s', '-c', 'copy', '-c:s', 'mov_text',
		'-metadata:s:s:0', 'language=fra', '-metadata:s:s:1', 'language=deu', path]);
	return path;
}
/** The file's subtitle tracks have been read, and the notice decided. */
const headsRead = (page: Page) => expect(addSubs(page)).toBeVisible();
/** Opens the entry with `film`, its own file, on its one audio track. */
const openOwn = async (page: Page, film: string) => {
	await page.addInitScript(() => { (window as unknown as { fileAccess: object }).fileAccess = { status: 'exact', audioTrack: 1, subtitleOffsetSeconds: 0 }; });
	await open(page, timings, film);
};
const betterVersion = (page: Page) => page.getByText('This learnsub was produced from audio transcription, which can be inaccurate. There are French subtitles present, which we could use to make a better learnsub.');
const seen = (page: Page, entryId: string) => page.evaluate((id) => localStorage.getItem(`better-version-seen:${id}`), entryId);

test('a family with only a transcript, opened with a file that has subtitles in its language, says so under the player once; another family still does', async ({ page }) => {
	const film = frenchSubtitles();
	await openOwn(page, film);
	await expect(betterVersion(page)).toBeVisible();
	await expect(page.locator('.better-version [data-level]')).toHaveAttribute('data-level', '3');
	expect(await page.evaluate(() => !!(document.querySelector('.learn-player')!.compareDocumentPosition(document.querySelector('.better-version')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
	expect(await seen(page, 'entry-1')).not.toBeNull();
	if (process.env.SHOT_DIR) for (const width of [1280, 375]) for (const colorScheme of ['light', 'dark'] as const) {
		await page.setViewportSize({ width, height: 900 });
		await page.emulateMedia({ colorScheme });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		await page.screenshot({ path: `${process.env.SHOT_DIR}/watch-${width}-${colorScheme}.png`, fullPage: true });
	}
	await page.setViewportSize({ width: 1280, height: 720 });
	await visit(page, film); // the page loaded again: shown already for this family
	await headsRead(page);
	await expect(betterVersion(page)).toHaveCount(0);
	await page.addInitScript(() => { (window as unknown as { entryId: string }).entryId = 'entry-2'; });
	await visit(page, film);
	await expect(betterVersion(page)).toBeVisible();
	expect(await seen(page, 'entry-2')).not.toBeNull();
});

test('the notice\'s button goes to Get a learnsub\'s form for the entry, with the file', async ({ page }) => {
	await openOwn(page, frenchSubtitles());
	await page.getByRole('button', { name: 'Make a version from the subtitles' }).click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { destination?: string }).destination)).toBe('/get?make=42');
	expect(await page.evaluate(async () => (await import(/* @vite-ignore */ '/src/lib/picked.svelte.ts')).picked.file?.name)).toBe('french-subs.mkv');
});

test('through the notice\'s button, in one visit: Get a learnsub opens on the same file, with the form for a new version in the family and its French track as the spoken subtitles', async ({ page }) => {
	await page.addInitScript(() => Object.assign(window, { followGoto: true, // /get finds the file in the same family, with only its transcript
		fileRows: [{ entry: { _id: 'entry-1', no: 42, title: 'Offset fixture', lang: 'fr', words: 2 }, audioTrack: null }],
		familySources: [{ _id: 'source-1', kind: 'transcript', level: 2, mine: false, createdAt: 1, translations: [] }] }));
	await openOwn(page, frenchSubtitles());
	await page.getByRole('button', { name: 'Make a version from the subtitles' }).click();
	await expect(page.locator('form').getByRole('button', { name: 'Make the learnsub' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible(); // a new version, in the family
	const spoken = page.getByRole('combobox', { name: 'French subtitles', exact: true });
	await expect(spoken).toHaveValue('t3'); // after the picture and the sound
	expect(await spoken.evaluate((s: HTMLSelectElement) => s.selectedOptions[0].textContent)).toMatch(/^#3 · French(?! · French)\b/); // its name, French, is its language's
	expect(await calls(page, 'jobs:create')).toEqual([]); // nothing starts by itself
});

test('a file whose tracks a new version wouldn\'t be made from shows no notice', async ({ page }) => {
	await open(page, timings, withSubtitles('two-audio-subs.mkv', [['fra', 'French', FULL_TRACK], ['deu', 'Deutsch', FULL_TRACK]])); // French and English audio: possibly a dub
	await headsRead(page);
	await expect(betterVersion(page)).toHaveCount(0);
	expect(await seen(page, 'entry-1')).toBeNull();
});

test('an MP4\'s subtitles in the family\'s language, which /get can\'t make a version from, show no notice', async ({ page }) => {
	await openOwn(page, frenchMp4());
	await headsRead(page); // its tx3g tracks were read: the German one is offered as a translation
	await expect(betterVersion(page)).toHaveCount(0);
	expect(await seen(page, 'entry-1')).toBeNull();
});

test('a guest in a room is never shown the notice: its decision is behind the page\'s guest check', () => {
	// Watching together reads no tracks of the viewer's file; a slow cowatch test would show nothing more.
	const source = readFileSync(resolve('src/routes/watch/+page.svelte'), 'utf8');
	const decision = source.slice(source.indexOf('let noticeDecided'), source.indexOf('betterVersionTrack({'));
	expect(decision).toMatch(/if \(guest \|\| noticeDecided/);
});

const makeAnother = (page: Page) => page.locator('.player-foot').getByRole('link', { name: 'Make another version' });
test('under the player a standing link leads to Get a learnsub for the entry, the notice shown or not, and goes while hosting a room', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('better-version-seen:entry-1', '1')); // the notice was shown before
	await openOwn(page, frenchSubtitles());
	await headsRead(page);
	await expect(betterVersion(page)).toHaveCount(0);
	await expect(makeAnother(page)).toHaveAttribute('href', '/get?entry=42');
	if (process.env.SHOT_DIR) for (const width of [1280, 375]) {
		await page.setViewportSize({ width, height: 900 });
		await makeAnother(page).scrollIntoViewIfNeeded();
		await page.screenshot({ path: `${process.env.SHOT_DIR}/watch-foot-${width}.png` });
	}
	await page.getByRole('button', { name: 'Watch together', exact: true }).click(); // leaving /watch would leave the room
	await expect(makeAnother(page)).toHaveCount(0);
});
test('a guest in a room has no link to make another version: it is in the page\'s own branch, not the guest\'s', () => {
	const source = readFileSync(resolve('src/routes/watch/+page.svelte'), 'utf8');
	const link = source.indexOf('href="/get?entry=');
	expect(link).toBeGreaterThan(source.indexOf('<CowatchView token={guest} />'));
	expect(source.slice(source.lastIndexOf('{#if', link), link)).toContain('!cowatch.session');
});
