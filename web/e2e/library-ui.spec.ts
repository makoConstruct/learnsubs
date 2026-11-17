import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

let directory: string, base: string, server: ViteDevServer;
let pageErrors: string[];
let adminCalls: { fn: string; args: Record<string, unknown> }[];
const film = { id: 'film-1', kind: 'movie', title: 'Moon', entryCount: 2, languages: ['fr', 'ja'], href: '/library/film-1',
	pairs: [{ spoken: 'fr', works: 1, translations: [{ language: 'de', subtitles: 1, gloss: 1, any: 1 }] }, { spoken: 'ja', works: 1, translations: [{ language: 'en', subtitles: 0, gloss: 1, any: 1 }] }] };
const legacy = { id: 'legacy-1', kind: 'unresolved', title: 'Legacy title', entryCount: 1, languages: ['ja'], href: '/entry/99' };
const genre = { id: 'Q130232', labels: [{ language: 'en', text: 'Drama' }] };
const metadata = { qid: 'Q155653', kind: 'movie', titles: [{ language: 'ja', text: '千と千尋の神隠し', native: true, romanizations: [{ text: 'Sen to Chihiro no Kamikakushi', language: 'ja', source: 'wikidata', property: 'P2125', scheme: 'Revised Hepburn' }] }, { language: 'en', text: 'Spirited Away' }], aliases: [{ language: 'en', text: 'Sen to Chihiro no Kamikakushi' }], descriptions: [{ language: 'en', text: '2001 animated film' }], years: [2001], genres: [genre], countries: [{ id: 'Q17', labels: [{ language: 'en', text: 'Japan' }] }], creators: [], runtimes: [], animated: true, fetchedAt: 1 };
const nativeFilm = { ...film, id: 'film-native', title: '千と千尋の神隠し', metadata, href: '/library/film-native', entries: [], seasons: [] };
const adminEntry = { _id: 'entry-admin', no: 99, title: 'Spirited Away', year: 2001, lang: 'ja' };
const recording = { _id: 'entry-1', _creationTime: 1, no: 42, title: 'Voyagers', minutes: 25, lang: 'ja', words: 1200, workId: 'episode-1',
	sources: [{ _id: 'source-1', kind: 'transcript', level: 2, mine: false, createdAt: 1793500000000, translations: [{ kind: 'gloss', language: 'en' }, { kind: 'subtitles', language: 'de' }] }] };
const episode = { id: 'episode-1', kind: 'episode', title: 'Voyagers', entryCount: 2, languages: ['fr', 'ja'], href: '/library/episode-1', seriesId: 'series-1', seasonNumber: 1, episodeNumber: 1, entries: [recording, { ...recording, _id: 'entry-2', no: 43, lang: 'fr', minutes: 24, words: 900,
	sources: [{ ...recording.sources[0], _id: 'source-2', kind: 'subtitles', level: 3, mine: true }, { ...recording.sources[0], _id: 'source-3', kind: 'subtitles', level: 1, mine: false, createdAt: 1793600000000 }] }], seasons: [] };
