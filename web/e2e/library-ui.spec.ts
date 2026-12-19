import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { strFromU8, unzipSync } from 'fflate';

let directory: string, base: string, server: ViteDevServer;
let pageErrors: string[];
let adminCalls: { fn: string; args: Record<string, unknown> }[];
const film = { id: 'film-1', kind: 'movie', title: 'Moon', entryCount: 2, languages: ['fr', 'ja'], href: '/library/film-1',
	pairs: [{ spoken: 'fr', works: 1, translations: [{ language: 'de', subtitles: 1, gloss: 1, any: 1 }] }, { spoken: 'ja', works: 1, translations: [{ language: 'en', subtitles: 0, gloss: 1, any: 1 }] }] };
const legacy = { id: 'legacy-1', kind: 'unresolved', title: 'Legacy title', entryCount: 1, languages: ['ja'], href: '/entry/99' };
const genre = { id: 'Q130232', labels: [{ language: 'en', text: 'Drama' }] };
const metadata = { qid: 'Q155653', kind: 'movie', titles: [{ language: 'ja', text: '千と千尋の神隠し', native: true, romanizations: [{ text: 'Sen to Chihiro no Kamikakushi', language: 'ja', source: 'wikidata', property: 'P2125', scheme: 'Revised Hepburn' }] }, { language: 'en', text: 'Spirited Away' }], aliases: [{ language: 'en', text: 'Sen to Chihiro no Kamikakushi' }], descriptions: [{ language: 'en', text: '2001 animated film' }], years: [2001], genres: [genre], countries: [{ id: 'Q17', labels: [{ language: 'en', text: 'Japan' }] }], creators: [], runtimes: [], animated: true, fetchedAt: 1 };
const nativeFilm = { ...film, id: 'film-native', title: '千と千尋の神隠し', metadata, href: '/library/film-native', thanks: [], entries: [], seasons: [] };
const adminEntry = { _id: 'entry-admin', no: 99, title: 'Spirited Away', year: 2001, lang: 'ja' };
const recording = { _id: 'entry-1', _creationTime: 1, no: 42, title: 'Voyagers', minutes: 25, lang: 'ja', words: 1200, workId: 'episode-1',
	sources: [{ _id: 'source-1', kind: 'transcript', level: 2, mine: false, createdAt: 1793500000000, translations: [{ _id: 'translation-1', kind: 'gloss', language: 'en' }, { _id: 'translation-2', kind: 'subtitles', language: 'de' }] }] };
const episode = { id: 'episode-1', kind: 'episode', title: 'Voyagers', level: 3, entryCount: 2, thanks: [], languages: ['fr', 'ja'], href: '/library/episode-1', seriesId: 'series-1', seasonNumber: 1, episodeNumber: 1, entries: [recording, { ...recording, _id: 'entry-2', no: 43, lang: 'fr', minutes: 24, words: 900,
	sources: [{ ...recording.sources[0], _id: 'source-2', kind: 'subtitles', level: 3, mine: true }, { ...recording.sources[0], _id: 'source-3', kind: 'subtitles', level: 1, mine: false, createdAt: 1793600000000 }] }], seasons: [] };
const special = { ...episode, id: 'special-1', seasonNumber: 0, level: 2, entryCount: 1, languages: ['ja'], href: '/library/special-1', entries: [recording] };
const series = { id: 'series-1', kind: 'series', title: 'Voyagers', entryCount: 3, thanks: [], languages: ['fr', 'ja'], href: '/library/series-1', entries: [], seasons: [{ seasonNumber: 0, episodes: [special] }, { seasonNumber: 1, episodes: [episode] }] };
// Credited makers (convex/credits.ts): Ana on the first version, Bo (the viewer, hidden) on its gloss, Cy on the second.
const ana = { name: 'Ana Lima', hue: 20, angle: 45, sat: 0, shift: 0, info: 'Learning Japanese.' }, bo = { name: 'Quiet Fox', hue: 200, angle: 180, sat: 0, shift: 0, info: '', mine: true, hidden: true };
const cy = { name: 'Cy', hue: 120, angle: 270, sat: 60, shift: 10, info: '' };
const credited = { ...film, id: 'film-credits', href: '/library/film-credits', seasons: [], thanks: [ana, cy, bo], entries: [{ ...recording, workId: 'film-credits',
	sources: [{ ...recording.sources[0], by: ana, translations: [{ _id: 'translation-1', kind: 'gloss', language: 'en', by: bo }, { _id: 'translation-2', kind: 'subtitles', language: 'de' }] },
		{ ...recording.sources[0], _id: 'source-2', kind: 'subtitles', level: 3, by: cy, translations: [] }] }] };
