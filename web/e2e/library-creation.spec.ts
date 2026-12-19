import { test, expect, type Page } from '@playwright/test';
import { englishUi } from './english-ui';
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
	const responses = fixture('responses.svelte.js', `export const response=$state({series:window.delaySeries?null:window.series,loading:!!window.delaySeries,fileRows:null});window.releaseSeries=()=>{response.series=window.series;response.loading=false;};`);
	const client = fixture('client.js', `import {response} from '${responses}'; import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js';
export function useQuery(reference,args) { const name=getFunctionName(reference); const a=typeof args==='function'?args():args;window.queries??=[];window.queries.push({name,args:a}); return {get isLoading(){return name==='library:work'&&a!=='skip'&&response.loading;},get data(){return name==='library:work'?(a==='skip'?null:response.series??null):name==='identity:suggest'?[]:name==='metadata:results'?(args()==='skip'?null:window.lookupResult??null):name==='entries:byFile'?(args()==='skip'?null:response.fileRows??window.fileRows??[]):name==='entries:layers'?(args()==='skip'?null:window.layers??{sources:[]}):name==='compatibility:candidates'?(a==='skip'?null:window.matchCandidates??null):name==='identity:playable'?(args()==='skip'?null:window.playable??null):name==='settings:open'?window.openSettings??{jobs:true,transcribe:true,pipelineFormatVersion:window.pipelineVersion??5}:name==='compatibility:status'?window.compatStatus??{retention:true,automaticReuse:false}:name==='economy:offer'?window.offer??{kind:'anon',left:100}:name==='economy:me'?window.me??null:null;}}; }
export const useConvexClient=()=>({ mutation:async(reference,args)=>{ const name=getFunctionName(reference); window.calls.push({name,args});
 if(name==='identity:confirm')return {workId:'confirmed-work',title:args.kind==='series'?'Tenmaku no Jaadugar · S03E02':args.title}; if(name==='jobs:create') return 'fixture-job'; if(name==='jobs:addTranslation') return 'added-job'; if(name==='jobs:uploadUrl'){if(window.refuseUpload===args.role)throw new Error('refused');return {url:new URL('/fixture-upload',location.href).href};} if(name==='jobs:start'&&window.startRefuses) throw Object.assign(new Error('refused'),{data:{code:window.startRefuses}}); return true;
}, query:async(reference,args)=>{ const name=getFunctionName(reference); window.calls.push({name,args}); if(name==='economy:offer')await window.offerGate; return name==='economy:offer'?window.counted??window.offer??{kind:'anon',left:100}:name==='compatibility:fileAccess'?window.fileAccess??null:null; },
 action:async(reference,args)=>{ const name=getFunctionName(reference); window.calls.push({name,args}); if(name==='stripe:charge')return null; const verdict=window.verdicts?.[args.entryId]; if(name!=='compatibility:assess'||!verdict)throw new Error('Unexpected action'); if(verdict.throws)throw new Error(verdict.throws); if(verdict.rows)response.fileRows=verdict.rows; return verdict; } });`);
	const audio = fixture('audio.js', `export const audioTracks=async()=>window.audioTracks??[{number:2,language:'jpn',channels:2,seconds:600}]; export const extractAudio=async()=>new Blob(['fixture']);`);
	const probe = fixture('probe.js', `export const videoDuration=async()=>{if(window.delayProbe)await new Promise(r=>window.releaseProbe=r);return window.noVideo?undefined:window.duration??600;}; export const mediaTitles=async()=>window.mediaTitles??[]; export const probeMedia=async(file,track)=>({version:1,video:{start:0,end:600},audio:{start:0,end:600,track,language:'ja'}});`);
	const fingerprint = fixture('fingerprint.js', `export function fingerprintAudio(file,profile,windows,progress,signal) {
if(windows){const check={track:profile.audio.track,entry:windows[0].start,aborted:false};(window.checks??=[]).push(check);signal.addEventListener('abort',()=>{check.aborted=true;},{once:true});
 if(!window.holdChecks)return Promise.resolve({version:1,windows:[]});return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true}));}
window.referenceStarted=true; if(window.failReference) return Promise.reject(new Error('Unsupported codec'));
return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true}));}`);
	const mkv = fixture('mkv.js', `export const mkvSubtitleTracks=async()=>{if(window.unreadableTracks)throw new Error('unreadable');return window.subtitleTracks??[];};export const mkvSubtitles=async(file,numbers)=>{await window.subsGate;return new Map(numbers.map(n=>[n,{file:window.subtitleTexts?.[n]??'1\\n00:00:01,000 --> 00:00:02,000\\nHallo 👋\\n'}]));};`);
	// Opening a family's version, as /watch does: faked, with the real familyAccess beside it.
	const openEntry = fixture('open-entry.js', `export {familyAccess} from '/src/lib/learnsub/open-entry.ts';
export const openEntry=async(client,entry,file,fp,sourceId)=>{(window.opened??=[]).push(sourceId);if(window.openFails)throw new Error(window.openFails);return {key:'b'.repeat(64),sourceId,fileMatch:'exact',timings:{source:{cues:[[1000,2000],[3000,4000]],texts:['こんにちは','さようなら']}}};};`);
	const state = fixture('state.js', `export const page={url:new URL(location.href)};`);
	const navigation = fixture('navigation.js', `export const goto=async url=>{window.destination=url;};export const replaceState=url=>{window.replaced=String(url);history.replaceState(history.state,'',url);};`);
	fixture('mount.js', `import {mount,unmount} from 'svelte'; import Get from '/src/routes/get/+page.svelte'; import {picked} from '/src/lib/picked.svelte.ts';
window.calls=[];window.picked=picked;picked.file=new File(['fixture movie'],window.filename??'Film.2001.mp4',{type:'video/mp4'});picked.making=window.makingIntent?.(picked.file)??null;const component=mount(Get,{target:document.querySelector('#app')});window.leave=()=>unmount(component);`);
	server = await createServer({ configFile: false, root: resolve('.'), tsconfig, cacheDir: join(directory, 'vite'),
		plugins: [svelte({ configFile: false })], resolve: { dedupe: ['svelte'], conditions: ['browser'], alias: {
			'convex-svelte': client, '$app/state': state, '$app/navigation': navigation, '#lib/extract/audio.ts': audio,
			'#lib/subs/mkv.ts': mkv, '#lib/learnsub/open-entry.ts': openEntry, '#lib/media/probe.ts': probe, '#lib/media/fingerprint-audio.ts': fingerprint,
			'./probe': probe, './fingerprint-audio': fingerprint // as MatchCandidates and archive-match.ts ask for them
		} }, server: { host: '127.0.0.1', port: 0, hmr: false, ws: false, fs: { allow: [resolve('..'), directory] } } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });
test.beforeEach(async ({ page }) => {
	await page.route('**/creation-test*', route => route.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs/${directory}/mount.js"></script>` }));
	await page.route('**/fixture-upload', route => route.fulfill({ status: 200, body: '' }));
	await page.goto(`${base}creation-test`);
});

/** Make is never greyed out: pressed while something still needs input, it starts nothing and brings what does into view. */
async function refusesMake(page: Page) {
	const button = page.locator('form').getByRole('button', { name: 'Make the learnsub' });
	await expect(button).toBeEnabled();
	await button.click();
	await expect(page.locator('.needs:visible').first()).toBeInViewport();
	expect(await page.evaluate(() => (window as any).calls.some((c: any) => c.name === 'jobs:create'))).toBe(false);
}

test('prefills editable anime hints with an unknown season and submits the confirmed identity', async ({ page }) => {
	await page.addInitScript(() => { (window as any).filename = '[SubsPlease] Tenmaku no Jaadugar - 02 (1080p) [3DA1FD4D].mkv'; });
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Series title', exact: true })).toHaveValue('Tenmaku no Jaadugar');
	await expect(page.getByRole('radio', { name: 'TV / anime episode' })).toBeChecked();
	await expect(page.getByText('[SubsPlease] Tenmaku no Jaadugar - 02 (1080p) [3DA1FD4D].mkv', { exact: false })).toBeVisible();
	await expect(page.getByLabel('Season', { exact: true })).toHaveValue('');
	await expect(page.getByLabel('Episode', { exact: true })).toHaveValue('2');
	// Continued without a match but with no season: the season is what's marked, and what Make says is missing.
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await refusesMake(page);
	await expect(page.locator('.needs:visible')).toHaveCount(1);
	await expect(page.locator('.needs:visible')).toHaveAccessibleName('Season');
	await expect(page.locator('form').getByText('Enter the missing title or episode details to continue.')).toBeVisible();
	await expect(page.getByText('Choose a library or Wikidata match', { exact: false })).toHaveCount(0);
	await page.getByLabel('Season', { exact: true }).fill('3');
	await expect(page.locator('form').getByText('Enter the missing title or episode details to continue.')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeEnabled();
	await expect(page.getByText('Video runtime: 10.0 min')).toBeVisible();
	await page.getByLabel('Episode', { exact: true }).fill('0');
	await refusesMake(page);
	await page.getByLabel('Episode', { exact: true }).fill('2');
	await page.getByRole('button', { name: 'Make the learnsub' }).click();
	await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args)).toMatchObject({ identity: { title: 'Tenmaku no Jaadugar', kind: 'series', seasonNumber: 3, episodeNumber: 2, unverified: true }, title: 'Tenmaku no Jaadugar · S03E02' });
	const calls = await page.evaluate(() => (window as any).calls);
	expect(calls.some((c: any) => c.name === 'identity:confirm')).toBe(false);
	expect(calls.find((c: any) => c.name === 'jobs:create').args).not.toHaveProperty('year');
	await page.evaluate(() => (window as any).leave());
});

test('a file that can\'t be read goes back to the drop zone, saying why, and another can be chosen', async ({ page }) => {
	await page.addInitScript(() => {
		const read = Blob.prototype.arrayBuffer;
		(window as any).restoreReads = () => { Blob.prototype.arrayBuffer = read; };
		Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException('The requested file could not be read.', 'NotReadableError'));
	});
	await page.reload();
	await expect(page.getByText('The requested file could not be read.')).toBeVisible();
	await expect(page.getByText('Reading the file and checking the archive…')).toHaveCount(0);
	await expect(page.getByText('Choose a film')).toBeVisible();
	await page.evaluate(() => (window as any).restoreReads());
	await page.locator('input[type=file][accept="video/*,.mkv,.mp4,.webm"]').setInputFiles({ name: 'Film.2001.mp4', mimeType: 'video/mp4', buffer: Buffer.from('fixture movie') });
	await expect(page.getByRole('heading', { name: 'Not in the archive yet' })).toBeVisible();
	await expect(page.getByText('The requested file could not be read.')).toHaveCount(0);
});

test('a filename without a title falls back to the container title tag and searches it straight away', async ({ page }) => {
	await page.addInitScript(() => { (window as any).filename = 'VID_20240101_123456.mp4'; (window as any).mediaTitles = ['Spirited Away (2001) 1080p']; });
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Film title', exact: true })).toHaveValue('Spirited Away');
	await expect.poll(() => page.evaluate(() => (window as any).calls.filter((c: any) => c.name === 'metadata:request').map((c: any) => c.args.title))).toEqual(['Spirited Away']);
});

test('a search that timed out says so in the viewer\'s language', async ({ page }) => {
	await page.addInitScript(() => { (window as any).lookupResult = { status: 'failed', candidates: [], error: 'metadata.timeout' }; });
	await page.reload();
	await expect(page.getByRole('alert').filter({ hasText: 'The search took too long. Try again, or continue without a match.' })).toBeVisible();
});

test('a filename and tags without a title leave the title field required and unsearched', async ({ page }) => {
	await page.addInitScript(() => { (window as any).filename = 'video.mp4'; });
	await page.reload();
	await expect(page.getByText('No title could be read from the file.', { exact: false })).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Film title', exact: true })).toHaveValue('');
	expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.name === 'metadata:request'))).toEqual([]);
});

test('requires an explicit manual fallback and cancels the private job when leaving reference extraction', async ({ page }) => {
 await expect(page.getByRole('radio', { name: 'Film', exact: true })).toBeChecked();
	const make = page.getByRole('button', { name: 'Make the learnsub' });
	await refusesMake(page);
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

test('while a job is being made the browser asks before the tab is closed, and the screen is kept on', async ({ page }) => {
	const leaving = () => page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
	const locks = () => page.evaluate(() => (window as any).locks ?? 0);
	await page.evaluate(() => Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
		(window as any).locks = ((window as any).locks ?? 0) + 1;
		const lock = { released: false, release: async () => { if (!lock.released) { lock.released = true; (window as any).locks--; } } };
		return lock;
	} } }));
	await refusesMake(page);
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	expect([await leaving(), await locks()]).toEqual([false, 0]); // a file is chosen, nothing is being sent
	await page.getByRole('button', { name: 'Make the learnsub' }).click();
	await expect.poll(() => page.evaluate(() => (window as any).referenceStarted)).toBe(true);
	expect(await leaving()).toBe(true);
	await expect.poll(locks).toBe(1);
	await page.evaluate(() => (window as any).leave()); // a link inside the site still leaves, and cancels
	await expect.poll(locks).toBe(0);
	expect(await leaving()).toBe(false);
});