const special = { ...episode, id: 'special-1', seasonNumber: 0, entryCount: 1, languages: ['ja'], href: '/library/special-1', entries: [recording] };
const series = { id: 'series-1', kind: 'series', title: 'Voyagers', entryCount: 3, languages: ['fr', 'ja'], href: '/library/series-1', entries: [], seasons: [{ seasonNumber: 0, episodes: [special] }, { seasonNumber: 1, episodes: [episode] }] };
const fixtures = { facets: { kinds: ['movie', 'series', 'episode', 'unresolved'], languages: ['fr', 'ja'], genres: [genre] }, first: { items: [film, legacy], nextCursor: 'film-1' }, second: { items: [{ ...film, id: 'film-2', title: 'Moon: second page', href: '/library/film-2' }], nextCursor: null }, works: { 'series-1': series, 'episode-1': episode, 'film-native': nativeFilm }, nativeFilm, adminEntry, metadata };
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-library-ui-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	const fake = join(directory, 'convex-client.js');
	const router = join(directory, 'router.svelte.js');
	const env = join(directory, 'env.js');
	writeFileSync(env, `export const PUBLIC_CONVEX_URL='http://127.0.0.1:3210';`);
	writeFileSync(router, `export const page = $state({url:new URL(location.href),params:{id:location.pathname.split('/').at(-1),no:location.pathname.split('/').at(-1)}});
const sync = () => {page.url=new URL(location.href);page.params={id:location.pathname.split('/').at(-1)};};
addEventListener('popstate',sync); export async function goto(href){history.pushState({},'',href);sync();}`);
	writeFileSync(join(directory, 'routes.js'), `import {mount} from 'svelte'; import '/src/app.css'; import Browse from '/src/routes/listings/+page.svelte'; import Work from '/src/routes/library/[id]/+page.svelte'; import Admin from '/src/lib/library/LibraryAdmin.svelte'; import Entry from '/src/routes/entry/[no]/+page.svelte'; import Watch from '/src/routes/watch/+page.svelte'; import Home from '/src/routes/+page.svelte'; window.queries=[];mount(location.pathname==='/home-test'?Home:location.pathname.startsWith('/listings')?Browse:location.pathname==='/admin-test'?Admin:location.pathname.startsWith('/entry/')?Entry:location.pathname==='/watch'?Watch:Work,{target:document.querySelector('#app')});`);
	writeFileSync(fake, `import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js';
const fixtures=${JSON.stringify(fixtures)};
export const useQuery=(reference,args)=>({get data(){const name=getFunctionName(reference),a=typeof args==='function'?args():args;window.queries??=[];window.queries.push({name,args:a});
 if(a==='skip'||window.failing?.includes(name))return undefined; if(name==='compatibility:status')return null; if(name==='entries:byNo'&&a.no===404)return null; if(name==='entries:byNo')return {...fixtures.adminEntry,_creationTime:window.entryCreated??1,title:'千と千尋の神隠し',media:{titles:fixtures.metadata.titles},minutes:125,words:1}; if(name==='entries:layers')return {sources:window.entryLayers??[{_id:'s1',kind:'transcript',level:2,mine:false,createdAt:1,cues:1200,words:7000,translations:[{_id:'t1',kind:'gloss',language:'en',cues:900,createdAt:1},{_id:'t2',kind:'subtitles',language:'fr',cues:800,createdAt:1}]}]}; if(name==='entries:totals')return {count:4}; if(name==='library:facets')return fixtures.facets;
 if(name==='library:browse')return a.q==='gap'?{items:[],nextCursor:'film-1'}:a.q==='nothing'?{items:[],nextCursor:null}:a.genre?{items:[fixtures.nativeFilm],nextCursor:null}:a.cursor?fixtures.second:fixtures.first;
 if(name==='library:work')return fixtures.works[a.id]??null;
 if(name==='library:recent')return [{_id:'e2',no:31,title:'ヤニねこ · S01E01',lang:'ja',addedAt:1793500000000,localized:'Chainsmoker Cat'},{_id:'e1',no:30,title:'Plain',lang:'en',addedAt:1793400000000}].filter(e=>!a.lang||e.lang===a.lang);
 if(a==='skip')return undefined;
 if(name==='identity:suggest')return [];
 if(name==='identity:playable')return null;
 if(name==='metadata:results')return {status:'done',candidates:[fixtures.metadata]};
 throw new Error('Unexpected query '+name);},isLoading:false,get error(){return window.failing?.includes(getFunctionName(reference))?new Error('The server is down.'):undefined;}});
export const useConvexClient=()=>({mutation:async(reference,args)=>{const name=getFunctionName(reference);window.mutations??=[];window.mutations.push({name,args});if(name==='metadata:request')return 'lookup';throw new Error('Unexpected mutation '+name);}});
`);
	server = await createServer({ configFile: false, root: resolve('.'), tsconfig: join(directory, 'tsconfig.json'),
		cacheDir: join(directory, 'vite'), plugins: [svelte({ configFile: false })],
		resolve: { dedupe: ['svelte', 'convex'], alias: { 'convex-svelte': fake, '$app/state': router, '$app/navigation': router, '$app/env/public': env }, conditions: ['browser'] },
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
test('the archive page is called Archive, once', async ({ page }) => {
	await page.goto(`${base}listings`);
	await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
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

test('the home page lists what was added last, in the language being learned', async ({ page }) => {
	await page.goto(`${base}home-test`);
	const added = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Recent additions', exact: true }) });
	await expect(added.getByRole('link')).toHaveText(['ヤニねこ · S01E01 | Chainsmoker Cat', 'Plain']);
	await expect(added.getByRole('link').first()).toHaveAttribute('href', '/entry/31');
	await expect(added).toContainText('Chainsmoker Cat');
	if (process.env.SHOT_DIR) await added.screenshot({ path: `${process.env.SHOT_DIR}/home.png` });
});
test('the home page filters what was added by the learning language only when learnsubs can be in it', async ({ page }) => {
	const recent = () => page.evaluate(() => (window as any).queries.filter((query: any) => query.name === 'library:recent').at(-1).args);
	await page.addInitScript(() => localStorage.setItem('learning-language', 'it'));
	await page.goto(`${base}home-test`);
	const added = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Recent additions', exact: true }) });
	await expect(added.getByRole('link')).toHaveText(['ヤニねこ · S01E01 | Chainsmoker Cat', 'Plain']);
	expect(await recent()).toEqual({ display: 'en' });
	await page.addInitScript(() => localStorage.setItem('learning-language', 'ja'));
	await page.goto(`${base}home-test`);
	await expect(added.getByRole('link')).toHaveText(['ヤニねこ · S01E01 | Chainsmoker Cat']);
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
	await expect(page.getByRole('link', { name: '0042', exact: true }).first()).toHaveAttribute('href', '/entry/42?gloss=ko');
	await page.goto(`${base}library/series-1?gloss=ko`);
	await expect(page.getByRole('columnheader', { name: 'Korean' }).first()).toBeVisible();
	await page.goto(`${base}entry/99?gloss=ko`);
	await page.locator('input[type=file]').first().setInputFiles({ name: 'film.mkv', mimeType: 'video/x-matroska', buffer: Buffer.alloc(8192, 7) });
	await expect.poll(() => page.evaluate(() => location.pathname + location.search)).toBe('/watch?entry=99&gloss=ko');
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
	const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: '0042' }) }).first();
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
	await page.screenshot({ path: testInfo.outputPath('library-series-desktop.png'), fullPage: true });
	await episodeLink.click();
	await expect(page.getByRole('heading', { name: 'Voyagers', exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'View series' })).toHaveAttribute('href', '/library/series-1');
	await expect(page.getByText('Season 1, episode 1', { exact: false })).toBeVisible();
	await expect(page.getByRole('link', { name: '0042', exact: true })).toHaveAttribute('href', '/entry/42');
	await expect(page.getByRole('link', { name: '0043', exact: true })).toHaveAttribute('href', '/entry/43');
	await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: '0042', exact: true }) })).toContainText('Japanese');
	await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: '0043', exact: true }) })).toContainText('French');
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