const fixtures = { facets: { kinds: ['movie', 'series', 'episode', 'unresolved'], languages: ['fr', 'ja'], genres: [genre] }, first: { items: [film, legacy], nextCursor: 'film-1' }, second: { items: [{ ...film, id: 'film-2', title: 'Moon: second page', href: '/library/film-2' }], nextCursor: null }, works: { 'series-1': series, 'episode-1': episode, 'film-native': nativeFilm, 'film-credits': credited, 'film-recordings': { ...film, id: 'film-recordings', href: '/library/film-recordings', thanks: [], entries: [{ ...recording, workId: 'film-recordings' }], seasons: [] } }, nativeFilm, adminEntry, metadata };
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-library-ui-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	const fake = join(directory, 'convex-client.js');
	const router = join(directory, 'router.svelte.js');
	const env = join(directory, 'env.js');
	writeFileSync(env, `export const PUBLIC_CONVEX_URL='http://127.0.0.1:3210';`);
	writeFileSync(router, `export const page = $state({url:new URL(location.href),params:{id:location.pathname.split('/').at(-1),no:location.pathname.split('/').at(-1)}});
const sync = () => {page.url=new URL(location.href);page.params={id:location.pathname.split('/').at(-1)};};
addEventListener('popstate',sync); export async function goto(href,o){history[o?.replaceState?'replaceState':'pushState']({},'',href);sync();}`);
	const audio = join(directory, 'audio.js'), mkv = join(directory, 'mkv.js');
	writeFileSync(audio, `export const audioTracks=async()=>{window.audioReads=(window.audioReads??0)+1;return window.audioTracks??[];}; export const extractAudio=async()=>new Blob(['fixture']);`);
	// For a copy compared with a title's recordings: the file's rows are live (a match the server records arrives through
	// them), the audio isn't really read, and the verdict is the test's (window.verdicts, by entry).
	const live = join(directory, 'live.svelte.js'), probe = join(directory, 'probe.js'), reference = join(directory, 'fingerprint-audio.js');
	writeFileSync(live, `export const live=$state({fileRows:null});`);
	writeFileSync(probe, `export const videoDuration=async()=>600; export const mediaTitles=async()=>[]; export const probeMedia=async(file,track)=>({version:1,video:{start:0,end:600},audio:{start:0,end:600,track,language:{jpn:'ja',fra:'fr'}[(window.audioTracks??[]).find(a=>a.number===track)?.language]??'ja'}});`);
	// A learnsub opened for export is the test's (window.exportTimings); what was asked to open is kept (window.exportOpens).
	const openEntry = join(directory, 'open-entry.js');
	writeFileSync(openEntry, `export class AnotherCopyError extends Error {} const none=async()=>{throw new Error('Not in this harness');}; export const openForViewer=none, openSample=none;
export const openEntry=async(client,entry,file,fp,sourceId)=>{(window.exportOpens??=[]).push({entry:entry._id,file:file.name,sourceId});return {timings:window.exportTimings,key:'key',sourceId,fileMatch:'exact'};};`);
	writeFileSync(reference, `export const fingerprintAudio=async(file,profile,windows)=>{(window.checks??=[]).push({track:profile.audio.track,entry:windows?.[0]?.start});return {version:1,windows:[]};};`);
	writeFileSync(mkv, `export const mkvSubtitleTracks=async()=>window.subtitleTracks??[]; export const mkvSubtitles=async()=>new Map();`);
	writeFileSync(join(directory, 'routes.js'), `import {mount} from 'svelte'; import '/src/app.css'; import {picked} from '/src/lib/picked.svelte.ts'; window.picked=picked; if(window.heldFile){picked.file=new File(['held film'],window.heldFile.name);picked.fp=window.heldFile.fp;} import Browse from '/src/routes/listings/+page.svelte'; import Work from '/src/routes/library/[id]/+page.svelte'; import Admin from '/src/lib/library/LibraryAdmin.svelte'; import Entry from '/src/routes/entry/[no]/+page.svelte'; import Watch from '/src/routes/watch/+page.svelte'; import Home from '/src/routes/+page.svelte'; window.queries=[];mount(location.pathname==='/home-test'?Home:location.pathname.startsWith('/listings')?Browse:location.pathname==='/admin-test'?Admin:location.pathname.startsWith('/entry/')?Entry:location.pathname==='/watch'?Watch:Work,{target:document.querySelector('#app')});`);
	writeFileSync(fake, `import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js'; import {live} from '${live}';
const fixtures=${JSON.stringify(fixtures)};
export const useQuery=(reference,args)=>({get data(){const name=getFunctionName(reference),a=typeof args==='function'?args():args;window.queries??=[];window.queries.push({name,args:a});
 if(a==='skip'||window.failing?.includes(name))return undefined; if(name==='compatibility:status')return window.compatStatus??null; if(name==='entries:byNo'&&a.no===404)return null; if(name==='entries:byNo')return {...fixtures.adminEntry,...(window.entryWork?{workId:window.entryWork}:{}),_creationTime:window.entryCreated??1,title:'千と千尋の神隠し',media:{titles:fixtures.metadata.titles},minutes:125,words:1}; if(name==='entries:layers')return {sources:window.entryLayers??[{_id:'s1',kind:'transcript',level:2,mine:false,createdAt:1,cues:1200,words:7000,translations:[{_id:'t1',kind:'gloss',language:'en',cues:900,createdAt:1},{_id:'t2',kind:'subtitles',language:'fr',cues:800,createdAt:1}]}]}; if(name==='entries:totals')return {count:4}; if(name==='library:facets')return fixtures.facets;
 if(name==='library:browse')return a.q==='gap'?{items:[],nextCursor:'film-1'}:a.q==='nothing'?{items:[],nextCursor:null}:a.genre?{items:[fixtures.nativeFilm],nextCursor:null}:a.cursor?fixtures.second:fixtures.first;
 if(name==='library:work')return fixtures.works[a.id]??null;
 if(name==='entries:byFile')return live.fileRows??window.fileRows??[]; if(name==='compatibility:candidates')return window.matchCandidates??[];
 if(name==='library:recent')return [{_id:'e2',no:31,title:'ヤニねこ · S01E01',lang:'ja',addedAt:1793500000000,localized:'Chainsmoker Cat'},{_id:'e1',no:30,title:'Plain',lang:'en',addedAt:1793400000000}].filter(e=>!a.lang||e.lang===a.lang);
 if(a==='skip')return undefined;
 if(name==='identity:suggest')return [];
 if(name==='identity:playable')return null;
 if(name==='metadata:results')return {status:'done',candidates:[fixtures.metadata]};
 throw new Error('Unexpected query '+name);},isLoading:false,get error(){return window.failing?.includes(getFunctionName(reference))?new Error('The server is down.'):undefined;}});
export const useConvexClient=()=>({mutation:async(reference,args)=>{const name=getFunctionName(reference);window.mutations??=[];window.mutations.push({name,args});if(name==='metadata:request')return 'lookup';if(name==='credits:setShown')return null;throw new Error('Unexpected mutation '+name);},
 action:async(reference,args)=>{const name=getFunctionName(reference);(window.actions??=[]).push({name,args});const verdict=window.verdicts?.[args.entryId];if(name!=='compatibility:assess'||!verdict)throw new Error('Unexpected action '+name);if(verdict.rows)live.fileRows=verdict.rows;return verdict;}});
`);
	server = await createServer({ configFile: false, root: resolve('.'), tsconfig: join(directory, 'tsconfig.json'),
		// Its libraries are found from the pages it mounts before any is served: one found later reoptimizes the rest, and a
		// module a page then loads (the zip library, imported on a click) is refused as outdated.
		cacheDir: join(directory, 'vite'), plugins: [svelte({ configFile: false })], optimizeDeps: { entries: [join(directory, 'routes.js')] },
		resolve: { dedupe: ['svelte', 'convex'], alias: { 'convex-svelte': fake, '$app/state': router, '$app/navigation': router, '$app/env/public': env, '#lib/extract/audio.ts': audio, '#lib/subs/mkv.ts': mkv, './probe': probe, './fingerprint-audio': reference, '#lib/learnsub/open-entry.ts': openEntry }, conditions: ['browser'] },
		server: { host: '127.0.0.1', port: 0, hmr: false, ws: false, fs: { allow: [resolve('..'), directory] } } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });

test.beforeEach(async ({ page }) => {
	pageErrors = [];
	page.on('pageerror', error => pageErrors.push(error.message));
	// The library admin tools call the local console's POST /__admin (src/lib/admin.svelte.ts).
	adminCalls = [];
	await page.route(/\/__admin$/, route => {
		const { fn, args } = route.request().postDataJSON();
		adminCalls.push({ fn, args });
		const value = fn === 'library.unresolved' ? { items: [{ ...adminEntry, id: adminEntry._id }], nextCursor: null }
			: fn === 'library.entryIdentity' ? { title: 'Spirited Away', kind: 'movie', rootId: 'legacy-root', metadata }
			: fn === 'library.applyIdentity' || fn === 'library.setRomanization' ? null : undefined;
		return route.fulfill({ json: value === undefined ? { ok: false, error: `unexpected ${fn}` } : { ok: true, value } });
	});
	await page.route(/\/listings(?:\?.*)?$|\/library\/[^/?]+(?:\?.*)?$|\/admin-test$|\/home-test$|\/entry\/\d+(?:\?.*)?$|\/watch\?.*$/, route => route.request().isNavigationRequest() ? route.fulfill({ contentType: 'text/html', body: `<main class="wrap"><div id="app"></div></main><script type="module" src="/@fs/${directory}/routes.js"></script>` }) : route.continue());
});
test.afterEach(() => { expect(pageErrors).toEqual([]); });