test('shows what making it costs, and needs signing in once the free pool is empty', async ({ page }) => {
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await expect(page.getByText('Free: 100 community generations left.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeEnabled();
	await page.addInitScript(() => { (window as any).offer = { kind: 'signIn' }; });
	await page.reload();
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await expect(page.getByText('Sign in to make a learnsub.')).toBeVisible();
	await expect(page.getByRole('link', { name: 'Sign in to make a learnsub.' })).toHaveCount(0); // signing in is here, not a page away
	await refusesMake(page);
	await expect(page.getByText(/Free with your account/)).toHaveCount(0);
	// The link is asked for from this page, and everything chosen stays while it is opened, here or on another device.
	await page.route('**/api/email-link', (route) => route.fulfill({ status: 204 }));
	await page.getByRole('textbox', { name: 'Email', exact: true }).fill('viewer@example.org');
	await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
	await expect(page.getByRole('status').filter({ hasText: 'viewer@example.org' })).toHaveText('A sign-in link is on its way to viewer@example.org. It works in any browser.');
	expect(new URL(page.url()).pathname).toBe('/creation-test'); // still the page the form is on
	await expect(page.getByRole('radio', { name: 'Film', exact: true })).toBeChecked();
	await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeVisible();
	// With signed-in generations still free, the visitor learns signing in makes it free.
	await page.addInitScript(() => { (window as any).offer = { kind: 'signIn', account: 5 }; });
	await page.reload();
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await expect(page.getByText('Free with your account: 5 generations left. Sign in to make a learnsub.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Email me a sign-in link' })).toBeVisible();
});

test('start is held to the high shown, and a refusal cancels the upload and leaves the form ready', async ({ page }) => {
	const paid = { kind: 'paid', low: 1000, high: 20_000, balance: 5_000_000 };
	await page.addInitScript((shown) => { Object.assign(window, { failReference: true, offer: shown, startRefuses: 'make.costChanged' }); }, paid);
	await page.reload();
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	const make = page.getByRole('button', { name: 'Make the learnsub' });
	await make.click();
	await expect(page.getByText('This would now cost more than you were shown, so it hasn’t started. Check the cost and try again.')).toBeVisible();
	await expect(make).toBeEnabled();
	const calls = await page.evaluate(() => (window as any).calls);
	expect(calls.find((c: any) => c.name === 'jobs:start').args).toMatchObject({ jobId: 'fixture-job', upTo: 20_000 });
	await expect.poll(() => page.evaluate(() => (window as any).calls.some((c: any) => c.name === 'jobs:cancelUpload'))).toBe(true);
	expect(await page.evaluate(() => (window as any).destination)).toBeUndefined();
	// Pressing Start again, once it goes through, opens the job.
	await page.evaluate(() => { (window as any).startRefuses = undefined; });
	await make.click();
	await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
});

test('short of credit with a saved card, Start tops up by the amount chosen above it, then makes the job', async ({ page }) => {
	const short = { kind: 'credit', low: 1000, high: 4_500_000, balance: 10_000, need: 4_490_000 };
	await page.addInitScript((shown) => { Object.assign(window, { failReference: true, offer: shown, me: { cards: true, card: '4242', available: 10_000 } }); }, short);
	await page.reload();
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	const make = page.getByRole('button', { name: 'Make the learnsub' });
	await expect(make).toContainText('$0.0010–$4.50');
	await expect(page.locator('[role=group]')).toContainText('Credit is too low. Top up by');
	await make.click();
	await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
	const calls = await page.evaluate(() => (window as any).calls);
	const names = calls.map((c: any) => c.name);
	expect(names.indexOf('stripe:charge')).toBeLessThan(names.indexOf('jobs:create'));
	expect(calls.find((c: any) => c.name === 'stripe:charge').args).toMatchObject({ amount: 4_490_000 });
	expect(calls.find((c: any) => c.name === 'jobs:start').args).toMatchObject({ upTo: 4_500_000 });
});

test('Start stops before creating a job when the counted subtitles cost more than the high shown', async ({ page }) => {
	const paid = (high: number) => ({ kind: 'paid', low: 1000, high, balance: 5_000_000 });
	await page.addInitScript(([shown, counted]) => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', offer: shown, counted, subtitleTracks: [
		{ number: 4, codec: 'S_TEXT/ASS', language: 'jpn', name: 'Japanese', isDefault: true, isForced: false }
	] }); }, [paid(20_000), paid(30_000)]);
	await page.reload();
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	const make = page.getByRole('button', { name: 'Make the learnsub' });
	await make.click();
	await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'economy:offer')?.args)).toMatchObject({ srcChars: 7, trChars: 0, hasSrcSubs: true });
	await expect(make).toBeEnabled(); // back on the form, with no error
	await expect(page.locator('.error')).toHaveCount(0);
	expect(await page.evaluate(() => (window as any).calls.some((c: any) => c.name === 'jobs:create'))).toBe(false);
	// Accepting the new figure (now shown) goes ahead.
	await page.evaluate((shown) => { (window as any).offer = shown; }, paid(30_000));
	await make.click();
	await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args)).toMatchObject({ srcChars: 7 });
});

test('failed optional reference extraction still creates the exact-file learnsub', async ({ page }) => {
 await expect(page.getByRole('radio', { name: 'Film', exact: true })).toBeChecked();
	await page.evaluate(() => { (window as any).failReference = true; });
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await page.getByRole('button', { name: 'Make the learnsub' }).click();
	await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
	await page.evaluate(() => (window as any).leave());
	const calls = await page.evaluate(() => (window as any).calls);
	expect(calls.find((c: any) => c.name === 'jobs:create').args).toMatchObject({ audioTrack: 2, lang: 'ja', minutes: 10 });
	expect(calls.find((c: any) => c.name === 'jobs:start').args).toMatchObject({ upTo: 0 }); // shown free: free only
	expect(calls.some((c: any) => c.name === 'jobs:cancelUpload')).toBe(false);
});


test('glosses in the viewer\'s language by default, beside translation subtitles supplied in it too', async ({ page }) => {
 await expect(page.getByRole('radio', { name: 'Film', exact: true })).toBeChecked();
 await page.evaluate(()=>{(window as any).failReference=true;});
 const gloss=page.getByLabel('Gloss',{exact:true});
 await expect(gloss).toHaveValue('en');
 const inputs=page.locator('input[type=file][accept=".srt,.ass,.ssa,.vtt"]');
 await inputs.nth(1).setInputFiles({name:'english.srt',mimeType:'text/plain',buffer:Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHello\n')});
 await expect(gloss).toHaveValue('en');
 await page.getByRole('button',{name:'Continue without a match',exact:true}).click();
 await page.getByRole('button',{name:'Make the learnsub'}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).destination)).toBe('/job/fixture-job');
 const calls=await page.evaluate(()=>(window as any).calls);
 expect(calls.find((c:any)=>c.name==='jobs:create').args).toMatchObject({formatVersion:5,target:'en',trLanguage:'en'});
 expect(calls.some((c:any)=>c.name==='jobs:uploadUrl' && c.args.role==='tr_subs')).toBe(true);
});

test('makes no gloss when None is chosen: offered, priced and created without one, beside the subtitles supplied', async ({ page }) => {
 await page.evaluate(()=>{(window as any).failReference=true;});
 await page.locator('input[type=file][accept=".srt,.ass,.ssa,.vtt"]').nth(1).setInputFiles({name:'english.srt',mimeType:'text/plain',buffer:Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHello\n')});
 await page.getByLabel('Gloss',{exact:true}).selectOption('');
 await page.getByRole('button',{name:'Continue without a match',exact:true}).click();
 await page.getByRole('button',{name:'Make the learnsub'}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).destination)).toBe('/job/fixture-job');
 expect(await page.evaluate(()=>(window as any).calls.find((c:any)=>c.name==='economy:offer').args)).toMatchObject({gloss:false}); // the price Make checks
 const args=await page.evaluate(()=>(window as any).calls.find((c:any)=>c.name==='jobs:create').args);
 expect(args).toMatchObject({gloss:false,trLanguage:'en'});
 expect(args).not.toHaveProperty('target');
 expect(args).not.toHaveProperty('targetRegion');
});

/** An ASS track of eight lines of `words`, and with `sign` two placed signs between them. */
const ASS_HEAD = '[Script Info]\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n'
	+ 'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,0\n'
	+ 'Style: Sign,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,0\n\n'
	+ '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
const assClock = (ms: number) => `0:00:${String(Math.floor(ms / 1000)).padStart(2, '0')}.${String(Math.floor(ms % 1000 / 10)).padStart(2, '0')}`;
const assLine = (start: number, end: number, style: string, text: string) => `Dialogue: 0,${assClock(start)},${assClock(end)},${style},,0,0,0,,${text}\n`;
const assTrack = (words: string, sign?: string) => ASS_HEAD + Array.from({ length: 8 }, (_, i) => assLine(2000 + i * 4000, 4000 + i * 4000, 'Default', `${words} ${i}`)).join('')
	+ (sign ? assLine(5000, 7000, 'Sign', `{\\pos(320,40)}${sign} one`) + assLine(13300, 15000, 'Sign', `{\\pos(100,80)}${sign} two`) : '');
/** Make, from the form as it opens, with every upload's role and body. */
async function makeWithUploads(page: Page) {
	const bodies: string[] = [];
	await page.route('**/fixture-upload', (route) => { bodies.push(route.request().postData() ?? ''); return route.fulfill({ status: 200, body: '' }); });
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await page.getByRole('button', { name: 'Make the learnsub' }).click();
	await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
	const asked: { role: string; bytes: number }[] = await page.evaluate(() => (window as any).calls.filter((c: any) => c.name === 'jobs:uploadUrl').map((c: any) => c.args));
	expect(bodies).toHaveLength(asked.length);
	return asked.map(({ role, bytes }, i) => ({ role, bytes, body: bodies[i] }));
}

test('the signs of every text track are uploaded, a set a language: the translation\'s on its own timeline, others on the audio\'s', async ({ page }) => {
	await page.addInitScript((texts) => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', subtitleTexts: texts, subtitleTracks: [
		{ number: 3, codec: 'S_TEXT/ASS', language: 'jpn', name: 'Japanese', isDefault: true, isForced: false },
		{ number: 4, codec: 'S_TEXT/ASS', language: 'eng', name: 'English', isDefault: false, isForced: false },
		{ number: 5, codec: 'S_TEXT/ASS', language: 'fre', name: 'French', isDefault: false, isForced: false }
	] }); }, { 3: assTrack('ja'), 4: assTrack('Hello', 'Shop'), 5: assTrack('Bonjour', 'Boutique') });
	await page.reload();
	await expect(page.getByLabel('Japanese subtitles', { exact: true })).toHaveValue('t3');
	await expect(page.getByLabel('Translation subtitles', { exact: true })).toHaveValue('t4');
	const uploads = await makeWithUploads(page);
	expect(uploads.map((u) => u.role)).toEqual(['audio', 'src_subs', 'tr_subs', 'signs']);
	const signs = uploads.find((u) => u.role === 'signs')!;
	expect(signs.bytes).toBe(new TextEncoder().encode(signs.body).length);
	expect(JSON.parse(signs.body)).toEqual({
		en: { from: 'tr_subs', signs: [[5000, 7000, 'Shop one'], [13300, 15000, 'Shop two']] },
		fr: { from: 'audio', signs: [[5000, 7000, 'Boutique one'], [13300, 15000, 'Boutique two']] }
	});
});

for (const failing of ['the upload URL', 'the upload'] as const) test(`signs are left out when ${failing} fails, and the job goes on`, async ({ page }) => {
	await page.addInitScript(([texts, refuse]) => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', subtitleTexts: texts, refuseUpload: refuse, subtitleTracks: [
		{ number: 3, codec: 'S_TEXT/ASS', language: 'jpn', name: 'Japanese', isDefault: true, isForced: false },
		{ number: 4, codec: 'S_TEXT/ASS', language: 'eng', name: 'English', isDefault: false, isForced: false }
	] }); }, [{ 3: assTrack('ja'), 4: assTrack('Hello', 'Shop') }, failing === 'the upload URL' ? 'signs' : undefined] as const);
	await page.reload();
	const sent: string[] = [];
	await page.route('**/fixture-upload', (route) => {
		const body = route.request().postData() ?? '', signs = body.startsWith('{');
		sent.push(signs ? 'signs' : body.startsWith('[Script Info]') ? 'subs' : 'audio');
		return route.fulfill({ status: signs ? 500 : 200, body: '' });
	});
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await page.getByRole('button', { name: 'Make the learnsub' }).click();
	await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
	const calls = await page.evaluate(() => (window as any).calls);
	expect(calls.filter((c: any) => c.name === 'jobs:uploadUrl').map((c: any) => c.args.role)).toEqual(['audio', 'src_subs', 'tr_subs', 'signs']);
	expect(sent).toEqual(failing === 'the upload URL' ? ['audio', 'subs', 'subs'] : ['audio', 'subs', 'subs', 'signs']);
	expect(calls.filter((c: any) => c.name === 'jobs:start')).toHaveLength(1);
	expect(calls.some((c: any) => c.name === 'jobs:cancelUpload')).toBe(false);
});

test('tracks with no signs upload none', async ({ page }) => {
	await page.addInitScript(() => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', subtitleTracks: [
		{ number: 3, codec: 'S_TEXT/UTF8', language: 'jpn', name: 'Japanese', isDefault: true, isForced: false },
		{ number: 4, codec: 'S_TEXT/UTF8', language: 'eng', name: 'English', isDefault: false, isForced: false },
		{ number: 5, codec: 'S_TEXT/UTF8', language: 'fre', name: 'French', isDefault: false, isForced: false }
	] }); });
	await page.reload();
	expect((await makeWithUploads(page)).map((u) => u.role)).toEqual(['audio', 'src_subs', 'tr_subs']);
});

test('creation waits for a processing service that can write glosses in the viewer\'s language', async ({page}) => {
 await page.addInitScript(() => { (window as any).pipelineVersion=2; });
 await page.reload();
 await page.getByRole('radio',{name:'Film',exact:true}).check();
 await page.getByRole('button',{name:'Continue without a match',exact:true}).click();
 await refusesMake(page);
 await expect(page.getByText(/being updated to write glosses in your language/)).toBeVisible();
 expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.name!=='metadata:request'))).toEqual([]);
});

test('while a release holds jobs the form says it is being upgraded, not switched off', async ({ page }) => {
	await page.addInitScript(() => { (window as any).openSettings = { jobs: false, transcribe: false, upgrading: true, pipelineFormatVersion: 5 }; });
	await page.reload();
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await expect(page.getByText('Learnsubs is being upgraded. Please try again shortly.')).toBeVisible();
	await expect(page.getByText('Making learnsubs is switched off for now.')).toHaveCount(0);
	await expect(page.getByText('Transcribing audio is switched off for now')).toHaveCount(0);
	await refusesMake(page);
	await page.addInitScript(() => { (window as any).openSettings = { jobs: false, transcribe: false, upgrading: false, pipelineFormatVersion: 5 }; });
	await page.reload();
	await expect(page.getByText('Making learnsubs is switched off for now.')).toBeVisible();
	await expect(page.getByText('Learnsubs is being upgraded. Please try again shortly.')).toHaveCount(0);
});

test('with only transcribing switched off, the form asks for spoken-language subtitles', async ({ page }) => {
	await page.addInitScript(() => { (window as any).openSettings = { jobs: true, transcribe: false, upgrading: false, pipelineFormatVersion: 5 }; });
	await page.reload();
	await expect(page.getByText('Transcribing audio is switched off for now, so subtitles in the spoken language are needed.')).toBeVisible();
});

test('audio under 30 seconds is too short, said on the form before Start', async ({ page }) => {
	await page.addInitScript(() => { Object.assign(window, { audioTracks: [{ number: 2, language: 'jpn', channels: 2, seconds: 20 }], duration: 20 }); });
	await page.reload();
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	await expect(page.getByText('This video is too short to make a learnsub for.')).toBeVisible();
	await refusesMake(page);
	await expect(page.locator('.needs:visible').first()).toHaveText('This video is too short to make a learnsub for.');
});

test('translation subtitles are never chosen in the spoken language, even when that is the viewer\'s own', async ({ page }) => {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'ja'); localStorage.setItem('learning-language', 'ja');
		Object.assign(window, { filename: 'Film.2001.mkv', subtitleTracks: [{ number: 4, codec: 'S_TEXT/ASS', language: 'jpn', name: 'Japanese', isDefault: true, isForced: false }] }); });
	await page.reload();
	await expect(page.getByLabel('Japanese subtitles', { exact: true })).toHaveValue('t4');
	await expect(page.getByLabel('Translation subtitles', { exact: true })).toHaveValue('none');
});

test('the nudge to add spoken-language subtitles is for a default of none, not for none chosen by hand', async ({ page }) => {
	const nudge = page.getByText('No spoken-language track was selected automatically');
	await page.addInitScript(() => { Object.assign(window, { filename: 'Film.2001.mkv', subtitleTracks: [{ number: 4, codec: 'S_TEXT/ASS', language: 'jpn', name: 'Japanese', isDefault: true, isForced: false }] }); });
	await page.reload();
	const spoken = page.getByLabel('Japanese subtitles', { exact: true });
	await expect(spoken).toHaveValue('t4');
	await spoken.selectOption('none');
	await expect(spoken).toHaveValue('none');
	await expect(nudge).toHaveCount(0);
});

test('creation prefers native-language dialogue over an earlier default signs-and-songs track', async ({ page }) => {
 await page.addInitScript(() => {
  (window as any).filename = 'S01E05-Covert Operations [DF40B67D].mkv';
  (window as any).subtitleTracks = [
   { number: 4, codec: 'S_TEXT/ASS', language: 'en', name: 'Signs & Songs', isDefault: true, isForced: false },
   { number: 5, codec: 'S_TEXT/ASS', language: 'en', name: 'Dialogue', isDefault: false, isForced: false }
  ];
 });
 await page.reload();
 await expect(page.getByRole('combobox', { name: 'Translation subtitles', exact: true })).toHaveValue('t5');
 await page.getByRole('combobox', { name: 'Translation subtitles', exact: true }).selectOption('t4');
 await page.getByRole('radio', { name: 'TV / anime episode' }).check();
 await page.getByLabel('Series title', { exact: true }).fill('apothecary');
 await expect(page.getByRole('combobox', { name: 'Translation subtitles', exact: true })).toHaveValue('t4');
});

test('a track with no dialogue once signs and furigana are out can\'t be chosen, and says what it holds', async ({ page }) => {
	await page.addInitScript(() => { Object.assign(window, { failReference: true, filename: 'Koupen-chan - S01E10v2.mkv', subtitleTracks: [
		{ number: 3, codec: 'S_TEXT/ASS', language: 'eng', name: 'Dialogue (geckyzz)', isDefault: true, isForced: false },
		{ number: 5, codec: 'S_TEXT/ASS', language: 'jpn', name: 'Japanese', isDefault: false, isForced: false }
	], subtitleTexts: { 5: ['[Script Info]', 'PlayResY: 360', '', '[V4+ Styles]', 'Style: credits', 'Style: credits-furigana', '', '[Events]',
		'Dialogue: 0,0:00:58.00,0:01:00.00,credits,,0,0,0,fx,{\\pos(26,336)\\an5\\k1}転写',
		'Dialogue: 0,0:00:58.00,0:01:00.00,credits,,0,0,0,fx,{\\pos(72,336)\\an5\\k1}: geckyzz',
		'Dialogue: 0,0:00:58.00,0:01:00.00,credits-furigana,,0,0,0,fx,{\\pos(26,326)\\an5\\k1}てんしゃ', ''].join('\n') } }); });
	await page.reload();
	await page.getByRole('radio', { name: 'Film', exact: true }).check();
	await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
	const spoken = page.getByRole('combobox', { name: 'Japanese subtitles', exact: true });
	await expect(spoken.locator('option[value="t5"]')).toHaveText('#5 · Japanese · 0 lines · not a full dialogue track'); // its name, Japanese, is its language's
	await expect(spoken.locator('option[value="t5"]')).toBeDisabled();
	await expect(spoken.locator('option[value="t3"]')).toHaveText('#3 · English · Dialogue (geckyzz) · 1 lines');
	// Chosen anyway, as the spoken language's only plainly named track: it says what it holds, and Start waits for
	// another choice.
	await expect(spoken).toHaveValue('t5');
	const held = page.locator('details.analysis').first();
	await expect(held.locator('summary')).toHaveText('0 lines · not a full dialogue track');
	await expect(held).toHaveClass(/error/);
	await held.locator('summary').click();
	await expect(held.locator('li')).toHaveText(['credits · 2 · signs or karaoke', 'credits-furigana · 1 · readings']);
	const make = page.getByRole('button', { name: 'Make the learnsub' });
	await refusesMake(page);
	await spoken.selectOption('none');
	await expect(make).toBeEnabled();
	await expect(page.locator('details.analysis summary')).toHaveText(['1 lines · 0:01–0:02']);
});