test('shows native and localized metadata and preserves the genre filter in its URL', async ({ page }) => {
	await page.goto(`${base}listings?genre=Q130232`);
	await expect(page.getByRole('combobox', { name: 'Genre', exact: true })).toHaveValue('Q130232');
	const link = page.getByRole('link', { name: '千と千尋の神隠し', exact: true });
	await expect(page.getByText('Sen to Chihiro no Kamikakushi', { exact: true })).toBeVisible();
	await expect(page.getByRole('row').filter({ has: link })).toContainText('Spirited Away · 2001 · Japan · Animation');
	await page.getByRole('button', { name: 'Apply filters' }).click();
	await expect(page).toHaveURL(`${base}listings?genre=Q130232`);
	await link.click();
	await expect(page.getByRole('heading', { name: '千と千尋の神隠し', exact: true })).toBeVisible();
	await expect(page.getByText('Spirited Away', { exact: true })).toBeVisible();
	await expect(page.getByText('Sen to Chihiro no Kamikakushi', { exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Metadata from Wikidata' })).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q155653');
});

for (const enrich of [true, false]) test(`admin explicitly ${enrich ? 'enriches the existing identity' : 'relinks only the entry'}`, async ({ page }) => {
	await page.goto(`${base}admin-test`);
	await page.getByRole('button', { name: 'Identify', exact: true }).click();
	await page.getByRole('button', { name: 'Search Wikidata', exact: true }).click();
	const button = page.getByRole('button', { name: enrich ? 'Attach metadata to this identity' : 'Link this entry', exact: true });
	await expect(button).toBeEnabled();
	await button.click();
	await expect(page.getByRole('status')).toContainText('千と千尋の神隠し');
	expect(adminCalls.find(c => c.fn === 'library.applyIdentity')?.args).toMatchObject({ entryId: 'entry-admin', draft: { qid: 'Q155653', kind: 'movie' }, enrich });
});

test('restores browse filters from the URL, keeps them through pagination, and links legacy entries', async ({ page }, testInfo) => {
	const query = 'q=Moon&kind=movie&lang=ja';
	await page.goto(`${base}listings?${query}`);
	await expect(page.getByRole('searchbox', { name: 'Search the archive' })).toHaveValue('Moon');
	await expect(page.getByRole('combobox', { name: 'Genre', exact: true })).toHaveValue('');
	await expect(page.getByRole('combobox', { name: 'Kind', exact: true })).toHaveCount(0);
	await expect(page.getByRole('combobox', { name: 'Spoken language' })).toHaveValue('ja');
	expect(await page.evaluate(() => (window as any).queries.filter((query: any) => query.name === 'library:browse').at(-1).args)).toEqual({q:'Moon',kind:'movie',lang:'ja',limit:24,display:'en'});
	await expect(page.getByRole('link', { name: 'Moon', exact: true })).toHaveCount(1);
	await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Moon', exact: true }) }).getByRole('cell').last()).toHaveText('2');
	await expect(page.getByRole('link', { name: 'Legacy title' })).toHaveAttribute('href', '/entry/99');
	await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Legacy title' }) })).toContainText('Unidentified');
	await expect(page.getByRole('combobox')).toHaveCount(3);
	await expect(page.getByRole('columnheader')).toHaveText(['Title', 'Kind', 'Spoken language', 'English', 'Versions']);
	await expect(page.getByRole('link', { name: 'Next →' })).toHaveAttribute('href', `/listings?${query}&after=film-1`);
	await page.screenshot({ path: testInfo.outputPath('library-browse-desktop.png'), fullPage: true });
	await page.getByRole('link', { name: 'Next →' }).click();
	await expect(page.getByRole('link', { name: 'Moon: second page' })).toBeVisible();
	await expect(page.getByRole('link', { name: '← Previous' })).toHaveAttribute('href', `/listings?${query}`);
	expect(await page.evaluate(() => (window as any).queries.filter((query: any) => query.name === 'library:browse').at(-1).args.cursor)).toBe('film-1');
	await page.getByRole('link', { name: '← Previous' }).click();
	await expect(page.getByRole('link', { name: 'Legacy title' })).toBeVisible();
});

test('filter submission resets pagination and browser back and forward restore the form and results', async ({ page }) => {
	await page.goto(`${base}listings?q=Moon&lang=ja&after=film-1`);
	await expect(page.getByRole('link', { name: 'Moon: second page' })).toBeVisible();
	await page.getByRole('searchbox', { name: 'Search the archive' }).fill('nothing');
	await page.getByRole('combobox', { name: 'Spoken language' }).selectOption('fr');
	await page.getByRole('button', { name: 'Apply filters' }).click();
	await expect(page).toHaveURL(`${base}listings?q=nothing&lang=fr`);
	await expect(page.getByText('No titles match these filters.')).toBeVisible();
	await expect(page.getByRole('link', { name: '← Previous' })).toHaveCount(0);
	await page.goBack();
	await expect(page.getByRole('searchbox', { name: 'Search the archive' })).toHaveValue('Moon');
	await expect(page.getByRole('combobox', { name: 'Spoken language' })).toHaveValue('ja');
	await expect(page.getByRole('link', { name: 'Moon: second page' })).toBeVisible();
	await page.goForward();
	await expect(page.getByRole('searchbox', { name: 'Search the archive' })).toHaveValue('nothing');
	await expect(page.getByRole('combobox', { name: 'Spoken language' })).toHaveValue('fr');
	await expect(page.getByText('No titles match these filters.')).toBeVisible();
});

test('an empty page with more to read offers Next, not "no titles"', async ({ page }) => {
	await page.goto(`${base}listings?q=gap`);
	await expect(page.getByRole('link', { name: 'Next →' })).toBeVisible();
	await expect(page.getByText('No titles match these filters.')).toHaveCount(0);
});
test('Clear filters clears a learning-language default too', async ({ page }) => {
	await page.goto(`${base}listings?q=Moon`);
	await expect(page.getByRole('link', { name: 'Clear filters' })).toHaveAttribute('href', '/listings');
	await page.addInitScript(() => localStorage.setItem('learning-language', 'ja'));
	await page.goto(`${base}listings?q=Moon`);
	await expect(page.getByRole('link', { name: 'Clear filters' })).toHaveAttribute('href', '/listings?lang=all');
});
test('a learning language with no learnsubs yet is still the Spoken language shown', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('learning-language', 'ko'));
	await page.goto(`${base}listings`);
	await expect(page.getByRole('combobox', { name: 'Spoken language' })).toHaveValue('ko');
	await expect(page.getByRole('combobox', { name: 'Spoken language' }).getByRole('option')).toHaveText(['All languages', 'French', 'Japanese', 'Korean']);
});
test('Return to the first page after a load error keeps the filters', async ({ page }) => {
	await page.addInitScript(() => { (window as any).failing = ['library:browse']; });
	await page.goto(`${base}listings?q=Moon&lang=ja&tr=de&after=film-1&after=film-2`);
	await expect(page.getByRole('alert')).toHaveText('The archive could not be loaded. The server is down.');
	await expect(page.getByRole('link', { name: 'Return to the first page' })).toHaveAttribute('href', '/listings?q=Moon&lang=ja&tr=de');
});
test('Apply filters keeps a kind from the URL', async ({ page }) => {
	await page.goto(`${base}listings?kind=movie&lang=ja`);
	await page.getByRole('searchbox', { name: 'Search the archive' }).fill('Moon');
	await page.getByRole('button', { name: 'Apply filters' }).click();
	await expect(page).toHaveURL(`${base}listings?q=Moon&lang=ja&kind=movie`);
	expect(await page.evaluate(() => (window as any).queries.filter((query: any) => query.name === 'library:browse').at(-1).args)).toMatchObject({ q: 'Moon', kind: 'movie', lang: 'ja' });
});
test('the archive page doesn’t repeat its name: the navigation marks it', async ({ page }) => {
	await page.goto(`${base}listings`);
	await expect(page.getByText(/learnsubs, grouped by film and series/)).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toHaveCount(0);
	await expect(page.locator('.mast .kicker')).toHaveCount(0);
});
test('an entry that fails to load says why, not that there is none', async ({ page }) => {
	await page.addInitScript(() => { (window as any).failing = ['entries:byNo']; });
	await page.goto(`${base}entry/99`);
	await expect(page.getByRole('alert')).toHaveText('The server is down.');
	await expect(page.getByRole('heading', { name: 'Not found' })).toHaveCount(0);
	await expect(page.getByText('There is no entry with that number.')).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Search the archive' })).toHaveAttribute('href', '/listings');
});
test('an entry page dates its entry as the home and title pages do, and says which copy fits', async ({ page }) => {
	await page.addInitScript(() => { (window as any).entryCreated = new Date(2026, 4, 3, 12).getTime(); });
	await page.goto(`${base}entry/99`);
	await expect(page.locator('.facts')).toContainText('AddedMay 3, 2026');
	await expect(page.getByRole('heading', { name: 'Put your copy of this video here' })).toBeVisible();
	await expect(page.getByText('Your copy needs the same audio this was made from: the same release, or one made from it. The player checks when you open it.', { exact: true })).toBeVisible();
	await expect(page.getByText('Choose your copy of the video', { exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Make another version' })).toHaveAttribute('href', '/get?entry=99'); // which asks for the video
	if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/entry.png`, fullPage: true });
});
test('an entry with a title goes to its title page, at its recording, in the entry page\'s place', async ({ page }) => {
	await page.addInitScript(() => { (window as any).entryWork = 'episode-1'; });
	await page.goto(`${base}listings`);
	const before = await page.evaluate(() => history.length);
	await page.goto(`${base}entry/99?gloss=ko`);
	await expect.poll(() => page.evaluate(() => location.pathname + location.search + location.hash)).toBe('/library/episode-1?gloss=ko#entry-99');
	expect(await page.evaluate(() => history.length)).toBe(before + 1); // the visit above: the entry page added none of its own, so Back leaves it
	await expect(page.getByRole('heading', { name: 'Put your copy of this video here' })).toHaveCount(0); // the entry page shows nothing of its own (this harness mounts one page a load, so the title page isn't seen here)
});
test('a title page brings the recording named in its address into view', async ({ page }) => {
	await page.setViewportSize({ width: 800, height: 300 });
	await page.goto(`${base}library/episode-1#entry-43`);
	await expect(page.locator('#entry-43')).toBeInViewport();
});
// A title's page with the viewer's copy. episode-1 has recording 42 (Japanese, one transcript) and 43 (French, supplied
// subtitles of levels 3 and 1).
const known = (no: number, track: number | null, entry: object = {}) => ({ entry: { _id: no === 42 ? 'entry-1' : no === 43 ? 'entry-2' : `entry-${no}`, no, title: 'Voyagers', lang: no === 43 ? 'fr' : 'ja', workId: 'episode-1', ...entry }, audioTrack: track, compatible: false });
const JPN = { number: 1, language: 'jpn', channels: 2, seconds: 1500 }, FRA = { number: 2, language: 'fra', channels: 2, seconds: 1500 };
const JAPANESE_SUBS = { number: 3, codec: 'S_TEXT/UTF8', language: 'jpn', name: 'Japanese', isDefault: false, isForced: false };
type Copy = { rows?: unknown[]; audio?: unknown[]; subs?: unknown[] };
const withCopy = (page: import('@playwright/test').Page, o: Copy = {}) => page.addInitScript((o) => { Object.assign(window, { fileRows: o.rows, audioTracks: o.audio, subtitleTracks: o.subs }); },
	{ rows: o.rows ?? [], audio: o.audio ?? [JPN], subs: o.subs ?? [] });
const dropCopy = (page: import('@playwright/test').Page, name = 'Film.mkv') => page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'video/x-matroska', buffer: Buffer.alloc(8192, 7) });
const yours = (page: import('@playwright/test').Page, no: number) => page.locator(`tr.yours[data-entry="${no}"]`);
const shots = async (page: import('@playwright/test').Page, name: string) => {
	if (!process.env.SHOT_DIR) return;
	for (const width of [1280, 375]) for (const colorScheme of ['light', 'dark'] as const) {
		await page.setViewportSize({ width, height: 900 });
		await page.emulateMedia({ colorScheme });
		await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${width}-${colorScheme}.png`, fullPage: true });
	}
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.emulateMedia({ colorScheme: 'light' });
};
const asked = (page: import('@playwright/test').Page, name: string) => page.evaluate((name) => (window as any).queries.filter((q: any) => q.name === name && q.args !== 'skip').length, name);

test('a title page thanks its credited makers, and lets the viewer show their own hidden credit', async ({ page }) => {
	await page.goto(`${base}library/film-credits`);
	await expect(page.locator('dd.thanks')).toHaveText(/Ana Lima\s*Cy\s*Quiet Fox\s*\(hidden\)/);
	await shots(page, 'credits');
	await page.locator('dd.thanks button', { hasText: 'Ana Lima' }).click();
	await expect(page.getByRole('dialog')).toContainText('Learning Japanese.');
	await expect(page.getByRole('dialog').getByRole('button', { name: /my credit/ })).toHaveCount(0); // not theirs to change
	await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
	await page.locator('td.translations button[aria-label="Quiet Fox"]').click();
	if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/credits-card.png` });
	await page.getByRole('dialog').getByRole('button', { name: 'Show my credit' }).click();
	expect(await page.evaluate(() => (window as any).mutations)).toEqual([{ name: 'credits:setShown', args: { layers: ['translation-1'], shown: true } }]);
	expect(pageErrors).toEqual([]);
});
test('a title page asks for your copy above its versions, and reads nothing until it has one', async ({ page }) => {
	await withCopy(page, { rows: [known(42, 1)] });
	await page.goto(`${base}library/episode-1`);
	const heading = page.getByRole('heading', { name: 'Put your copy of this video here' });
	await expect(heading).toBeVisible();
	await expect(page.getByText('Choose your copy of the video', { exact: true })).toBeVisible();
	expect(await heading.evaluate((h) => !!(h.compareDocumentPosition(document.querySelector('table.recordings')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
	expect(await asked(page, 'entries:byFile')).toBe(0);
	expect(await page.evaluate(() => (window as any).audioReads ?? 0)).toBe(0);
	await expect(page.locator('tr.yours')).toHaveCount(0);
	await shots(page, 'title-no-file');
});
test('a file known for a recording shows Watch and what it can add, under that recording', async ({ page }) => {
	await withCopy(page, { rows: [known(42, 1)], subs: [JAPANESE_SUBS] });
	await page.goto(`${base}library/episode-1?gloss=ko`);
	await dropCopy(page);
	await expect(page.locator('dt:has-text("Your file") + dd')).toContainText('Film.mkv');
	await expect(page.getByRole('heading', { name: 'Put your copy of this video here' })).toHaveCount(0);
	const mine = yours(page, 42);
	await expect(mine.getByRole('link', { name: 'Watch it' })).toHaveAttribute('href', '/watch?entry=42&gloss=ko');
	await expect(mine.getByRole('link', { name: 'Watch it' })).toHaveClass(/\balt\b/); // the notice's track is the one filled
	await expect(mine.getByText('This learnsub was produced from audio transcription, which can be inaccurate. There are Japanese subtitles present, which we could use to make a better learnsub.')).toBeVisible();
	expect(await mine.locator('.version-rows [data-row]').evaluateAll((all) => all.map((e) => e.getAttribute('data-row')))).toEqual(['t3', 'file']);
	await expect(mine.locator('[data-row="t3"]')).not.toHaveClass(/\balt\b/);
	await expect(mine.getByRole('button', { name: 'Make another version' })).toHaveCount(0);
	await expect(yours(page, 43)).toHaveCount(0);
	await expect(mine.getByRole('button', { name: 'Wrong match?' })).toHaveCount(0); // the exact file
	expect(await page.evaluate(() => localStorage.getItem('better-version-seen:entry-1'))).not.toBeNull();
	expect(await page.evaluate(() => (window as any).picked.file?.name)).toBe('Film.mkv'); // for the player and Get a learnsub
	await shots(page, 'title-notice');
	await mine.locator('[data-row="t3"]').click();
	expect(await page.evaluate(() => { const m = (window as any).picked.making; return [m.no, m.spoken, m.file === (window as any).picked.file]; })).toEqual([42, { track: 3 }, true]);
	expect(await page.evaluate(() => location.pathname)).toBe('/get');
});
test('a matched recording exports each translation from its version’s row, and all of them zipped, each from its newest version', async ({ page }) => {
	await withCopy(page, { rows: [known(43, 2)], audio: [FRA] });
	// Every version opens as this learnsub, its translations those listed for recording 43: German subtitles, an English gloss.
	const timings = JSON.parse(readFileSync('../tests/fixtures/learnsub-v3.json', 'utf8'));
	timings.translations[0].language = 'de';
	// The save dialog is the browser's: this keeps what would have been written, by name.
	await page.addInitScript((timings) => {
		const w = window as any;
		w.exportTimings = timings;
		w.saved = [];
		w.showSaveFilePicker = async (o: { suggestedName: string }) => ({ createWritable: async () => {
			const chunks: number[] = [], done = () => w.saved.push({ name: o.suggestedName, bytes: chunks });
			const stream = new WritableStream({ write: (c: Uint8Array) => { chunks.push(...c); }, close: done });
			return Object.assign(stream, { write: async (b: Blob) => { chunks.push(...new Uint8Array(await b.arrayBuffer())); }, close: async () => done() });
		} });
	}, timings);
	const saved = () => page.evaluate(() => (window as any).saved as { name: string; bytes: number[] }[]);
	const opens = () => page.evaluate(() => (window as any).exportOpens?.map((o: { entry: string; file: string; sourceId: string }) => [o.entry, o.file, o.sourceId]));
	await page.goto(`${base}library/episode-1`);
	const menus = page.locator('tr[data-entry="43"] .downloads > summary'), menu = page.locator('tr[data-entry="43"] .downloads[open]');
	await expect(page.locator('table.recordings .downloads')).toHaveCount(0); // nothing to open them with yet
	await dropCopy(page, 'Moon (2009).mkv');
	await expect(menus).toHaveCount(2); // a version each, only on the recording the file fits
	await expect(page.locator('tr[data-entry="42"] .downloads')).toHaveCount(0);
	expect(await opens()).toBeUndefined(); // nothing opened till it's wanted
	// All of them: both languages are in both versions, so the newer has them all, and only it is opened.
	await yours(page, 43).getByRole('button', { name: 'All translations (.ass)' }).click();
	await expect.poll(async () => (await saved()).map((f) => f.name)).toEqual(['Moon (2009).learnsubs.zip']);
	expect(await opens()).toEqual([['entry-2', 'Moon (2009).mkv', 'source-3']]);
	const zip = unzipSync(new Uint8Array((await saved())[0].bytes)), texts = Object.fromEntries(Object.entries(zip).map(([name, b]) => [name, strFromU8(b)]));
	expect(Object.keys(texts)).toEqual(['Moon (2009).gloss.en.ass', 'Moon (2009).learnsub.de.ass']);
	expect(Object.values(texts).every((text) => text.startsWith('[Script Info]'))).toBe(true);
	expect((await saved())[0].bytes.length).toBeLessThan(Object.values(texts).join('').length / 2); // compressed
	// One from a version's menu: its translations, and nothing for all of them.
	await menus.nth(1).click();
	await shots(page, 'title-export');
	await expect(menu.getByRole('button')).toHaveText(['German', 'English gloss']);
	await menu.getByRole('button', { name: 'English gloss', exact: true }).click();
	await expect.poll(async () => (await saved()).length).toBe(2);
	expect((await saved())[1].name).toBe('Moon (2009).gloss.en.ass');
	expect(Buffer.from((await saved())[1].bytes).toString('utf8')).toBe(texts['Moon (2009).gloss.en.ass']); // as it was zipped
	expect((await opens()).length).toBe(1); // that version opened once
	await menus.nth(0).click(); // the older version opens on its own
	await expect.poll(async () => (await opens()).map((o: string[]) => o[2])).toEqual(['source-3', 'source-2']);
	expect(pageErrors).toEqual([]);
});
test('a recording the file can add nothing to offers Watch and the plain button, which carries only the recording', async ({ page }) => {
	await withCopy(page, { rows: [known(43, 2)], audio: [FRA] });
	await page.goto(`${base}library/episode-1`);
	await dropCopy(page);
	const mine = yours(page, 43);
	await expect(mine.getByRole('link', { name: 'Watch it' })).toHaveAttribute('href', '/watch?entry=43');
	await expect(mine.getByRole('link', { name: 'Watch it' })).not.toHaveClass(/\balt\b/);
	await expect(mine.locator('.version-rows')).toHaveCount(0);
	await shots(page, 'title-nothing-to-add');
	await mine.getByRole('button', { name: 'Make another version' }).click();
	expect(await page.evaluate(() => { const m = (window as any).picked.making; return [m.no, m.spoken, m.file === (window as any).picked.file]; })).toEqual([43, undefined, true]);
	expect(await page.evaluate(() => location.pathname)).toBe('/get');
});
test('a file with no track to make from is offered a subtitle file, which is carried along', async ({ page }) => {
	await withCopy(page, { rows: [known(42, 1)] });
	await page.goto(`${base}library/episode-1`);
	await dropCopy(page);
	const mine = yours(page, 42);
	expect(await mine.locator('.version-rows [data-row]').evaluateAll((all) => all.map((e) => e.getAttribute('data-row')))).toEqual(['file']);
	await expect(mine.getByText('Japanese subtitles', { exact: true })).toBeVisible();
	await expect(mine.getByRole('button', { name: 'Make another version' })).toBeVisible();
	await shots(page, 'title-file-row');
	await mine.locator('[data-row="file"] input[type=file]').setInputFiles({ name: 'Film.2001.mkv', mimeType: 'video/x-matroska', buffer: Buffer.from('not subtitles') });
	await page.waitForTimeout(100);
	expect(await page.evaluate(() => location.pathname)).toBe('/library/episode-1'); // a video dropped there isn't subtitles
	await mine.locator('[data-row="file"] input[type=file]').setInputFiles({ name: 'Film.ja.srt', mimeType: 'application/x-subrip', buffer: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nこんにちは\n') });
	await expect.poll(() => page.evaluate(() => location.pathname)).toBe('/get');
	expect(await page.evaluate(() => { const m = (window as any).picked.making; return [m.no, m.spoken.file.name]; })).toEqual([42, 'Film.ja.srt']);
});
test('a dual-audio file shows each recording its own', async ({ page }) => {
	await withCopy(page, { rows: [known(42, 1), known(43, 2)], audio: [JPN, FRA], subs: [JAPANESE_SUBS] });
	await page.goto(`${base}library/episode-1`);
	await dropCopy(page);
	await expect(yours(page, 42).getByRole('link', { name: 'Watch it' })).toHaveAttribute('href', '/watch?entry=42');
	await expect(yours(page, 43).getByRole('link', { name: 'Watch it' })).toHaveAttribute('href', '/watch?entry=43');
	await expect(page.locator('tr.yours')).toHaveCount(2);
});
test('a file known only for another title is pointed to it, with nothing offered here', async ({ page }) => {
	await withCopy(page, { rows: [known(7, 1, { workId: 'other', title: 'Another film' })] });
	await page.goto(`${base}library/episode-1`);
	await dropCopy(page);
	await expect(page.locator('dt:has-text("Matched entry") + dd').getByRole('link')).toHaveAttribute('href', '/entry/7');
	await expect(page.locator('dt:has-text("Matched entry") + dd')).toContainText('0007 · Another film');
	await expect(page.locator('tr.yours')).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Get a learnsub' })).toHaveCount(0);
	await shots(page, 'title-elsewhere');
});
test('a file known for nothing is offered a new recording for this title', async ({ page }) => {
	await withCopy(page);
	await page.goto(`${base}library/episode-1`);
	await dropCopy(page);
	await expect(page.getByRole('link', { name: 'Get a learnsub' })).toHaveAttribute('href', '/get?series=series-1'); // an episode: by its series, as the series' page adds one
	await expect(page.locator('tr.yours')).toHaveCount(0);
	expect(await page.evaluate(() => (window as any).picked.file?.name)).toBe('Film.mkv');
	await shots(page, 'title-unknown');
	await page.goto(`${base}library/film-recordings`);
	await dropCopy(page);
	await expect(page.getByRole('link', { name: 'Get a learnsub' })).toHaveAttribute('href', '/get?work=film-recordings');
});
test('a copy the archive hasn\'t seen is compared with each recording by the file\'s track in its language, and a match shows under its recording', async ({ page }) => {
	await withCopy(page, { audio: [FRA, JPN].map((a, i) => ({ ...a, number: i + 1 })) }); // French on track 1, Japanese on 2
	const candidate = (no: number, id: string, lang: string) => ({ entryId: id, no, title: 'Voyagers', lang, registered: true, windows: [{ start: no, duration: 30 }] });
	await page.addInitScript(([candidates, rows]) => { Object.assign(window, { compatStatus: { retention: true, automaticReuse: true }, matchCandidates: candidates,
		verdicts: { 'entry-1': { status: 'compatible', reason: 'matches', subtitleOffsetSeconds: 0, entryNo: 42, rows }, 'entry-2': { status: 'incompatible', reason: 'audio' } } }); },
		[[candidate(42, 'entry-1', 'ja'), candidate(43, 'entry-2', 'fr')], [{ ...known(42, 2), compatible: true }]] as const);
	await page.goto(`${base}library/episode-1`);
	await dropCopy(page);
	await expect(yours(page, 42).getByRole('link', { name: 'Watch it' })).toBeVisible();
	await expect(yours(page, 43)).toHaveCount(0);
	// Each recording against the file's own track for its language, and nothing listed twice: the table is the list.
	await expect.poll(async () => (await page.evaluate(() => (window as any).checks)).map((c: any) => [c.entry, c.track]).sort()).toEqual([[42, 2], [43, 1]]);
	await expect.poll(() => page.evaluate(() => (window as any).actions.map((a: any) => a.args.entryId).sort())).toEqual(['entry-1', 'entry-2']);
	await expect(page.getByRole('heading', { name: 'Existing learnsubs for this title' })).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Get a learnsub' })).toHaveCount(0); // it is known now
	// A match made by comparing audio can be wrong: it is reported from under the recording, as from under the player.
	await expect(yours(page, 42).getByRole('button', { name: 'Wrong match?' })).toBeVisible();
});
test('moving to another title\'s page leaves the last one\'s file behind, unless it is known there too', async ({ page }) => {
	await withCopy(page, { rows: [known(42, 1)] });
	await page.goto(`${base}library/episode-1`);
	await dropCopy(page);
	await expect(yours(page, 42)).toBeVisible();
	const to = (path: string) => page.evaluate((path) => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate')); }, path); // the page is kept, as SvelteKit keeps it between titles
	await to('/library/film-recordings'); // whose one recording is not the file's
	await expect(page.getByRole('heading', { name: 'Moon', exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Put your copy of this video here' })).toBeVisible();
	await expect(page.locator('dt:has-text("Your file")')).toHaveCount(0);
	await expect(page.locator('dt:has-text("Matched entry")')).toHaveCount(0);
	expect(await page.evaluate(() => (window as any).audioReads)).toBe(1); // read once, where it was dropped
	await to('/library/episode-1'); // back where it is known: taken up again without a drop
	await expect(yours(page, 42).getByRole('link', { name: 'Watch it' })).toBeVisible();
	await expect(page.locator('dt:has-text("Your file") + dd')).toContainText('Film.mkv');
});
test('a file held from elsewhere is taken up only when it is known for this title', async ({ page }) => {
	await withCopy(page, { rows: [known(42, 1)] });
	await page.addInitScript(() => { (window as any).heldFile = { name: 'Held.mkv', fp: 'fp-held' }; });
	await page.goto(`${base}library/episode-1`);
	await expect(page.locator('dt:has-text("Your file") + dd')).toContainText('Held.mkv');
	await expect(yours(page, 42).getByRole('link', { name: 'Watch it' })).toBeVisible();
	await page.addInitScript(() => { (window as any).fileRows = [{ entry: { _id: 'entry-7', no: 7, title: 'Another film', lang: 'ja', workId: 'other' }, audioTrack: 1, compatible: false }]; });
	await page.goto(`${base}library/episode-1`);
	await expect(page.getByRole('heading', { name: 'Put your copy of this video here' })).toBeVisible();
	await page.waitForTimeout(150);
	await expect(page.locator('dt:has-text("Your file")')).toHaveCount(0);
	expect(await page.evaluate(() => (window as any).audioReads ?? 0)).toBe(0); // its tracks were not read
	expect(await page.evaluate(() => (window as any).picked.file?.name)).toBe('Held.mkv'); // and it is still held, for where it belongs
});
test('change gives the drop zone back and lets the file go', async ({ page }) => {
	await withCopy(page, { rows: [known(42, 1)] });
	await page.goto(`${base}library/episode-1`);
	await dropCopy(page);
	await expect(yours(page, 42)).toBeVisible();
	await page.getByRole('button', { name: 'change', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Put your copy of this video here' })).toBeVisible();
	await expect(page.locator('tr.yours')).toHaveCount(0);
	expect(await page.evaluate(() => (window as any).picked.file)).toBeNull();
});
test('/watch says so when its entry does not exist', async ({ page }) => {
	await page.goto(`${base}watch?entry=404`);
	await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Search the archive' })).toHaveAttribute('href', '/listings');
});
test('listings default to the language the viewer is learning, and lang=all lists every language', async ({ page }) => {
	const browse = () => page.evaluate(() => (window as any).queries.filter((query: any) => query.name === 'library:browse').at(-1).args);
	const language = page.getByRole('combobox', { name: 'Spoken language' });
	await page.goto(`${base}listings`);
	await expect(language).toHaveValue('');
	expect(await browse()).toEqual({ limit: 24, display: 'en' });
	await page.addInitScript(() => localStorage.setItem('learning-language', 'ja'));
	await page.goto(`${base}listings`);
	await expect(language).toHaveValue('ja');
	expect(await browse()).toEqual({ lang: 'ja', limit: 24, display: 'en' });
	await language.selectOption('');
	await page.getByRole('button', { name: 'Apply filters' }).click();
	await expect(page).toHaveURL(`${base}listings?lang=all`);
	await expect(language).toHaveValue('');
	expect(await browse()).toEqual({ limit: 24, display: 'en' });
	await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Moon', exact: true }) })).toContainText('French, Japanese');
});

test('a row says what each recording has in the chosen language, and the choice filters only when asked', async ({ page }) => {
	const moon = () => page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Moon', exact: true }) }).getByRole('cell').nth(3);
	const browse = () => page.evaluate(() => (window as any).queries.filter((q: any) => q.name === 'library:browse').at(-1).args);
	await page.goto(`${base}listings?lang=all`);
	await expect(moon()).toHaveText('French: Can be added · Japanese: Gloss');
	await page.getByRole('combobox', { name: 'Translated into' }).selectOption('de');
	await page.getByRole('button', { name: 'Apply filters' }).click();
	await expect(page).toHaveURL(/tr=de/);
	await expect(page.getByRole('columnheader').nth(3)).toHaveText('German');
	await expect(moon()).toHaveText('French: Subtitles · Gloss · Japanese: Can be added');
	expect(await browse()).not.toHaveProperty('translated');
	await page.getByRole('combobox', { name: 'Spoken language' }).selectOption('ja');
	await page.getByLabel('Already translated').check();
	await page.getByRole('button', { name: 'Apply filters' }).click();
	await expect(page).toHaveURL(/translated=1/);
	expect(await browse()).toMatchObject({ lang: 'ja', translated: 'de' });
	await page.goto(`${base}listings?lang=ja&tr=fr`);
	await expect(moon()).toHaveText('Can be added');
	await page.goto(`${base}listings?lang=ja&tr=ja`);
	await expect(moon()).toHaveText('—');
	await page.screenshot({ path: `${process.env.SHOT_DIR ?? '/tmp'}/listings.png`, fullPage: true });
});

test.describe('an en-US browser whose viewer reads Swedish', () => {
	test.use({ locale: 'en-US' });
	test('finds Swedish, then English, then a separator, at the head of the archive\'s Translated into list', async ({ page }) => {
		await page.addInitScript(() => localStorage.setItem('native-language', 'sv'));
		await page.goto(`${base}listings`);
		const list = page.locator('select[name="tr"]');
		await expect(list.locator('hr')).toHaveCount(1);
		// The viewer's own language, then the browser's other, though by name (English, Swedish; engelska, svenska) English
		// would come first; the separator after exactly those two.
		expect(await list.locator('option').evaluateAll((all) => all.slice(0, 2).map((o) => (o as HTMLOptionElement).value))).toEqual(['sv', 'en']);
		expect(await list.evaluate((s) => [...s.children].findIndex((c) => c.tagName === 'HR'))).toBe(2);
	});
});

test('the home page lists what was added last, in the language being learned', async ({ page }) => {
	await page.goto(`${base}home-test`);
	const added = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Recent additions', exact: true }) });
	await expect(added.getByRole('heading').getByRole('link')).toHaveAttribute('href', '/recent');
	// The title in the viewer's language first, where there is one, then the one it was added under.
	await expect(added.locator('ul').getByRole('link')).toHaveText(['Chainsmoker Cat | ヤニねこ · S01E01', 'Plain']);
	await expect(added.locator('ul').getByRole('link').first()).toHaveAttribute('href', '/entry/31');
	if (process.env.SHOT_DIR) await added.screenshot({ path: `${process.env.SHOT_DIR}/home.png` });
});
test('the home page filters what was added by the learning language only when learnsubs can be in it', async ({ page }) => {
	const recent = () => page.evaluate(() => (window as any).queries.filter((query: any) => query.name === 'library:recent').at(-1).args);
	await page.addInitScript(() => localStorage.setItem('learning-language', 'pl'));
	await page.goto(`${base}home-test`);
	const added = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Recent additions', exact: true }) });
	await expect(added.locator('ul').getByRole('link')).toHaveText(['Chainsmoker Cat | ヤニねこ · S01E01', 'Plain']);
	expect(await recent()).toEqual({ display: 'en' });
	await page.addInitScript(() => localStorage.setItem('learning-language', 'ja'));
	await page.goto(`${base}home-test`);
	await expect(added.locator('ul').getByRole('link')).toHaveText(['Chainsmoker Cat | ヤニねこ · S01E01']);
	expect(await recent()).toEqual({ lang: 'ja', display: 'en' });
});
test('the home page does not ask for the archive totals it does not show', async ({ page }) => {
	await page.goto(`${base}home-test`);
	await expect(page.getByRole('link', { name: 'Browse the archive' })).toHaveAttribute('href', '/listings');
	expect(await page.evaluate(() => (window as any).queries.map((query: any) => query.name))).not.toContain('entries:totals');
});

test('a language that can be added leads through the title and entry pages to /watch, carried along', async ({ page }) => {
	await page.goto(`${base}listings?lang=all&tr=ko`);
	const cell = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Moon', exact: true }) }).getByRole('cell').nth(3);
	await expect(cell.getByRole('link').first()).toHaveAttribute('href', '/library/film-1?gloss=ko');
	await page.goto(`${base}library/episode-1?gloss=ko`);
	await page.goto(`${base}library/series-1?gloss=ko`);
	await expect(page.getByRole('columnheader', { name: 'Korean' }).first()).toBeVisible();
	await page.goto(`${base}entry/99?gloss=ko`);
	await page.locator('input[type=file]').first().setInputFiles({ name: 'film.mkv', mimeType: 'video/x-matroska', buffer: Buffer.alloc(8192, 7) });
	await expect.poll(() => page.evaluate(() => location.pathname + location.search)).toBe('/watch?entry=99&gloss=ko');
});
test('a Taiwan gloss is carried as its tag, and the episodes\' column is named for its language', async ({ page }) => {
	await page.goto(`${base}library/series-1?gloss=zh-TW`);
	await expect(page.getByRole('columnheader', { name: 'Chinese', exact: true }).first()).toBeVisible();
	await expect(page.getByRole('columnheader', { name: 'Chinese (Taiwan)' })).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Voyagers', exact: true }).first()).toHaveAttribute('href', '/library/special-1?gloss=zh-TW');
	await withCopy(page, { rows: [known(42, 1)], subs: [JAPANESE_SUBS] });
	await page.goto(`${base}library/episode-1?gloss=zh-TW`);
	await dropCopy(page);
	await expect(yours(page, 42).getByRole('link', { name: 'Watch it' })).toHaveAttribute('href', '/watch?entry=42&gloss=zh-TW');
});

test('the original language is bold and first, and the others are marked dubs, in both language columns', async ({ page }) => {
	await page.goto(`${base}listings?lang=all&genre=Q130232&tr=de`);
	const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: '千と千尋の神隠し', exact: true }) });
	await expect(row.getByRole('cell').nth(2)).toHaveText('Japanese, French (dub)');
	await expect(row.getByRole('cell').nth(2).locator('strong')).toHaveText('Japanese');
	await expect(row.getByRole('cell').nth(3)).toHaveText('Japanese: Can be added · French (dub): Subtitles · Gloss');
	// A film with no known original stays plain.
	await page.goto(`${base}listings?lang=all&tr=de`);
	const moon = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Moon', exact: true }) });
	await expect(moon.getByRole('cell').nth(2)).toHaveText('French, Japanese');
	await expect(moon.getByRole('cell').nth(2).locator('strong')).toHaveCount(0);
	if (process.env.SHOT_DIR) await page.goto(`${base}listings?lang=all&genre=Q130232&tr=de`), await page.screenshot({ path: `${process.env.SHOT_DIR}/originals.png` });
});

test('a title page lists each recording with its sources and translations', async ({ page }) => {
	await page.goto(`${base}library/episode-1`);
	const row = page.locator('tr[data-entry="42"]').first();
	await expect(row).toContainText('Japanese');
	await expect(row).toContainText('Transcribed');
	await expect(row).toContainText('English gloss, German');
	// Each version's line starts with its mark, and says which are the viewer's after the label.
	// A row to a version: its line in the third cell, its translations in the fourth, beside it.
	const lines = (no: string) => page.locator(`tr[data-entry="${Number(no)}"] td.version`);
	const translations = (no: string) => page.locator(`tr[data-entry="${Number(no)}"] td.translations`);
	await expect(lines('0042').locator('.level-mark')).toHaveAttribute('data-level', '2');
	await expect(lines('0042')).toHaveText([/^\s*Transcribed \w+ \d+, \d+$/]);
	await expect(lines('0043')).toHaveCount(2);
	expect(await lines('0043').locator('.level-mark').evaluateAll((marks) => marks.map((m) => m.getAttribute('data-level')))).toEqual(['3', '1']);
	await expect(lines('0043')).toHaveText([/^\s*Supplied subtitles \w+ \d+, \d+ · Made by you$/, /^\s*Supplied subtitles \w+ \d+, \d+$/]);
	expect(await lines('0043').evaluateAll((divs) => divs.map((d) => [...d.childNodes].find((n) => n.textContent?.trim() || n.nodeType === Node.ELEMENT_NODE) === d.querySelector('.level-mark')))).toEqual([true, true]);
	// Each version's translations are on its own row, level with it.
	await expect(translations('0043')).toHaveCount(2);
	const tops = async (cells: ReturnType<typeof lines>) => cells.evaluateAll((tds) => tds.map((td) => Math.round(td.getBoundingClientRect().top)));
	expect(await tops(translations('0043'))).toEqual(await tops(lines('0043')));
	// What belongs to the whole recording is said once, across its rows.
	await expect(page.locator('tr[data-entry="43"]').first().getByRole('cell').first()).toHaveAttribute('rowspan', '2');
	if (process.env.SHOT_DIR) {
		await page.screenshot({ path: `${process.env.SHOT_DIR}/title.png`, fullPage: true });
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.screenshot({ path: `${process.env.SHOT_DIR}/title-dark.png`, fullPage: true });
	}
});

test('series pages show available seasons and episodes, leading to each preserved version link', async ({ page }, testInfo) => {
	await page.goto(`${base}library/series-1`);
	await expect(page.getByRole('heading', { name: 'Voyagers', exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Specials', exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Add a learnsub for this series' })).toHaveAttribute('href', '/get?series=series-1');
	await expect(page.getByRole('heading', { name: 'Season 1', exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Season 2', exact: true })).toHaveCount(0);
	const specials = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Specials', exact: true }) });
	await expect(specials.getByRole('link', { name: 'Voyagers', exact: true })).toHaveAttribute('href', '/library/special-1');
	const firstSeason = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Season 1', exact: true }) });
	const episodeLink = firstSeason.getByRole('link', { name: 'Voyagers', exact: true });
	await expect(episodeLink).toHaveAttribute('href', '/library/episode-1');
	const episodeRow = firstSeason.getByRole('row').filter({ has: page.getByRole('link', { name: 'Voyagers', exact: true }) });
	await expect(episodeRow).toContainText('French, Japanese');
	await expect(episodeRow.getByRole('cell').last()).toHaveText('2');
	// The best version an episode has, as its mark alone.
	await expect(episodeRow.locator('[data-level]')).toHaveAttribute('data-level', '3');
	await expect(specials.getByRole('row').filter({ has: page.getByRole('link', { name: 'Voyagers', exact: true }) }).locator('[data-level]')).toHaveAttribute('data-level', '2');
	if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/series.png`, fullPage: true });
	await page.screenshot({ path: testInfo.outputPath('library-series-desktop.png'), fullPage: true });
	await episodeLink.click();
	await expect(page.getByRole('heading', { name: 'Voyagers', exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'View series' })).toHaveAttribute('href', '/library/series-1');
	await expect(page.getByText('Season 1, episode 1', { exact: false })).toBeVisible();
	await expect(page.locator('#entry-42')).toContainText('0042');
	await expect(page.locator('#entry-42')).toContainText('Japanese');
	await expect(page.locator('#entry-43')).toContainText('French');
	await expect(page.getByRole('link', { name: '0042', exact: true })).toHaveCount(0); // a recording's number is not a link: this is its page
	await page.setViewportSize({ width: 390, height: 844 });
	await page.screenshot({ path: testInfo.outputPath('library-episode-mobile.png'), fullPage: true });
});

test('admin can explicitly use a provider alias as a romanized title', async ({ page }) => {
 await page.goto(`${base}admin-test`);
 await page.getByRole('button', { name: 'Identify', exact: true }).click();
 await page.getByText('Choose a romanized title from provider aliases', { exact: true }).click();
 await page.getByRole('combobox', { name: 'Romanization of 千と千尋の神隠し' }).selectOption({ label: 'Sen to Chihiro no Kamikakushi (en)' });
 const identityReads = () => adminCalls.filter(c => c.fn === 'library.entryIdentity').length, before = identityReads();
 await page.getByRole('button', { name: 'Save romanized title', exact: true }).click();
 await expect(page.getByText('Romanized title saved.', { exact: true })).toHaveAttribute('role', 'status');
 await expect.poll(identityReads).toBeGreaterThan(before);
 expect(adminCalls.find(c => c.fn === 'library.setRomanization')?.args).toEqual({ entryId: 'entry-admin', language: 'ja', title: '千と千尋の神隠し', alias: { language: 'en', text: 'Sen to Chihiro no Kamikakushi' } });
});

test('an entry page counts from its first source, and shows what it can with no layers', async ({ page }) => {
 await page.goto(`${base}entry/99`);
 await expect(page.locator('.facts')).toContainText('1,200 spoken · 900 English gloss · 800 French');
 await expect(page.locator('.facts')).toContainText('7,000');
 await expect(page.locator('.facts')).toContainText('Transcript');
 await page.addInitScript(() => { (window as any).entryLayers = [{ _id: 's1', kind: 'subtitles', level: 3, mine: false, createdAt: 1, cues: 5, words: 6, translations: [] }]; });
 await page.reload();
 await expect(page.locator('.facts')).toContainText('5 spoken');
 await expect(page.locator('.facts')).not.toContainText('5 spoken ·');
 await expect(page.locator('.facts')).not.toContainText('Transcript');
 await page.addInitScript(() => { (window as any).entryLayers = []; });
 await page.reload();
 await expect(page.getByRole('heading', { name: '千と千尋の神隠し', exact: true })).toBeVisible();
 await expect(page.locator('.facts')).not.toContainText('spoken');
});

test('an entry says it had no subtitles only when it has one source', async ({ page }) => {
 const said = page.getByText('Speech recognition (the film had no', { exact: false });
 await page.goto(`${base}entry/99`);
 await expect(said).toBeVisible();
 await page.addInitScript(() => { (window as any).entryLayers = [{ _id: 's1', kind: 'transcript', level: 2, mine: false, createdAt: 1, cues: 1200, words: 7000, translations: [] }, { _id: 's2', kind: 'subtitles', level: 3, mine: false, createdAt: 2, cues: 900, words: 6000, translations: [] }]; });
 await page.reload();
 await expect(page.getByText('7,000', { exact: false })).toBeVisible();
 await expect(said).toHaveCount(0);
});

test('an entry with several sources lists each with its kind, date, translations and words', async ({ page }) => {
 await page.addInitScript(() => { (window as any).entryLayers = [
  { _id: 's1', kind: 'transcript', level: 2, mine: false, createdAt: new Date(2026, 2, 15, 12).getTime(), cues: 1200, words: 7000, translations: [{ _id: 't1', kind: 'gloss', language: 'en', cues: 900, createdAt: 1 }] },
  { _id: 's2', kind: 'subtitles', level: 3, mine: true, createdAt: new Date(2026, 3, 20, 12).getTime(), cues: 300, words: 2500, translations: [{ _id: 't2', kind: 'gloss', language: 'fr', cues: 290, createdAt: 2 }] }]; });
 await page.goto(`${base}entry/99`);
 const facts = page.locator('.facts');
 const versions = facts.locator('dt:has(> .level-mark)');
 await expect(versions).toHaveText(['Transcribed Mar 15, 2026', 'Supplied subtitles Apr 20, 2026 · Made by you']);
 expect(await versions.locator('.level-mark').evaluateAll((marks) => marks.map((m) => m.getAttribute('data-level')))).toEqual(['2', '3']);
 await expect(facts).toContainText('Transcribed Mar 15, 2026');
 await expect(facts).toContainText('1,200 spoken · 900 English gloss');
 await expect(facts).toContainText('7,000');
 await expect(facts).toContainText('Supplied subtitles Apr 20, 2026');
 await expect(facts).toContainText('300 spoken · 290 French gloss');
 await expect(facts).toContainText('2,500');
 await expect(facts).not.toContainText('Subtitle cues');
 await expect(facts).not.toContainText('Transcript');
 if (process.env.SHOT_DIR) {
  await page.screenshot({ path: `${process.env.SHOT_DIR}/entry.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: `${process.env.SHOT_DIR}/entry-dark.png`, fullPage: true });
 }
});

test('entry links show the current romanized and translated titles', async ({ page }) => {
 await page.goto(`${base}entry/99`);
 await expect(page.getByRole('heading', { name: '千と千尋の神隠し', exact: true })).toBeVisible();
 await expect(page.getByText('Sen to Chihiro no Kamikakushi', { exact: true })).toBeVisible();
 await expect(page.getByText('Spirited Away', { exact: true })).toBeVisible();
});