const seriesContext = { id: 'series-context', kind: 'series', title: '薬屋のひとりごと', languages: ['ja'], seasons: [{ seasonNumber: 1, episodes: [{ entries: [{ minutes: 24 }] }] }] };
test('the series being added to shows its romanization and the viewer\'s translation beside its title', async ({ page }, testInfo) => {
 const metadata = { titles: [{ language: 'ja', native: true, text: 'コウペンちゃん', romanizations: [{ text: 'Kōpen-chan', language: 'ja-Latn', source: 'wikidata' }] }, { language: 'en', text: 'Koupen-chan English' }] };
 await page.addInitScript(series => { Object.assign(window, { series }); }, { ...seriesContext, title: 'コウペンちゃん', metadata });
 await page.goto(`${base}creation-test?series=series-context`);
 const line = page.locator('p').filter({ hasText: 'Adding to series:' });
 await expect(line).toContainText('コウペンちゃん · Kōpen-chan · Koupen-chan English');
 await expect(line.getByRole('link', { name: 'コウペンちゃん', exact: true })).toBeVisible();
 if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/adding-to-series.png` });
});
test('series entry point waits for file checks then selects the library series and parses only episode numbers', async ({ page }) => {
 await page.addInitScript(series => { Object.assign(window, { series, filename: 'S01E05-Covert Operations [DF40B67D].mkv', duration: 1380, delayProbe: true }); }, seriesContext);
 await page.goto(`${base}creation-test?series=series-context`);
 await expect(page.getByText(/Reading the file and checking/)).toBeVisible();
 await expect(page.getByText('Using a series already in the archive:', { exact: true })).toHaveCount(0);
 await expect.poll(() => page.evaluate(() => typeof (window as any).releaseProbe)).toBe('function');
 await page.evaluate(() => (window as any).releaseProbe());
 await expect(page.getByLabel('Series title', { exact: true })).toHaveValue('薬屋のひとりごと');
 await expect(page.getByLabel('Season', { exact: true })).toHaveValue('1');
 await expect(page.getByLabel('Episode', { exact: true })).toHaveValue('5');
 await expect(page.getByText('Using a series already in the archive:', { exact: true })).toBeVisible();
 await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeEnabled();
 expect(await page.evaluate(() => (window as any).calls)).toEqual([]);
 await page.getByRole('button', { name: 'Make the learnsub' }).click();
 await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args.identity)).toEqual({ title: '薬屋のひとりごと', kind: 'series', existingId: 'series-context', seasonNumber: 1, episodeNumber: 5 });
 await page.evaluate(() => (window as any).leave());
});
test('a title chosen in the archive (?work=) starts the form on it, with no search', async ({ page }) => {
 await page.addInitScript(() => { Object.assign(window, { series: { id: 'film-1', kind: 'movie', title: 'Moon', languages: ['ja'], metadata: { titles: [], years: [2009] }, entries: [], seasons: [] } }); });
 await page.goto(`${base}creation-test?work=film-1`);
 await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeVisible();
 await expect.poll(() => page.locator('input[type=text], input:not([type])').evaluateAll((all) => all.map((i) => (i as HTMLInputElement).value))).toContain('Moon'); // not 'Film', the file's name
 await page.getByRole('button', { name: 'Make the learnsub' }).click();
 await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args.identity)).toMatchObject({ title: 'Moon', kind: 'movie', existingId: 'film-1' });
 expect(await page.evaluate(() => (window as any).calls.some((c: any) => c.name === 'metadata:request'))).toBe(false);
 await page.evaluate(() => (window as any).leave());
});
test('?work= naming a series is not taken as a title to add to', async ({ page }) => {
 await page.addInitScript(series => { Object.assign(window, { series }); }, seriesContext);
 await page.goto(`${base}creation-test?work=series-context`);
 await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeVisible();
 expect(await page.locator('input[type=text], input:not([type])').evaluateAll((all) => all.map((i) => (i as HTMLInputElement).value))).not.toContain('薬屋のひとりごと');
});
test('suspicious runtimes require review before applying the series and unreadable video cannot bypass checks', async ({ page }) => {
 await page.addInitScript(series => { Object.assign(window, { series, filename: 'S01E05.mkv', duration: 7200 }); }, seriesContext);
 await page.goto(`${base}creation-test?series=series-context`);
 await refusesMake(page);
 await expect(page.getByText('Using a series already in the archive:', { exact: true })).toHaveCount(0);
 await page.getByRole('button', { name: 'Use this series anyway' }).click();
 await expect(page.getByText('Using a series already in the archive:', { exact: true })).toBeVisible();
 await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeEnabled();
 await page.addInitScript(() => { (window as any).noVideo = true; });
 await page.reload();
 await refusesMake(page);
 await expect(page.getByRole('button', { name: 'Use this series anyway' })).toHaveCount(0);
 await expect(page.getByText('Using a series already in the archive:', { exact: true })).toHaveCount(0);
});
test('missing episode numbering stays editable while the existing series remains selected', async ({ page }) => {
 await page.addInitScript(series => { Object.assign(window, { series, filename: 'Unrelated Name 2024 1080p.mkv', duration: 1380 }); }, seriesContext);
 await page.goto(`${base}creation-test?series=series-context`);
 await expect(page.getByText('Using a series already in the archive:', { exact: true })).toBeVisible();
 await expect(page.getByLabel('Episode', { exact: true })).toHaveValue('');
 await refusesMake(page);
 await page.getByLabel('Episode', { exact: true }).fill('6');
 await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeEnabled();
});

test('a work\'s original language takes its subtitles by default, and its dub is transcribed unless the viewer chooses otherwise', async ({ page }) => {
 const nudge = page.getByText('No spoken-language track was selected automatically');
 await page.addInitScript(series => { Object.assign(window, { series, filename: 'S01E05.mkv', duration: 1380,
  audioTracks: [{ number: 2, language: 'jpn', seconds: 1380, channels: 2 }, { number: 3, language: 'fra', seconds: 1380, channels: 2 }],
  subtitleTracks: [{ number: 4, codec: 'S_TEXT/ASS', language: 'ja' }, { number: 5, codec: 'S_TEXT/ASS', language: 'fr' }]
 }); }, { ...seriesContext, languages: ['ja'], metadata: { titles: [{ language: 'ja', native: true, text: '薬屋のひとりごと' }] } });
 await page.goto(`${base}creation-test?series=series-context`);
 await expect(page.getByLabel('Japanese subtitles', { exact: true })).toHaveValue('t4');
 const french = page.getByLabel('French subtitles', { exact: true });
 // The series' defaults come when the file has been read, and take the choice back if they come after it.
 await expect(async () => { await page.getByLabel('Audio', { exact: true }).selectOption('3'); await expect(french).toHaveValue('none', { timeout: 500 }); }).toPass();
 await expect(nudge).toHaveCount(0);
 const warning = page.getByText('These subtitles are probably a translation');
 await expect(warning).toHaveCount(0);
 await french.selectOption('t5');
 await expect(french).toHaveValue('t5');
 await expect(warning).toBeVisible();
 await page.getByLabel('Audio', { exact: true }).selectOption('2');
 await expect(page.getByLabel('Japanese subtitles', { exact: true })).toHaveValue('t4');
 await expect(warning).toHaveCount(0);
});

test('series language defaults wait for a slow library query and preserve subsequent edits', async ({ page }) => {
 await page.addInitScript(series => { Object.assign(window, { series: { ...series, languages: ['fr'] }, delaySeries: true, filename: 'S01E05.mkv', duration: 1380,
  audioTracks: [{ number: 2, language: 'jpn', seconds: 1380, channels: 2 }, { number: 3, language: 'fra', seconds: 1380, channels: 2 }],
  subtitleTracks: [{ number: 4, codec: 'S_TEXT/ASS', language: 'ja' }, { number: 5, codec: 'S_TEXT/ASS', language: 'fr' }]
 }); }, seriesContext);
 await page.goto(`${base}creation-test?series=series-context`);
 await expect.poll(() => page.evaluate(async () => (await import('/src/lib/picked.svelte.ts')).picked.fp)).toBeTruthy();
 await page.evaluate(() => (window as any).releaseSeries());
 await expect(page.getByLabel('Audio', { exact: true })).toHaveValue('3');
 await expect(page.getByLabel('French subtitles', { exact: true })).toHaveValue('none');
 await page.getByLabel('Audio', { exact: true }).selectOption('2');
 await page.evaluate(() => (window as any).releaseSeries());
 await expect(page.getByLabel('Audio', { exact: true })).toHaveValue('2');
});

test('Clannad partial English subtitles tagged jpn cannot be used as Japanese dialogue', async ({page}) => {
 await page.addInitScript(()=>{ Object.assign(window, {filename:'[Judas] Clannad - S01E01.mkv', subtitleTracks:[
  {number:4,codec:'S_TEXT/ASS',language:'eng',name:'English [Full]',isDefault:false,isForced:false},
  {number:5,codec:'S_TEXT/ASS',language:'jpn',name:'English [Signs/Songs]',isDefault:false,isForced:false}
 ]}); });
 await page.reload();
 const native=page.getByLabel('Japanese subtitles',{exact:true});
 await expect(native).toHaveValue('none');
 await expect(native.locator('option[value=t5]')).toBeDisabled();
 await expect(page.getByLabel('Translation subtitles',{exact:true})).toHaveValue('t4');
 await expect(page.getByText(/No spoken-language track was selected automatically/)).toBeVisible();
});

test.describe('a dual-audio file known for one track', () => {
 type Page = import('@playwright/test').Page;
 const row = (no: number, track: number | null) => ({ entry: { _id: `entry-${no}`, no, title: 'Film', words: 1000, lang: 'ja' }, audioTrack: track });
 const known = (track: number | null) => [row(7, track)];
 const tracks = (...languages: string[]) => languages.map((language, i) => ({ number: i + 1, language, channels: 2, seconds: 600 }));
 const dual = (rows: unknown, audioTracks = tracks('jpn', 'fra')) => async ({ page }: { page: Page }) => {
  await page.addInitScript(([rows, audioTracks]) => { Object.assign(window, { fileRows: rows, audioTracks }); }, [rows, audioTracks]);
  await page.reload();
 };
 const withSubtitles = (page: Page) => page.addInitScript(() => { Object.assign(window, { filename: 'Film.2001.mkv', subtitleTracks: [
  { number: 4, codec: 'S_TEXT/ASS', language: 'jpn', name: 'Japanese', isDefault: true, isForced: false },
  { number: 5, codec: 'S_TEXT/ASS', language: 'fra', name: 'Français', isDefault: false, isForced: false }
 ] }); });
 const spoken = (page: Page) => page.getByRole('combobox', { name: 'Spoken language', exact: true });
 const newForm = (page: Page) => page.getByRole('heading', { name: 'Not in the archive yet' });
 const trackForm = (page: Page) => page.getByRole('heading', { name: 'Not in the archive for this audio track yet' });
 const audio = (page: import('@playwright/test').Page) => page.getByRole('combobox', { name: 'Audio', exact: true });
 const watch = (page: import('@playwright/test').Page) => page.getByRole('link', { name: 'Watch it' });
 const form = (page: import('@playwright/test').Page) => page.locator('form').getByRole('button', { name: 'Make the learnsub' });

 test('shows Found on that track and the Make form on the other, saying the file is known for another track, and keeps what the form holds', async ({ page }) => {
  await dual(known(1))({ page });
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible();
  await expect(audio(page)).toHaveValue('1');
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=7');
  await expect(form(page)).toHaveCount(0);
  await audio(page).selectOption('2');
  await expect(page.getByRole('heading', { name: 'Not in the archive for this audio track yet' })).toBeVisible();
  await expect(page.getByText('This file has a learnsub for another of its audio tracks. We can make one for this one now, and it will be kept for everyone after you.')).toBeVisible();
  await expect(watch(page)).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Film title', exact: true }).fill('My own title');
  await audio(page).selectOption('1');
  await expect(watch(page)).toBeVisible();
  await expect(form(page)).toHaveCount(0);
  await audio(page).selectOption('2');
  await expect(page.getByRole('textbox', { name: 'Film title', exact: true })).toHaveValue('My own title');
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  await expect(form(page)).toBeEnabled();
  await page.evaluate(() => { (window as any).failReference = true; });
  await form(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args)).toMatchObject({ audioTrack: 2, lang: 'fr' });
 });
 const makeAnother = (page: Page) => page.getByRole('button', { name: 'Make another version' });
 const creates = (page: Page) => page.evaluate(() => (window as any).calls.filter((c: any) => c.name === 'jobs:create').map((c: any) => c.args));

 test('Found offers making another from the file, with the language and track locked to the family, and Start sends the entry', async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { fileAccess: { status: 'exact', audioTrack: 1, subtitleOffsetSeconds: 1.5 } }); });
  await dual(known(1))({ page });
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible();
  await makeAnother(page).click();
  await page.getByRole('checkbox', { name: 'Redo speech timing' }).check();
  await expect(form(page)).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible(); // not "Not in the archive yet"
  await expect(page.getByRole('link', { name: /Film/ })).toHaveAttribute('href', '/entry/7');
  await expect(spoken(page)).toBeDisabled();
  await expect(spoken(page)).toHaveValue('ja');
  await expect(audio(page)).toBeDisabled();
  await expect(audio(page)).toHaveValue('1');
  await expect(page.getByRole('textbox', { name: 'Film title', exact: true })).toHaveCount(0);
  await form(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
  const [args] = await creates(page);
  expect(args).toMatchObject({ entryId: 'entry-7', anchorOffsetSeconds: 1.5, lang: 'ja', audioTrack: 1, title: 'Film', target: 'en' });
  expect(args).not.toHaveProperty('identity');
  const calls = await page.evaluate(() => (window as any).calls);
  expect(calls.some((c: any) => c.name === 'metadata:request')).toBe(false);
  const access = calls.find((c: any) => c.name === 'compatibility:fileAccess');
  expect(access.args).toMatchObject({ entryId: 'entry-7' });
  expect(calls.find((c: any) => c.name === 'jobs:start').args.key).toBe(args.key);
 });

 test.describe('for a Taiwan reader', () => {
  test.use({ locale: 'zh-TW' });
  test('another version is glossed in Taiwan\'s words as a new film is, said on the form and sent with the entry', async ({ page }) => {
   await page.addInitScript(() => { Object.assign(window, { fileAccess: { status: 'exact', audioTrack: 1, subtitleOffsetSeconds: 0 } }); });
   await dual(known(1))({ page });
   await makeAnother(page).click();
   await page.getByRole('checkbox', { name: 'Redo speech timing' }).check();
   const { gloss } = await glossNames(page, 'zh', 'TW');
   await expect(page.getByLabel('Gloss', { exact: true })).toHaveValue('zh-TW');
   await expect(page.getByLabel('Gloss', { exact: true }).locator('option:checked')).toHaveText(gloss);
   await form(page).click();
   await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
   expect((await creates(page))[0]).toMatchObject({ entryId: 'entry-7', target: 'zh', targetRegion: 'TW' });
  });
 });

 test('an exact file with no offset sends 0, and asks for no reference', async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { fileAccess: { status: 'exact', audioTrack: 1, subtitleOffsetSeconds: 0 } }); });
  await dual(known(1))({ page });
  await makeAnother(page).click();
  await page.getByRole('checkbox', { name: 'Redo speech timing' }).check();
  await form(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
  expect((await creates(page))[0].anchorOffsetSeconds).toBe(0);
  expect(await page.evaluate(() => (window as any).referenceStarted)).toBeUndefined();
 });

 const additions = (page: Page) => page.evaluate(() => (window as any).calls.filter((c: any) => c.name === 'jobs:addTranslation').map((c: any) => c.args));
 // Two versions: the newer, better one already has an English gloss.
 const versions = { sources: [
  { _id: 'source-new', kind: 'subtitles', level: 2, createdAt: 2, mine: false, making: false, translations: [{ _id: 'g', kind: 'gloss', language: 'en' }] },
  { _id: 'source-old', kind: 'transcript', level: 1, createdAt: 1, mine: false, making: false, translations: [] }] };

 test('making another adds to a version without timing the speech again, unless asked: a gloss alone is admitted at once', async ({ page }) => {
  await page.addInitScript((layers) => { Object.assign(window, { layers }); }, versions);
  await dual(known(1))({ page });
  await makeAnother(page).click();
  const redo = page.getByRole('checkbox', { name: 'Redo speech timing' });
  await expect(redo).not.toBeChecked();
  await expect(page.getByLabel('Japanese subtitles', { exact: true })).toHaveCount(0); // the version's spoken text is used
  // The first in the order that lacks the gloss chosen, which can be changed.
  const version = page.getByRole('combobox', { name: 'Matched entry' });
  await expect(version).toHaveValue('source-old');
  // Asked, the form is a new version's again.
  await redo.check();
  await expect(page.getByLabel('Japanese subtitles', { exact: true })).toBeVisible();
  await expect(version).toHaveCount(0);
  await redo.uncheck();
  await version.selectOption('source-new');
  await expect(page.getByText('This learnsub already has a gloss in that language.')).toBeVisible();
  await refusesMake(page);
  await version.selectOption('source-old');
  await form(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/added-job');
  expect(await additions(page)).toEqual([{ sourceId: 'source-old', fp: expect.any(String), size: expect.any(Number), key: 'b'.repeat(64), srcChars: 10, target: 'en', upTo: 0 }]);
  expect(await page.evaluate(() => (window as any).opened)).toEqual(['source-old', 'source-new', 'source-old']);
  expect(await creates(page)).toEqual([]);
  expect(await page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'economy:offer').args))
   .toMatchObject({ addition: true, hasSrcSubs: false, hasTrSubs: false, srcChars: 10, gloss: true });
  expect(await page.evaluate(() => (window as any).calls.some((c: any) => c.name === 'jobs:start' || c.name === 'jobs:uploadUrl'))).toBe(false);
 });

 test('subtitles from the file are added with the gloss in one job, uploaded and started', async ({ page }) => {
  await page.addInitScript((layers) => { Object.assign(window, { layers, filename: 'Film.2001.mkv', subtitleTracks: [
   { number: 4, codec: 'S_TEXT/ASS', language: 'jpn', name: 'Japanese', isDefault: true, isForced: false },
   { number: 5, codec: 'S_TEXT/ASS', language: 'deu', name: 'Deutsch', isDefault: false, isForced: false }] }); }, versions);
  await dual(known(1))({ page });
  await makeAnother(page).click();
  await page.getByLabel('Translation subtitles', { exact: true }).selectOption('t5');
  await expect(page.getByRole('combobox', { name: 'Matched entry' })).toHaveValue('source-old');
  await form(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/added-job');
  expect(await additions(page)).toEqual([expect.objectContaining({ sourceId: 'source-old', target: 'en', trLanguage: 'de', trChars: expect.any(Number), srcChars: 10 })]);
  expect((await additions(page))[0]).not.toHaveProperty('kind');
  const calls = await page.evaluate(() => (window as any).calls);
  expect(calls.filter((c: any) => c.name === 'jobs:uploadUrl').map((c: any) => c.args.role)).toEqual(['tr_subs']);
  expect(calls.find((c: any) => c.name === 'jobs:start').args).toEqual({ jobId: 'added-job', key: 'b'.repeat(64), upTo: 0 });
  // Without a gloss, the subtitles alone.
  await page.evaluate(() => { (window as any).calls = []; (window as any).destination = undefined; });
  await page.reload();
  await makeAnother(page).click();
  await page.getByLabel('Translation subtitles', { exact: true }).selectOption('t5');
  await page.getByLabel('Gloss', { exact: true }).selectOption('');
  await form(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/added-job');
  expect(await additions(page)).toEqual([expect.objectContaining({ target: 'de', kind: 'subtitles' })]);
  expect((await additions(page))[0]).not.toHaveProperty('trLanguage');
 });

 test('a version the file doesn\'t open is said, and nothing is made', async ({ page }) => {
  await page.addInitScript((layers) => { Object.assign(window, { layers, openFails: 'This copy of the film isn’t the one this learnsub was made from.' }); }, versions);
  await dual(known(1))({ page });
  await makeAnother(page).click();
  await expect(page.getByText('This copy of the film isn’t the one this learnsub was made from.')).toBeVisible();
  await refusesMake(page);
  expect(await additions(page)).toEqual([]);
 });

 test('making another can be left for Found, and a track with no row offers the ordinary form', async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { failReference: true }); }); // the ordinary form's reference, which would take time
  await dual(known(1))({ page });
  await makeAnother(page).click();
  await expect(form(page)).toBeVisible();
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click();
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=7');
  await expect(form(page)).toHaveCount(0);
  await expect(audio(page)).toBeEnabled();
  await audio(page).selectOption('2');
  await expect(page.getByRole('heading', { name: 'Not in the archive for this audio track yet' })).toBeVisible();
  await expect(spoken(page)).toBeEnabled();
  await expect(page.getByRole('textbox', { name: 'Film title', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'Film', exact: true }).check();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  await form(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
  const [args] = await creates(page);
  expect(args).not.toHaveProperty('entryId');
  expect(args).not.toHaveProperty('anchorOffsetSeconds');
  expect(args).toHaveProperty('identity');
 });

 test('what was picked for another track survives a visit to make another', async ({ page }) => {
  await dual(known(1))({ page });
  await audio(page).selectOption('2');
  await page.getByRole('textbox', { name: 'Film title', exact: true }).fill('My own title');
  await audio(page).selectOption('1');
  await makeAnother(page).click();
  await expect(page.getByRole('textbox', { name: 'Film title', exact: true })).toBeHidden();
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click();
  await audio(page).selectOption('2');
  await expect(page.getByRole('textbox', { name: 'Film title', exact: true })).toHaveValue('My own title');
 });

 const notMine = (page: Page) => page.getByRole('button', { name: 'This doesn\'t match my video: make a separate learnsub' });
 const copyRow = (no: number, track: number) => ({ ...row(no, track), compatible: true });

 test('Found\'s button says another version, and an exact file can\'t say it isn\'t its video', async ({ page }) => {
  await dual(known(1))({ page });
  await expect(makeAnother(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make the learnsub' })).toHaveCount(0);
  await expect(notMine(page)).toHaveCount(0);
 });

 test('a compatible copy\'s Found leads to an ordinary new family, said to be separate, with no check and no way back to the match', async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { filename: 'Film.2001.mp4', playable: 'work-1', compatStatus: { retention: true, automaticReuse: true },
   matchCandidates: [{ entryId: 'entry-7', no: 7, title: 'Film', lang: 'ja', registered: true, windows: [{ start: 0, duration: 30 }] }], failReference: true }); });
  await dual([copyRow(7, 1)])({ page });
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible();
  await expect(makeAnother(page)).toBeVisible();
  await notMine(page).click();
  await expect(newForm(page)).toBeVisible();
  await expect(page.getByText('We can make a separate learnsub for your copy now, and it will be kept for everyone after you.')).toBeVisible();
  await expect(page.getByText(/Nobody has made a learnsub for this file yet/)).toHaveCount(0);
  await expect(watch(page)).toHaveCount(0);
  // The identity picker a new file has, the track unchanged and open to change.
  await expect(page.getByRole('textbox', { name: 'Film title', exact: true })).toHaveValue('Film');
  await expect(audio(page)).toHaveValue('1');
  await expect(audio(page)).toBeEnabled();
  await expect(spoken(page)).toBeEnabled();
  await audio(page).selectOption('2');
  await audio(page).selectOption('1');
  await expect(newForm(page)).toBeVisible();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  await expect(form(page)).toBeEnabled();
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => (window as any).checks ?? [])).toEqual([]);
  expect(await page.evaluate(() => (window as any).destination)).toBeUndefined();
  await form(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
  const [args] = await creates(page);
  expect(args).not.toHaveProperty('entryId');
  expect(args).toMatchObject({ audioTrack: 1, lang: 'ja', identity: { title: 'Film', unverified: true } });
 });

 test('that choice can be cancelled, and is only for this file', async ({ page }) => {
  await dual([copyRow(7, 1)])({ page });
  await notMine(page).click();
  await expect(newForm(page)).toBeVisible();
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click();
  await expect(makeAnother(page)).toBeVisible();
  await notMine(page).click();
  await expect(newForm(page)).toBeVisible();
  await page.evaluate(() => { const { picked } = window as any; picked.file = new File(['fixture movie'], 'Film.2001.mp4', { type: 'video/mp4' }); });
  await expect(makeAnother(page)).toBeVisible();
  await expect(page.locator('form').getByRole('button', { name: 'Make the learnsub' })).toHaveCount(0);
 });

 test('an exact row for the track still shows Found after the compatible ones are set aside', async ({ page }) => {
  await dual([copyRow(8, 1), row(7, 1)])({ page });
  await expect(page.getByRole('link', { name: /Film/ }).first()).toHaveAttribute('href', '/entry/8');
  await notMine(page).click();
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=7');
  await expect(notMine(page)).toHaveCount(0);
 });

 test('after its own job, the file\'s Found opens the new entry, not the old copy\'s', async ({ page }) => {
  await dual([row(9, 1), copyRow(7, 1)])({ page });
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=9');
  await expect(notMine(page)).toHaveCount(0);
 });

 test('a file whose audio can\'t be read isn\'t offered making another', async ({ page }) => {
  await dual(known(1), [])({ page });
  await expect(watch(page)).toBeVisible();
  await expect(makeAnother(page)).toHaveCount(0);
 });

 test('opens on a track it is known for rather than the default, with no search for a form it never showed', async ({ page }) => {
  await dual(known(2))({ page });
  await expect(watch(page)).toBeVisible();
  await expect(audio(page)).toHaveValue('2');
  await expect(spoken(page)).toHaveValue('fr');
  expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.name === 'metadata:request'))).toEqual([]);
 });
 test('a track chosen on Found moves the language and leaves a possible dub to be transcribed, and Found returns with its own', async ({ page }) => {
  await withSubtitles(page);
  await dual(known(1))({ page });
  await expect(spoken(page)).toHaveValue('ja');
  await audio(page).selectOption('2');
  await expect(trackForm(page)).toBeVisible();
  await expect(spoken(page)).toHaveValue('fr');
  await expect(page.getByRole('combobox', { name: 'French subtitles', exact: true })).toHaveValue('none');
  await audio(page).selectOption('1');
  await expect(watch(page)).toBeVisible();
  await expect(spoken(page)).toHaveValue('ja');
 });
 test('a track chosen on the form moves the language, with no spoken subtitles chosen while either track could be a dub', async ({ page }) => {
  await withSubtitles(page);
  await dual([])({ page });
  await expect(audio(page)).toHaveValue('1');
  await expect(page.getByRole('combobox', { name: 'Japanese subtitles', exact: true })).toHaveValue('none');
  await audio(page).selectOption('2');
  await expect(spoken(page)).toHaveValue('fr');
  await expect(page.getByRole('combobox', { name: 'French subtitles', exact: true })).toHaveValue('none');
 });
 test('a language chosen on Found moves to its track and the form, and back to Found', async ({ page }) => {
  await dual(known(1))({ page });
  await spoken(page).selectOption('fr');
  await expect(trackForm(page)).toBeVisible();
  await expect(audio(page)).toHaveValue('2');
  await spoken(page).selectOption('ja');
  await expect(watch(page)).toBeVisible();
  await expect(audio(page)).toHaveValue('1');
 });
 test('a language chosen on the form moves to its track', async ({ page }) => {
  await dual([])({ page });
  await spoken(page).selectOption('fr');
  await expect(audio(page)).toHaveValue('2');
 });
 test('a language with no track of its own keeps the track, on Found and on the form', async ({ page }) => {
  await dual(known(2))({ page });
  await spoken(page).selectOption('de');
  await expect(audio(page)).toHaveValue('2');
  await expect(watch(page)).toBeVisible();
  await dual([])({ page });
  await audio(page).selectOption('2');
  await spoken(page).selectOption('de');
  await expect(audio(page)).toHaveValue('2');
  await expect(page.getByRole('combobox', { name: 'German subtitles', exact: true })).toBeVisible();
 });
 test('a track untagged, or tagged with a language that isn\'t spoken here, leaves the language', async ({ page }) => {
  await dual([], tracks('jpn', 'und', 'OUTSIDE'))({ page });
  await expect(spoken(page)).toHaveValue('ja');
  await audio(page).selectOption('2');
  await expect(spoken(page)).toHaveValue('ja');
  await audio(page).selectOption('3');
  await expect(spoken(page)).toHaveValue('ja');
  await expect(audio(page)).toHaveValue('3');
 });
 test('a viewer learning English with a file known for Japanese opens with language and track agreeing', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('learning-language', 'en'));
  await dual(known(1), tracks('jpn', 'eng'))({ page });
  await expect(watch(page)).toBeVisible();
  await expect(audio(page)).toHaveValue('1');
  await expect(spoken(page)).toHaveValue('ja');
 });
 test('a file known for both tracks shows each track\'s own entry', async ({ page }) => {
  await dual([row(8, 2), row(7, 1)])({ page });
  await expect(audio(page)).toHaveValue('1');
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=7');
  await audio(page).selectOption('2');
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=8');
  await expect(spoken(page)).toHaveValue('fr');
  await spoken(page).selectOption('ja');
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=7');
 });
 test('?entry= opens Found on that family\'s track, and is taken off the address', async ({ page }) => {
  await page.addInitScript(([rows, audioTracks]) => { Object.assign(window, { fileRows: rows, audioTracks }); }, [[row(8, 2), row(7, 1)], tracks('jpn', 'fra')] as const);
  await page.goto(`${base}creation-test?entry=8`);
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=8');
  await expect(audio(page)).toHaveValue('2');
  await expect(spoken(page)).toHaveValue('fr'); // the language follows the track, as when it is chosen by hand
  expect(new URL(await page.evaluate(() => location.href)).searchParams.has('entry')).toBe(false);
 });
 test('?entry= for a family the file isn\'t known for, or whose track can\'t be read, changes nothing', async ({ page }) => {
  await page.addInitScript(([rows, audioTracks]) => { Object.assign(window, { fileRows: rows, audioTracks }); }, [[row(8, 2), row(7, 1)], tracks('jpn', 'fra')] as const);
  await page.goto(`${base}creation-test?entry=9999`);
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=7');
  await expect(audio(page)).toHaveValue('1');
  await page.addInitScript(([rows]) => { Object.assign(window, { fileRows: rows }); }, [[row(8, 3), row(7, 1)]] as const); // no track 3 in the file
  await page.goto(`${base}creation-test?entry=8`);
  await expect(watch(page)).toHaveAttribute('href', '/watch?entry=7');
  await expect(audio(page)).toHaveValue('1');
 });
 test('?make= starts on its family\'s track too, so the form opens for a file known for another track first', async ({ page }) => {
  await withSubtitles(page);
  const japanese = { ...row(7, 2), entry: { ...row(7, 2).entry, media: { titles: [{ language: 'ja', native: true, text: 'フィルム' }] } } };
  await page.addInitScript(([rows, audioTracks]) => { Object.assign(window, { fileRows: rows, audioTracks,
   layers: { sources: [{ _id: 'source-t', kind: 'transcript', createdAt: 0, level: 2, mine: false, translations: [], making: false }] } }); }, [[row(8, 1), japanese], tracks('fra', 'jpn')] as const);
  await page.goto(`${base}creation-test?make=7`);
  await expect(form(page)).toBeVisible();
  await expect(audio(page)).toHaveValue('2');
  await expect(page.getByRole('combobox', { name: 'Japanese subtitles', exact: true })).toHaveValue('t4');
 });
 test('a series file known for another track than the series\' language opens on that track', async ({ page }) => {
  await page.addInitScript(series => { Object.assign(window, { series, delaySeries: true, filename: 'S01E05.mkv', duration: 1380 }); }, seriesContext);
  await page.addInitScript(rows => { Object.assign(window, { fileRows: rows, audioTracks: [{ number: 1, language: 'jpn', channels: 2, seconds: 1380 }, { number: 2, language: 'eng', channels: 2, seconds: 1380 }] }); }, known(2));
  await page.goto(`${base}creation-test?series=series-context`);
  await expect.poll(() => page.evaluate(async () => (await import('/src/lib/picked.svelte.ts')).picked.fp)).toBeTruthy();
  await page.evaluate(() => (window as any).releaseSeries());
  await expect(watch(page)).toBeVisible();
  await expect(audio(page)).toHaveValue('2');
 });
 test('a row with no track counts for every track', async ({ page }) => {
  await dual(known(null))({ page });
  await expect(watch(page)).toBeVisible();
  await audio(page).selectOption('2');
  await expect(watch(page)).toBeVisible();
  await expect(form(page)).toHaveCount(0);
 });
 test('a file whose audio can\'t be read still opens on Found, with no track to choose', async ({ page }) => {
  await page.addInitScript(rows => { Object.assign(window, { fileRows: rows, audioTracks: [] }); }, known(1));
  await page.reload();
  await expect(watch(page)).toBeVisible();
  await expect(audio(page)).toHaveCount(0);
  await expect(page.getByText("This browser can't read the audio in this file.")).toHaveCount(0);
 });
});

test.describe('a found file whose subtitles would make a better version', () => {
 type Page = import('@playwright/test').Page;
 const TRANSCRIPT = { _id: 'source-t', kind: 'transcript', createdAt: new Date(2026, 9, 2, 12).getTime(), level: 2, mine: false, translations: [], making: false };
 const SUPPLIED = { ...TRANSCRIPT, _id: 'source-s', kind: 'subtitles', createdAt: new Date(2026, 9, 20, 12).getTime(), level: 3 };
 const JAPANESE = { number: 3, codec: 'S_TEXT/UTF8', language: 'jpn', name: 'Japanese', isDefault: false, isForced: false };
 /** A Japanese film with one audio track, known as entry 7, its family's versions `sources`, its text tracks `tracks`. */
 const arrive = async (page: Page, o: { sources?: unknown[]; tracks?: unknown[]; unreadable?: boolean; query?: string; entry?: object; audio?: string; texts?: Record<number, string> } = {}) => {
  await page.addInitScript((o) => {
   Object.assign(window, { filename: 'Film.2001.mkv', audioTracks: [{ number: 1, language: o.audio, channels: 2, seconds: 600 }], subtitleTracks: o.tracks, subtitleTexts: o.texts,
    unreadableTracks: o.unreadable, layers: { sources: o.sources }, fileRows: [{ entry: { _id: 'entry-7', no: 7, title: 'Film', words: 1000, lang: 'ja', ...o.entry }, audioTrack: 1 }] });
  }, { sources: o.sources ?? [TRANSCRIPT], tracks: o.tracks ?? [JAPANESE], unreadable: o.unreadable ?? false, entry: o.entry ?? {}, audio: o.audio ?? 'jpn', texts: o.texts });
  await page.goto(`${base}creation-test${o.query ?? ''}`);
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible();
 };
 const notice = (page: Page) => page.getByText('This learnsub was produced from audio transcription, which can be inaccurate. There are Japanese subtitles present, which we could use to make a better learnsub.');
 const makeFromSubtitles = (page: Page) => page.getByRole('button', { name: 'Make a version from the subtitles' });
 const spokenSubtitles = (page: Page) => page.getByRole('combobox', { name: 'Japanese subtitles', exact: true });
 const form = (page: Page) => page.locator('form').getByRole('button', { name: 'Make the learnsub' });
 const makeAnother = (page: Page) => page.getByRole('button', { name: 'Make another version' });
 const SDH = { ...JAPANESE, number: 4, name: 'Japanese SDH' };
 /** What the file can add a version from, in the order listed: `t<track number>`, `file`. */
 const rows = (page: Page) => page.locator('.version-rows [data-row]');
 const rowIds = (page: Page) => rows(page).evaluateAll((all) => all.map((e) => e.getAttribute('data-row')));
 const row = (page: Page, id: string) => page.locator(`.version-rows [data-row="${id}"]`);

 test('a family with only a transcript, and a file with a plainly labelled Japanese track: the notice above the buttons, its track the filled row, which opens the form with that track', async ({ page }) => {
  await arrive(page);
  await expect(notice(page)).toBeVisible();
  await expect(page.locator('.better-version [data-level]')).toHaveAttribute('data-level', '3');
  // Above the buttons that were there, all still there.
  const above = await page.evaluate(() => { const box = document.querySelector('.better-version')!, watch = [...document.querySelectorAll('a')].find((a) => a.textContent?.includes('Watch it'))!;
   return !!(box.compareDocumentPosition(watch) & Node.DOCUMENT_POSITION_FOLLOWING); });
  expect(above).toBe(true);
  await expect(page.getByRole('link', { name: 'Watch it' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to entry' })).toHaveAttribute('href', '/entry/7'); // a recording with no title yet has only its entry's page
  await expect(page.getByRole('button', { name: 'Choose another file' })).toHaveCount(0);
  await expect(page.locator('dt', { hasText: 'Matched entry' })).toHaveCount(0);
  // The notice's sentence heads the rows, and the track's row is its button, the one filled: Watch it is drawn as the
  // others are, and Make another version, which opens the same form, is left out.
  await expect(makeFromSubtitles(page)).toHaveCount(0);
  await expect(page.locator('.better-version .version-rows')).toHaveCount(1);
  expect(await rowIds(page)).toEqual(['t3', 'file']);
  await expect(row(page, 't3')).toHaveText('#3 · Japanese'); // its name, Japanese, is its language's
  await expect(row(page, 't3')).not.toHaveClass(/\balt\b/);
  await expect(page.locator('.version-rows [data-level]')).toHaveCount(0); // no mark on what isn't made yet
  await expect(page.getByRole('link', { name: 'Watch it' })).toHaveClass(/\balt\b/);
  await expect(makeAnother(page)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('better-version-seen:entry-7'))).not.toBeNull(); // /watch needn't say it again
  if (process.env.SHOT_DIR) { // with the site's styles, in its page frame, which this harness otherwise leaves out
   await page.addScriptTag({ type: 'module', content: "import '/src/app.css';" });
   await page.evaluate(() => document.querySelector('#app')!.classList.add('wrap'));
   await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).display)).toBe('flex');
  }
  if (process.env.SHOT_DIR) for (const width of [1280, 375]) for (const colorScheme of ['light', 'dark'] as const) {
   await page.setViewportSize({ width, height: 800 });
   await page.emulateMedia({ colorScheme });
   expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
   await page.screenshot({ path: `${process.env.SHOT_DIR}/found-${width}-${colorScheme}.png`, fullPage: true });
  }
  await row(page, 't3').click();
  await expect(form(page)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible(); // making another version, in the family
  await expect(spokenSubtitles(page)).toHaveValue('t3');
 });

 test('every full track in the language has a row, the default filled, and each opens the form on its own track', async ({ page }) => {
  await arrive(page, { tracks: [SDH, JAPANESE, { ...JAPANESE, number: 5, name: 'Signs', isForced: true }, { ...JAPANESE, number: 6, language: 'eng', name: 'English' }] });
  expect(await rowIds(page)).toEqual(['t3', 't4', 'file']);
  await expect(row(page, 't3')).not.toHaveClass(/\balt\b/);
  await expect(row(page, 't4')).toHaveClass(/\balt\b/);
  await row(page, 't4').click();
  await expect(form(page)).toBeVisible();
  await expect(spokenSubtitles(page)).toHaveValue('t4');
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click();
  await expect(form(page)).toHaveCount(0);
  expect(await rowIds(page)).toEqual(['t3', 't4', 'file']);
  await row(page, 't3').click();
  await expect(spokenSubtitles(page)).toHaveValue('t3'); // its own track, not the one opened before
 });

 test('a file with no track to make a version from still offers a subtitle file, beside the plain button', async ({ page }) => {
  await arrive(page, { tracks: [] });
  await expect(notice(page)).toHaveCount(0);
  expect(await rowIds(page)).toEqual(['file']);
  await expect(page.locator('dt', { hasText: 'Japanese subtitles' })).toBeVisible();
  await expect(makeAnother(page)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Watch it' })).not.toHaveClass(/\balt\b/);
  if (process.env.SHOT_DIR) {
   await page.addScriptTag({ type: 'module', content: "import '/src/app.css';" });
   await page.evaluate(() => document.querySelector('#app')!.classList.add('wrap'));
   await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).display)).toBe('flex');
   for (const width of [1280, 375]) for (const colorScheme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `${process.env.SHOT_DIR}/found-file-only-${width}-${colorScheme}.png`, fullPage: true });
   }
  }
  await row(page, 'file').locator('input[type=file]').setInputFiles({ name: 'Film.ja.srt', mimeType: 'application/x-subrip', buffer: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nこんにちは\n\n2\n00:00:03,000 --> 00:00:04,000\nさようなら\n') });
  await expect(form(page)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible(); // in the family
  await expect(page.locator('form')).toContainText('Film.ja.srt');
  await expect(spokenSubtitles(page)).toHaveCount(0); // the file stands where the selector was
 });

 test('a row\'s choice is left behind with its form: the plain button then opens the form on its defaults', async ({ page }) => {
  await arrive(page, { tracks: [] });
  await row(page, 'file').locator('input[type=file]').setInputFiles({ name: 'Film.ja.srt', mimeType: 'application/x-subrip', buffer: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nこんにちは\n') });
  await expect(page.locator('form')).toContainText('Film.ja.srt');
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click();
  await makeAnother(page).click();
  await expect(form(page)).toBeVisible();
  await expect(spokenSubtitles(page)).toHaveCount(0); // adding to a version, unless asked to time it again
  await page.getByRole('checkbox', { name: 'Redo speech timing' }).check();
  await expect(spokenSubtitles(page)).toHaveValue('none'); // not the file dropped on the row before
  await expect(page.locator('form')).not.toContainText('Film.ja.srt');
 });

 test('a row opens the form on its own track even once that track is known to have no dialogue, and starts no job', async ({ page }) => {
  await arrive(page, { tracks: [JAPANESE, SDH], texts: { 4: ['[Script Info]', 'PlayResY: 360', '', '[V4+ Styles]', 'Style: credits', '', '[Events]',
   'Dialogue: 0,0:00:58.00,0:01:00.00,credits,,0,0,0,fx,{\\pos(26,336)\\an5\\k1}転写', ''].join('\n') } });
  await row(page, 't4').click(); // the form reads the tracks: 4 has no dialogue
  await expect(page.locator('details.analysis summary').first()).toHaveText('0 lines · not a full dialogue track');
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click();
  await row(page, 't3').click();
  await expect(spokenSubtitles(page)).toHaveValue('t3');
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click();
  await row(page, 't4').click();
  await expect(spokenSubtitles(page)).toHaveValue('t4'); // the row pressed, not the track opened before
  await refusesMake(page);
 });

 test('a video dropped on the file row is not taken as subtitles', async ({ page }) => {
  await arrive(page, { tracks: [] });
  await row(page, 'file').locator('input[type=file]').setInputFiles({ name: 'Film.2001.mkv', mimeType: 'video/x-matroska', buffer: Buffer.from('not subtitles') });
  await page.waitForTimeout(150);
  await expect(form(page)).toHaveCount(0);
  expect(await rowIds(page)).toEqual(['file']);
 });

 /** What a title page leaves in the store on its way here: the recording, and the spoken text chosen for it. */
 const carried = (page: Page) => page.evaluate(() => (window as any).picked.making);
 test('a choice carried from a title page opens the form on it, once', async ({ page }) => {
  await page.addInitScript(() => { (window as any).makingIntent = (file: File) => ({ no: 7, file, spoken: { track: 4 } }); });
  await arrive(page, { tracks: [JAPANESE, SDH] });
  await expect(form(page)).toBeVisible();
  await expect(spokenSubtitles(page)).toHaveValue('t4');
  expect(await carried(page)).toBeNull();
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click(); // to this page's Found, and no further
  await expect(form(page)).toHaveCount(0);
  expect(await rowIds(page)).toEqual(['t3', 't4', 'file']);
  await page.waitForTimeout(150);
  await expect(form(page)).toHaveCount(0);
 });
 test('a subtitle file carried from a title page is the form\'s spoken text', async ({ page }) => {
  await page.addInitScript(() => { (window as any).makingIntent = (file: File) => ({ no: 7, file, spoken: { file: new File(['1\n00:00:01,000 --> 00:00:02,000\nこんにちは\n'], 'Film.ja.srt') } }); });
  await arrive(page, { tracks: [] });
  await expect(form(page)).toBeVisible();
  await expect(page.locator('form')).toContainText('Film.ja.srt');
 });
 test('a recording carried with nothing chosen opens the form on its defaults', async ({ page }) => {
  await page.addInitScript(() => { (window as any).makingIntent = (file: File) => ({ no: 7, file }); });
  await arrive(page, { tracks: [] });
  await expect(form(page)).toBeVisible();
  await page.getByRole('checkbox', { name: 'Redo speech timing' }).check();
  await expect(spokenSubtitles(page)).toHaveValue('none');
 });
 test('a choice carried for another video than the one held opens nothing', async ({ page }) => {
  await page.addInitScript(() => { (window as any).makingIntent = () => ({ no: 7, file: new File(['another film'], 'Other.mkv'), spoken: { track: 4 } }); });
  await arrive(page, { tracks: [JAPANESE, SDH] });
  expect(await rowIds(page)).toEqual(['t3', 't4', 'file']);
  await page.waitForTimeout(150);
  await expect(form(page)).toHaveCount(0);
  expect(await carried(page)).toBeNull();
 });
 test('a choice carried for another recording opens nothing, and is not kept for a later file', async ({ page }) => {
  await page.addInitScript(() => { (window as any).makingIntent = (file: File) => ({ no: 8, file, spoken: { track: 3 } }); });
  await arrive(page);
  await expect(notice(page)).toBeVisible();
  await page.waitForTimeout(150);
  await expect(form(page)).toHaveCount(0);
  expect(await carried(page)).toBeNull();
  await page.evaluate(() => { (window as any).fileRows = [{ entry: { _id: 'entry-8', no: 8, title: 'Film', words: 1000, lang: 'ja' }, audioTrack: 1 }]; });
  await page.evaluate(() => Object.assign((window as any).picked, { file: null, handle: null, fp: null })); // the file put down, for another to be chosen
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Other.2002.mkv', mimeType: 'video/x-matroska', buffer: Buffer.from('another film') });
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Watch it' })).toHaveAttribute('href', '/watch?entry=8');
  await page.waitForTimeout(150);
  await expect(form(page)).toHaveCount(0); // the earlier choice was for a file that never reached that recording
 });

 test('Go to entry leads to the recording on its title\'s page', async ({ page }) => {
  await arrive(page, { entry: { workId: 'film-1' } });
  await expect(page.getByRole('link', { name: 'Go to entry' })).toHaveAttribute('href', '/library/film-1#entry-7');
 });

 test('supplied subtitles that don\'t fit leave a file to be offered, and no track', async ({ page }) => {
  await arrive(page, { sources: [TRANSCRIPT, { ...SUPPLIED, level: 1 }] });
  await expect(notice(page)).toHaveCount(0);
  expect(await rowIds(page)).toEqual(['file']);
  await expect(makeAnother(page)).toBeVisible();
 });

 test('a likely dub lists nothing, and the plain button opens the form on transcribing', async ({ page }) => {
  await arrive(page, { entry: { lang: 'en', media: { titles: [{ language: 'ja', native: true, text: 'フィルム' }] } }, audio: 'eng',
   tracks: [{ ...JAPANESE, language: 'eng', name: 'English' }] });
  await expect(notice(page)).toHaveCount(0);
  await expect(page.locator('.version-rows')).toHaveCount(0);
  await makeAnother(page).click();
  await expect(form(page)).toBeVisible();
  await page.getByRole('checkbox', { name: 'Redo speech timing' }).check();
  await expect(page.getByRole('combobox', { name: 'English subtitles', exact: true })).toHaveValue('none');
 });

 test('a row for a track with no dialogue once read starts no job', async ({ page }) => {
  await arrive(page, { texts: { 3: ['[Script Info]', 'PlayResY: 360', '', '[V4+ Styles]', 'Style: credits', '', '[Events]',
   'Dialogue: 0,0:00:58.00,0:01:00.00,credits,,0,0,0,fx,{\\pos(26,336)\\an5\\k1}転写', ''].join('\n') } });
  await row(page, 't3').click();
  await expect(page.locator('details.analysis summary').first()).toHaveText('0 lines · not a full dialogue track');
  await refusesMake(page);
 });

 test('a family that already has a version from supplied subtitles shows no notice', async ({ page }) => {
  await arrive(page, { sources: [TRANSCRIPT, SUPPLIED] });
  await expect(notice(page)).toHaveCount(0);
  await expect(makeFromSubtitles(page)).toHaveCount(0);
  await expect(page.locator('.version-rows')).toHaveCount(0); // nothing this file could add would be better
  await expect(page.getByRole('link', { name: 'Watch it' })).not.toHaveClass(/\balt\b/);
  await expect(makeAnother(page)).toBeVisible();
 });

 test('a file with no track a new version would be made from, or whose tracks can\'t be read, shows none, and no error', async ({ page }) => {
  await arrive(page, { tracks: [{ ...JAPANESE, name: 'Signs', isForced: true }] });
  await expect(notice(page)).toHaveCount(0);
  await expect(makeAnother(page)).toBeVisible();
  await arrive(page, { unreadable: true });
  await expect(notice(page)).toHaveCount(0);
  await expect(makeAnother(page)).toBeVisible();
  await expect(page.locator('.error, [role=alert]')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('better-version-seen:entry-7'))).toBeNull();
 });

 test('arriving with ?make= for the entry opens the form for a new version at once, with the track chosen, and only once', async ({ page }) => {
  await arrive(page, { query: '?make=7' });
  await expect(form(page)).toBeVisible();
  await expect(spokenSubtitles(page)).toHaveValue('t3');
  expect(new URL(await page.evaluate(() => location.href)).searchParams.has('make')).toBe(false); // a reload doesn't open it again
  expect(await page.evaluate(() => (window as any).replaced)).toBe(`${base}creation-test`);
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click();
  await expect(form(page)).toHaveCount(0);
  await expect(notice(page)).toBeVisible();
  await page.waitForTimeout(150);
  await expect(form(page)).toHaveCount(0);
 });

 test('arriving with ?make= with no track a version would be made from stays on Found, with its usual buttons', async ({ page }) => {
  await arrive(page, { query: '?make=7', tracks: [{ ...JAPANESE, name: 'Signs', isForced: true }] });
  await expect(makeAnother(page)).toBeVisible();
  await page.waitForTimeout(150);
  await expect(form(page)).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  expect(new URL(await page.evaluate(() => location.href)).searchParams.has('make')).toBe(false);
 });

 test('?make= for another entry opens nothing', async ({ page }) => {
  await arrive(page, { query: '?make=8' });
  await expect(notice(page)).toBeVisible();
  await expect(form(page)).toHaveCount(0);
 });
});

test('untagged audio leaves the spoken language to the viewer unless they say what they are learning', async ({ page }) => {
 await page.addInitScript(() => { (window as any).audioTracks = [{ number: 2, language: 'und', channels: 2, seconds: 600 }]; });
 await page.reload();
 await page.getByRole('radio', { name: 'Film', exact: true }).check();
 await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
 const spoken = page.getByLabel('Spoken language', { exact: true });
 await expect(spoken.locator('option:checked')).toHaveText('Choose…');
 await expect(page.getByText(/The audio doesn't say which language is spoken/)).toBeVisible();
 await refusesMake(page);
 await spoken.selectOption('fr');
 await expect(page.getByLabel('French subtitles', { exact: true })).toBeVisible();
 await expect(page.getByRole('button', { name: 'Make the learnsub' })).toBeEnabled();
 await page.addInitScript(() => localStorage.setItem('learning-language', 'ja'));
 await page.reload();
 await expect(spoken).toHaveValue('ja');
 await expect(page.getByLabel('Japanese subtitles', { exact: true })).toBeVisible();
});

test.describe('a German-speaking viewer', () => {
 test.use({ locale: 'de-DE' });
 test('gets German translation subtitles by default and a gloss in German', async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', subtitleTracks: [
   { number: 4, codec: 'S_TEXT/ASS', language: 'eng', name: 'English', isDefault: true, isForced: false },
   { number: 5, codec: 'S_TEXT/ASS', language: 'ger', name: 'Deutsch', isDefault: false, isForced: false }
  ] }); });
  await page.reload();
  await expect(page.getByLabel('Translation subtitles', { exact: true })).toHaveValue('t5');
  await expect(page.getByLabel('Gloss', { exact: true })).toHaveValue('de');
  await page.getByRole('radio', { name: 'Film', exact: true }).check();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  await page.getByRole('button', { name: 'Make the learnsub' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args)).toMatchObject({ lang: 'ja', target: 'de', trLanguage: 'de', formatVersion: 5, trChars: 7 }); // code points of the dialogue ("Hallo 👋"), not UTF-16 units or the file's
  expect(await page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create').args)).not.toHaveProperty('srcChars');
 });
 test('an English track chosen as the translation is read as English while the gloss stays German', async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', subtitleTracks: [
   { number: 4, codec: 'S_TEXT/ASS', language: 'eng', name: 'English', isDefault: true, isForced: false }
  ] }); });
  await page.reload();
  await page.getByLabel('Translation subtitles', { exact: true }).selectOption('t4');
  await expect(page.getByLabel('Translated into', { exact: true })).toHaveValue('en');
  await expect(page.getByLabel('Gloss', { exact: true })).toHaveValue('de');
  await page.getByRole('radio', { name: 'Film', exact: true }).check();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  await page.getByRole('button', { name: 'Make the learnsub' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args)).toMatchObject({ target: 'de', trLanguage: 'en' });
 });
 // A track in the spoken language chosen as the translation isn't one (jobs.create refuses the pair): Make says so before
 // it asks, charges, creates or uploads anything.
 async function refusesOwnLanguage(page: Page, track: string) {
  await page.getByLabel('Translation subtitles', { exact: true }).selectOption(track);
  await expect(page.getByLabel('Translated into', { exact: true })).toHaveValue(''); // the spoken language isn't listed
  await page.getByRole('radio', { name: 'Film', exact: true }).check();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  const before = await page.evaluate(() => (window as any).calls.length);
  await page.getByRole('button', { name: 'Make the learnsub' }).click();
  await expect(page.locator('p.error', { hasText: 'Unsupported subtitle language.' })).toBeVisible();
  expect(await page.evaluate((n) => (window as any).calls.slice(n), before)).toEqual([]); // no offer asked again, no charge, no job, no upload
  await expect(page.getByRole('heading', { name: 'Sending your film' })).toHaveCount(0);
 }
 test('an English film\'s own English track chosen as its translation is refused before anything is made', async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv',
   audioTracks: [{ number: 1, language: 'eng', channels: 2, seconds: 600 }],
   subtitleTracks: [{ number: 3, codec: 'S_TEXT/UTF8', language: 'eng', name: '', isDefault: true, isForced: false }] }); });
  await page.reload();
  await expect(page.getByLabel('Spoken language', { exact: true })).toHaveValue('en');
  await refusesOwnLanguage(page, 't3');
 });
 test('short of credit with a saved card, the refusal comes before the top-up', async ({ page }) => {
  const short = { kind: 'credit', low: 1000, high: 4_500_000, balance: 10_000, need: 4_490_000 };
  await page.addInitScript((shown) => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', offer: shown,
   me: { cards: true, card: '4242', available: 10_000 }, audioTracks: [{ number: 1, language: 'eng', channels: 2, seconds: 600 }],
   subtitleTracks: [{ number: 3, codec: 'S_TEXT/UTF8', language: 'eng', name: '', isDefault: true, isForced: false }] }); }, short);
  await page.reload();
  await expect(page.locator('[role=group]')).toContainText('Credit is too low. Top up by'); // a top-up is chosen beside Make
  await refusesOwnLanguage(page, 't3'); // no stripe:charge among the calls
 });
 test('a Cantonese film\'s track read as written Cantonese chosen as its translation is refused before anything is made', async ({ page }) => {
  // 30 lines of "I don't know what you want, but now isn't the time; they're all here" in written Cantonese, tagged Chinese.
  const srt = Array.from({ length: 30 }, (_, i) => `${i + 1}\n00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i).padStart(2, '0')},900\n我唔知你想點，但係而家唔係時候，佢哋都喺度。\n`).join('\n');
  await page.addInitScript((srt) => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv',
   audioTracks: [{ number: 1, language: 'chi', name: '粤语', channels: 2, seconds: 600 }], // "Cantonese"
   subtitleTracks: [{ number: 3, codec: 'S_TEXT/UTF8', language: 'chi', name: '', isDefault: true, isForced: false }], subtitleTexts: { 3: srt } }); }, srt);
  await page.reload();
  await expect(page.getByLabel('Spoken language', { exact: true })).toHaveValue('yue');
  await expect(page.getByLabel('Cantonese subtitles', { exact: true })).toHaveValue('t3'); // read as written Cantonese
  await refusesOwnLanguage(page, 't3');
 });
 test('a translation file is read as the language its name or text says, and the viewer can say otherwise', async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', subtitleTracks: [] }); });
  await page.reload();
  const srt = Array.from({ length: 30 }, (_, i) => `${i + 1}\n00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i).padStart(2, '0')},900\nJe ne sais pas ce que tu veux, mais ce n’est pas le moment.\n`).join('\n');
  const drop = page.locator('input[type=file][accept=".srt,.ass,.ssa,.vtt"]').nth(1);
  await drop.setInputFiles({ name: 'Film.2001.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) });
  const language = page.getByLabel('Translated into', { exact: true });
  await expect(language).toHaveValue('fr'); // from its text
  await page.getByRole('button', { name: "remove", exact: true }).last().click();
  await drop.setInputFiles({ name: 'Film.2001.es.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) });
  await expect(language).toHaveValue('es'); // its name, before its text
  await language.selectOption('it');
  await page.getByRole('radio', { name: 'Film', exact: true }).check();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  await page.getByRole('button', { name: 'Make the learnsub' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args)).toMatchObject({ target: 'de', trLanguage: 'it' });
 });
});

/** Intl's names in the site's language, as the form gives them: of `native`, and of its gloss in `region`'s words. */
const glossNames = (page: Page, native: string, region?: string) => page.evaluate(async ([native, region]) => {
 const { displayLocales } = await import('/src/lib/languages.ts'), names = new Intl.DisplayNames(displayLocales(), { type: 'language' });
 return { language: names.of(native)!, gloss: names.of(region ? `${native}-${region}` : native)! };
}, [native, region] as const);

// A new learnsub's gloss is in the words of the region the viewer reads their language in (Taiwan's, of Chinese), named
// so on the form, where the subtitles it stands in for are named by language alone, and sent so to jobs:create.
for (const reader of [
 { name: 'a zh-TW browser that chose nothing', locale: 'zh-TW', kept: {}, native: 'zh', region: 'TW' },
 { name: 'an en-US browser that chose Chinese in Taiwan\'s wording', locale: 'en-US', kept: { 'native-language': 'zh', chineseScript: 'Hant', 'native-region': 'TW' }, native: 'zh', region: 'TW' },
 { name: 'a zh-TW browser that chose traditional Chinese without a region', locale: 'zh-TW', kept: { 'native-language': 'zh', chineseScript: 'Hant', 'native-region': 'none' }, native: 'zh' },
 { name: 'an en-US browser', locale: 'en-US', kept: {}, native: 'en' }
] as { name: string; locale: string; kept: Record<string, string>; native: string; region?: string }[]) test.describe(`a new learnsub for ${reader.name}`, () => {
 test.use({ locale: reader.locale });
 test(reader.region ? 'is glossed in the region\'s words, said on the form and sent' : 'is glossed in the language\'s own words, and sends no region', async ({ page }) => {
  await page.addInitScript((kept) => { for (const [key, value] of Object.entries(kept)) localStorage.setItem(key, value); Object.assign(window, { failReference: true }); }, reader.kept);
  await page.reload();
  const { language, gloss } = await glossNames(page, reader.native, reader.region);
  if (reader.region) expect(gloss).not.toBe(language);
  const list = page.getByLabel('Gloss', { exact: true });
  await expect(list).toHaveValue(reader.region ? `${reader.native}-${reader.region}` : reader.native);
  await expect(list.locator('option:checked')).toHaveText(gloss);
  await page.getByRole('radio', { name: 'Film', exact: true }).check();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  await page.getByRole('button', { name: 'Make the learnsub' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
  const args = await page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create').args);
  expect(args).toMatchObject({ target: reader.native, ...(reader.region && { targetRegion: reader.region }) });
  if (!reader.region) expect(args).not.toHaveProperty('targetRegion');
 });
});

// A new job glosses in the viewer's language by default, also beside subtitles supplied in it: in the reader's wording,
// as elsewhere.
test.describe('a zh-TW browser that chose nothing and supplies subtitles in Chinese as the translation', () => {
 test.use({ locale: 'zh-TW' });
 test('keeps the gloss in Taiwan\'s words beside them', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { failReference: true }));
  await page.reload();
  const gloss = page.getByLabel('Gloss', { exact: true });
  await expect(gloss).toHaveValue('zh-TW');
  await page.locator('input[type=file][accept=".srt,.ass,.ssa,.vtt"]').nth(1).setInputFiles({ name: 'chinese.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n我們走吧，計程車在外面等。\n') }); // "Let's go, the taxi is waiting outside."
  await expect(page.locator('#tr-language')).toHaveValue('zh');
  await expect(gloss).toHaveValue('zh-TW');
  await page.getByRole('radio', { name: 'Film', exact: true }).check();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  await page.getByRole('button', { name: 'Make the learnsub' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).destination)).toBe('/job/fixture-job');
  const args = await page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create').args);
  expect(args).toMatchObject({ target: 'zh', targetRegion: 'TW', trLanguage: 'zh' });
 });
});

// A film in the viewer's own language: no gloss unless chosen, and a gloss into itself asked about as it is chosen.
test.describe('a film in the viewer\'s own language', () => {
 test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('native-language', 'ja'); localStorage.setItem('learning-language', 'ja');
   Object.assign(window, { failReference: true, filename: 'Film.2001.mkv' }); });
  await page.reload();
  await page.getByRole('radio', { name: 'Film', exact: true }).check();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
 });
 const created = (page: Page) => page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create')?.args);
 test('is made without a gloss by default, and not asked about', async ({ page }) => {
  await expect(page.getByLabel('Gloss', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Make the learnsub' }).click();
  await expect.poll(() => created(page)).toMatchObject({ lang: 'ja', gloss: false });
  expect(await created(page)).not.toHaveProperty('target');
  await expect(page.getByRole('heading', { name: 'Gloss Japanese into Japanese?' })).toHaveCount(0);
 });
 test('asks, with a smile, as soon as its own language is chosen for the gloss, and Make waits for the answer', async ({ page }) => {
  const gloss = page.getByLabel('Gloss', { exact: true });
  await gloss.selectOption('ja');
  await expect(page.getByRole('heading', { name: 'Gloss Japanese into Japanese?' })).toBeVisible();
  // No gloss sets the list to none, and the question goes.
  await page.getByRole('button', { name: 'No gloss' }).click();
  await expect(gloss).toHaveValue('');
  await expect(page.getByRole('heading', { name: 'Gloss Japanese into Japanese?' })).toHaveCount(0);
  await gloss.selectOption('ja');
  await page.getByRole('button', { name: 'Make the learnsub' }).click();
  await page.waitForTimeout(150);
  expect(await created(page)).toBeUndefined();
  await page.getByRole('button', { name: 'Yes, gloss it anyway' }).click(); // Make was pressed: it goes on
  await expect.poll(() => created(page)).toMatchObject({ lang: 'ja', target: 'ja' });
 });
});

test.describe('a copy of a film the archive has', () => {
 type Page = import('@playwright/test').Page;
 const candidate = (no: number, windows = true) => ({ entryId: `entry-${no}`, no, title: 'Film', lang: 'ja', registered: windows, ...(windows && { windows: [{ start: no, duration: 30 }] }) });
 const no = { status: 'incompatible', reason: 'audio' }, told = 'This copy’s audio doesn’t match this learnsub.';
 const yes = (n: number) => ({ status: 'compatible', reason: 'matches', subtitleOffsetSeconds: 0, entryNo: n });
 const tracks = (...languages: string[]) => languages.map((language, i) => ({ number: i + 1, language, channels: 2, seconds: 1380 }));
 async function arrive(page: Page, o: { candidates?: unknown[]; verdicts?: Record<string, unknown>; hold?: boolean; audio?: unknown[]; rows?: unknown[]; automaticReuse?: boolean } = {}) {
  await page.addInitScript(([series, o]: any) => { Object.assign(window, { series, filename: 'S01E05-Film.mkv', duration: 1380, playable: 'work-1', fileRows: o.rows,
   compatStatus: { retention: true, automaticReuse: o.automaticReuse ?? true }, matchCandidates: o.candidates ?? [], verdicts: o.verdicts ?? {}, holdChecks: !!o.hold, audioTracks: o.audio }); }, [seriesContext, o]);
  await page.goto(`${base}creation-test?series=series-context`);
 }
 const assessed = (page: Page) => page.evaluate(() => (window as any).calls.filter((c: any) => c.name === 'compatibility:assess').map((c: any) => c.args.entryId));
 const checks = (page: Page) => page.evaluate(() => (window as any).checks ?? []);
 const destination = (page: Page) => page.evaluate(() => (window as any).destination);
 const make = (page: Page) => page.locator('form').getByRole('button', { name: 'Make the learnsub' });
 const audio = (page: Page) => page.getByRole('combobox', { name: 'Audio', exact: true });
 const settle = (page: Page) => page.waitForTimeout(150); // for a check that would have started

 test('a match needs no click, and goes to the entry', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1)], verdicts: { 'entry-1': yes(1) } });
  await expect.poll(() => destination(page)).toBe('/watch?entry=1');
  const call = await page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'compatibility:assess').args);
  expect(call).toMatchObject({ entryId: 'entry-1', fp: expect.any(String), size: expect.any(Number), key: expect.stringMatching(/^[a-f0-9]{64}$/), profile: { audio: { track: 2 } } });
 });

 test('a match goes to the entry even when the file\'s new row reaches the page first', async ({ page }) => {
  const rows = [{ entry: { _id: 'entry-1', no: 1, title: 'Film', words: 1000, lang: 'ja' }, audioTrack: 2 }];
  await arrive(page, { candidates: [candidate(1)], verdicts: { 'entry-1': { ...yes(1), rows } } });
  await expect.poll(() => destination(page)).toBe('/watch?entry=1');
 });

 test('audio that doesn\'t match leaves the form usable, with nothing in the way', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1)], verdicts: { 'entry-1': no } });
  await expect(page.getByRole('status').filter({ hasText: told })).toBeVisible();
  await expect(make(page)).toBeEnabled();
  await expect(page.locator('.notice').getByRole('button', { name: 'Wrong match?' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Film · 0001' })).toBeVisible();
  await expect(page.locator('.notice button.alt', { hasText: 'copy' })).toHaveCount(0);
  expect(await destination(page)).toBeUndefined();
  expect(await assessed(page)).toEqual(['entry-1']);
 });

 test('checks in order, moves on from a failure, skips an entry with no reference, and stops at three', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1, false), candidate(2), candidate(3), candidate(4), candidate(5)], verdicts: { 'entry-2': { throws: 'refused' }, 'entry-3': no, 'entry-4': no, 'entry-5': yes(5) } });
  await expect.poll(() => assessed(page)).toEqual(['entry-2', 'entry-3', 'entry-4']);
  await settle(page);
  expect(await assessed(page)).toEqual(['entry-2', 'entry-3', 'entry-4']);
  expect(await destination(page)).toBeUndefined();
  await expect(make(page)).toBeEnabled();
 });

 test('moving on from a failure can still find the match', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1), candidate(2)], verdicts: { 'entry-1': { throws: 'refused' }, 'entry-2': yes(2) } });
  await expect.poll(() => destination(page)).toBe('/watch?entry=2');
 });

 test('changing the track aborts a running check, and checks that track instead', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1)], hold: true, audio: tracks('jpn', 'und') });
  await expect.poll(() => checks(page)).toEqual([{ track: 1, entry: 1, aborted: false }]);
  await expect(page.getByRole('status').filter({ hasText: 'Checking' })).toBeVisible();
  await audio(page).selectOption('2');
  await expect.poll(() => checks(page)).toEqual([{ track: 1, entry: 1, aborted: true }, { track: 2, entry: 1, aborted: false }]);
 });

 test('changing the language or the file aborts a running check', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1)], hold: true, audio: tracks('jpn', 'und') });
  await expect.poll(() => checks(page)).toHaveLength(1);
  await page.getByRole('combobox', { name: 'Spoken language', exact: true }).selectOption('fr');
  await expect.poll(() => checks(page)).toEqual([{ track: 1, entry: 1, aborted: true }, { track: 1, entry: 1, aborted: false }]);
  await page.evaluate(() => { const { picked } = window as any; picked.file = new File(['another'], 'other.mkv', { type: 'video/mp4' }); });
  await expect.poll(async () => (await checks(page))[1].aborted).toBe(true);
 });

 test('a result that comes after the track changed is ignored', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1)], hold: true, audio: tracks('jpn', 'und'), verdicts: { 'entry-1': no } });
  await expect.poll(() => checks(page)).toHaveLength(1);
  await audio(page).selectOption('2');
  await expect.poll(() => checks(page)).toHaveLength(2);
  expect(await assessed(page)).toEqual([]);
  await expect(page.getByRole('status').filter({ hasText: told })).toHaveCount(0);
 });

 test('Starting a job aborts a running check', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1)], hold: true });
  await expect.poll(() => checks(page)).toHaveLength(1);
  await make(page).click();
  await expect.poll(async () => (await checks(page))[0].aborted).toBe(true);
  await settle(page);
  expect(await checks(page)).toHaveLength(1);
 });

 test('no check runs on Found, or while making another source from there', async ({ page }) => {
  const row = { entry: { _id: 'entry-1', no: 1, title: 'Film', words: 1000, lang: 'ja' }, audioTrack: 1 };
  await arrive(page, { candidates: [candidate(1)], hold: true, audio: tracks('jpn', 'und'), rows: [row] });
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible();
  await settle(page);
  expect(await checks(page)).toEqual([]);
  // The track with no row shows the form, and is checked; back on Found, the check stops, and none starts.
  await audio(page).selectOption('2');
  await expect.poll(() => checks(page)).toEqual([{ track: 2, entry: 1, aborted: false }]);
  await audio(page).selectOption('1');
  await expect.poll(() => checks(page)).toEqual([{ track: 2, entry: 1, aborted: true }]);
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible();
  await page.getByRole('button', { name: 'Make another version' }).click();
  await expect(make(page)).toBeVisible();
  await settle(page);
  expect(await checks(page)).toHaveLength(1);
 });

 test('a viewer who says it isn\'t their video gets no check and isn\'t sent back, with the work\'s families still listed', async ({ page }) => {
  const row = { entry: { _id: 'entry-1', no: 1, title: 'Film', words: 1000, lang: 'ja' }, audioTrack: 2, compatible: true };
  await arrive(page, { candidates: [candidate(1)], verdicts: { 'entry-1': yes(1) }, rows: [row] });
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible();
  await page.getByRole('button', { name: 'This doesn\'t match my video: make a separate learnsub' }).click();
  await expect(make(page)).toBeEnabled();
  await expect(page.getByRole('link', { name: 'Film · 0001' })).toBeVisible();
  await settle(page);
  expect(await checks(page)).toEqual([]);
  expect(await assessed(page)).toEqual([]);
  expect(await destination(page)).toBeUndefined();
  await page.evaluate(() => { (window as any).failReference = true; });
  await make(page).click();
  await expect.poll(() => destination(page)).toBe('/job/fixture-job');
  const create = await page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create').args);
  expect(create).not.toHaveProperty('entryId');
  expect(create.identity).toMatchObject({ existingId: 'series-context' });
 });

 test('no check runs on a track its name marks secondary, and one runs on the main track', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1)], hold: true, audio: [{ ...tracks('jpn')[0], name: 'Commentary' }, { ...tracks('jpn')[0], number: 2, name: 'Main' }] });
  await expect(audio(page)).toHaveValue('1');
  await expect(page.getByRole('link', { name: 'Film · 0001' })).toBeVisible();
  await settle(page);
  expect(await checks(page)).toEqual([]);
  await audio(page).selectOption('2');
  await expect.poll(() => checks(page)).toEqual([{ track: 2, entry: 1, aborted: false }]);
 });

 test('no check runs where automatic reuse is off, and it says these need their originals', async ({ page }) => {
  await arrive(page, { candidates: [candidate(1)], automaticReuse: false });
  await expect(page.getByRole('link', { name: 'Film · 0001' })).toBeVisible();
  await expect(page.getByText('These versions need their original files', { exact: false })).toBeVisible();
  // This is where one is made: nothing links here.
  await expect(page.getByText('These versions need their original files', { exact: false }).getByRole('link')).toHaveCount(0);
  await settle(page);
  expect(await checks(page)).toEqual([]);
 });
});

test.beforeEach(({ page }) => englishUi(page));

test.describe('subtitles whose text arrives late', () => {
 // 30 lines of "I don't know what you want, but now isn't the time; they're all here" in written Cantonese.
 const srt = Array.from({ length: 30 }, (_, i) => `${i + 1}\n00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i).padStart(2, '0')},900\n我唔知你想點，但係而家唔係時候，佢哋都喺度。\n`).join('\n');
 const chineseTrack = { number: 3, codec: 'S_TEXT/UTF8', language: 'chi', name: '', isDefault: true, isForced: false };
 // window.subsGate holds the mocked read of the file's subtitles, window.offerGate Make's offer, until released.
 const read = (page: Page) => expect(page.getByLabel('Translation subtitles', { exact: true }).locator('option[value=t3]')).toContainText('lines');

 test('texts that arrive while Make runs change neither what it sends nor the form', async ({ page }) => {
  // A Mandarin film with Cantonese and English dubs, for a viewer who reads Cantonese: no subtitles are chosen while the
  // track reads as Chinese (English audio beside the Chinese: likely a dub, so no spoken line; nothing in Cantonese to
  // translate with), and the track becomes the Cantonese translation once its text is read.
  await page.addInitScript(([srt, track]) => {
   localStorage.setItem('native-language', 'yue'); localStorage.removeItem('learning-language');
   Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', subtitleTracks: [track], subtitleTexts: { 3: srt },
    audioTracks: [{ number: 1, language: 'chi', name: '国语', channels: 2, seconds: 600 }, { number: 2, language: 'chi', name: '粤语', channels: 2, seconds: 600 }, { number: 4, language: 'eng', name: '', channels: 2, seconds: 600 }], // "Mandarin", "Cantonese", and English (4, as 3 is the subtitle track)
    subsGate: new Promise((r) => { (window as any).releaseSubs = r; }), offerGate: new Promise((r) => { (window as any).releaseOffer = r; }) });
  }, [srt, chineseTrack] as const);
  await page.reload();
  await expect(page.getByLabel('Spoken language', { exact: true })).toHaveValue('zh');
  const translation = page.getByLabel('Translation subtitles', { exact: true });
  await expect(translation).toHaveValue('none');
  await page.getByRole('radio', { name: 'Film', exact: true }).check();
  await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
  await page.getByRole('button', { name: 'Make the learnsub' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).calls.some((c: any) => c.name === 'economy:offer'))).toBe(true); // Make is under way
  await page.evaluate(() => (window as any).releaseSubs());
  await read(page);
  await expect(translation).toHaveValue('none'); // not picked again while making
  await page.evaluate(() => (window as any).releaseOffer());
  await expect.poll(() => page.evaluate(() => (window as any).calls.some((c: any) => c.name === 'jobs:create'))).toBe(true);
  const args = await page.evaluate(() => (window as any).calls.find((c: any) => c.name === 'jobs:create').args);
  expect(args).toMatchObject({ lang: 'zh', target: 'yue' });
  expect(args).not.toHaveProperty('trLanguage');
  expect(args).not.toHaveProperty('trChars');
  expect(args).not.toHaveProperty('srcChars');
 });

 test('a translation chosen by hand before the texts arrive doesn\'t become the spoken line too', async ({ page }) => {
  // Film B's shape: Cantonese audio, and one Chinese-tagged track of written Cantonese, the written-Chinese translation by
  // default until its text is read.
  await page.addInitScript(([srt, track]) => {
   localStorage.setItem('native-language', 'en'); localStorage.removeItem('learning-language');
   Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', subtitleTracks: [track], subtitleTexts: { 3: srt },
    audioTracks: [{ number: 1, language: 'chi', name: 'Cantonese', channels: 2, seconds: 600 }],
    subsGate: new Promise((r) => { (window as any).releaseSubs = r; }) });
  }, [srt, chineseTrack] as const);
  await page.reload();
  await expect(page.getByLabel('Spoken language', { exact: true })).toHaveValue('yue');
  const spoken = page.getByLabel('Cantonese subtitles', { exact: true }), translation = page.getByLabel('Translation subtitles', { exact: true });
  await expect(translation).toHaveValue('t3');
  await translation.selectOption('none');
  await translation.selectOption('t3'); // now the viewer's own choice
  await page.evaluate(() => (window as any).releaseSubs());
  await read(page);
  await expect(spoken).toHaveValue('none');
  await expect(translation).toHaveValue('t3');
 });

 test('a Found row cancelled after the texts arrived leaves the spoken line the texts choose', async ({ page }) => {
  // A Cantonese family known on the first of two Cantonese tracks, and a Chinese-tagged track of written Cantonese: no
  // row for it until its text is read, which is only once a form is shown. A subtitle file dropped on the file row opens
  // the form and the texts are read; Cancel puts the spoken line back as it was before the row, and picks it again with
  // them: the track, by its text. The second track's form shows it.
  await page.addInitScript(([srt, track]) => {
   localStorage.setItem('native-language', 'en'); localStorage.removeItem('learning-language');
   Object.assign(window, { failReference: true, filename: 'Film.2001.mkv', subtitleTracks: [track], subtitleTexts: { 3: srt },
    audioTracks: [{ number: 1, language: 'chi', name: '粤语', channels: 2, seconds: 600 }, { number: 2, language: 'chi', name: 'Cantonese', channels: 2, seconds: 600 }], // 粤语 "Cantonese"
    fileRows: [{ entry: { _id: 'entry-7', no: 7, title: 'Film', words: 1000, lang: 'yue' }, audioTrack: 1 }],
    layers: { sources: [{ _id: 'source-t', kind: 'transcript', createdAt: new Date(2026, 9, 2, 12).getTime(), level: 2, mine: false, translations: [], making: false }] } });
  }, [srt, chineseTrack] as const);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Found in the archive' })).toBeVisible();
  const fileRow = page.locator('.version-rows [data-row="file"]');
  await expect(page.locator('.version-rows [data-row]')).toHaveCount(1); // the file row alone: the track reads as Chinese
  await fileRow.locator('input[type=file]').setInputFiles({ name: 'Film.yue.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) });
  await expect(page.locator('form')).toContainText('Film.yue.srt');
  await read(page);
  await page.locator('form').getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('combobox', { name: 'Audio', exact: true }).selectOption('2');
  await expect(page.getByRole('heading', { name: 'Not in the archive for this audio track yet' })).toBeVisible();
  await expect(page.getByLabel('Cantonese subtitles', { exact: true })).toHaveValue('t3');
  await expect(page.getByLabel('Translation subtitles', { exact: true })).toHaveValue('none');
 });
});
