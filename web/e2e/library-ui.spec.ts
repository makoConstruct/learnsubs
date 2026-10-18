import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

let directory: string, base: string, server: ViteDevServer;
let pageErrors: string[];
const credit = { name: 'TMDB', url: 'https://www.themoviedb.org', text: 'This product uses the TMDB API but is not endorsed or certified by TMDB.', imageBaseUrl: 'https://image.tmdb.org/t/p/w500' };
const film = { id: 'film-1', kind: 'movie', title: 'Moon', titleSrc: '月', year: 2009, overview: 'A lunar archive fixture.', genres: ['Drama'], countries: ['GB'], entryCount: 2, languages: ['fr', 'ja'], href: '/library/film-1' };
const legacy = { id: 'legacy-1', kind: 'unresolved', title: 'Legacy title', year: 1988, overview: '', genres: [], countries: [], entryCount: 1, languages: ['ja'], href: '/entry/99' };
const edition = { _id: 'entry-1', _creationTime: 1, no: 42, title: 'Arrival', edition: 'Blu-ray', minutes: 25, lang: 'ja', srcCues: 100, enCues: 102, words: 1200, workId: 'episode-1', search: 'Arrival Blu-ray' };
const episode = { id: 'episode-1', _id: 'episode-1', _creationTime: 1, provider: 'tmdb', providerId: 20, kind: 'episode', title: 'Arrival', year: 2002, overview: 'The available opening episode.', aliases: [], genres: ['Drama'], countries: ['JP'], entryCount: 2, languages: ['fr', 'ja'], href: '/library/episode-1', seriesId: 'series-1', seasonNumber: 1, episodeNumber: 1, updatedAt: 1, search: 'Arrival', entries: [edition, { ...edition, _id: 'entry-2', no: 43, edition: 'DVD', lang: 'fr', minutes: 24, words: 900 }], seasons: [], attribution: credit };
const special = { ...episode, id: 'special-1', _id: 'special-1', providerId: 21, title: 'Before arrival', seasonNumber: 0, entryCount: 1, languages: ['ja'], href: '/library/special-1', entries: [edition] };
const series = { id: 'series-1', _id: 'series-1', _creationTime: 1, provider: 'tmdb', providerId: 10, kind: 'series', title: 'Voyagers', titleSrc: '旅人', year: 2002, overview: 'Available adventures in the archive.', aliases: [], genres: ['Drama'], countries: ['JP'], entryCount: 3, languages: ['fr', 'ja'], href: '/library/series-1', updatedAt: 1, search: 'Voyagers', entries: [], seasons: [{ seasonNumber: 0, episodes: [special] }, { seasonNumber: 1, episodes: [episode] }], attribution: credit };
const fixtures = { facets: { kinds: ['movie', 'series', 'unresolved'], languages: ['fr', 'ja'], genres: ['Drama'], countries: ['GB', 'JP'], years: [2009, 2002, 1988], decades: [2000, 1980], attribution: credit }, first: { items: [film, legacy], nextCursor: 'film-1' }, second: { items: [{ ...film, id: 'film-2', title: 'Moon: second page', href: '/library/film-2' }], nextCursor: null }, works: { 'series-1': series, 'episode-1': episode } };
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-library-ui-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	const fake = join(directory, 'convex-client.js');
	writeFileSync(join(directory, 'mount.js'), `import {mount} from 'svelte'; import Picker from '/src/lib/library/MetadataPicker.svelte'; window.calls=[];window.selected=null;window.unresolved=false;mount(Picker,{target:document.querySelector('#app'),props:{initialTitle:'Moon',onselect:s=>window.selected=s,onunresolved:()=>window.unresolved=true}});`);
	const router = join(directory, 'router.svelte.js');
	writeFileSync(router, `export const page = $state({url:new URL(location.href),params:{id:location.pathname.split('/').at(-1)}});
const sync = () => {page.url=new URL(location.href);page.params={id:location.pathname.split('/').at(-1)};};
addEventListener('popstate',sync); export async function goto(href){history.pushState({},'',href);sync();}`);
	writeFileSync(join(directory, 'routes.js'), `import {mount} from 'svelte'; import '/src/app.css'; import Browse from '/src/routes/listings/+page.svelte'; import Work from '/src/routes/library/[id]/+page.svelte'; window.queries=[];mount(location.pathname.startsWith('/listings')?Browse:Work,{target:document.querySelector('#app')});`);
	writeFileSync(fake, `import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js';
import {ConvexError} from 'convex/values';
const fixtures=${JSON.stringify(fixtures)};
export const useQuery=(reference,args)=>({get data(){const name=getFunctionName(reference),a=typeof args==='function'?args():args;window.queries??=[];window.queries.push({name,args:a});
 if(name==='entries:totals')return {count:4}; if(name==='library:facets')return fixtures.facets;
 if(name==='library:browse')return a.q==='nothing'?{items:[],nextCursor:null}:a.cursor?fixtures.second:fixtures.first;
 if(name==='library:work')return fixtures.works[a.id]??null;
 throw new Error('Unexpected query '+name);},isLoading:false,error:undefined});
export const useConvexClient = () => ({action: async (reference, args) => {
 const name=getFunctionName(reference); window.calls.push({name,args});
 if(window.fail) { const error=new ConvexError('TMDB metadata is unavailable. You can continue without identifying this title.'); error.message='[CONVEX A(metadata:search)] [Request ID: fixture] Server Error Called by client'; throw error; }
 if(window.unexpectedFailure) throw new Error('[CONVEX A(metadata:search)] Server Error Called by client');
 if(name==='metadata:search') return [{provider:'tmdb',kind:args.kind,providerId:10,title:args.q,year:2001,overview:'A title to confirm.'}];
 if(name==='metadata:seasons') return [{seasonNumber:0,title:'Specials',episodeCount:1},{seasonNumber:1,title:'Season One',episodeCount:1}];
 if(name==='metadata:episodes') return [{provider:'tmdb',kind:'episode',providerId:20,title:'Arrival',year:2002,overview:'Episode description.',seriesProviderId:args.seriesProviderId,seasonNumber:args.seasonNumber,episodeNumber:1}];
 if(name==='metadata:resolve') { if(window.delay) await new Promise(r=>window.release=r); return 'canonical-work'; }
 throw new Error('Unexpected endpoint '+name);
}});`);
	server = await createServer({ configFile: false, root: resolve('.'), tsconfig: join(directory, 'tsconfig.json'),
		cacheDir: join(directory, 'vite'), plugins: [svelte({ configFile: false })],
		resolve: { dedupe: ['svelte', 'convex'], alias: { 'convex-svelte': fake, '$app/state': router, '$app/navigation': router }, conditions: ['browser'] },
		server: { host: '127.0.0.1', port: 0, hmr: false, ws: false, fs: { allow: [resolve('..'), directory] } } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });

test.beforeEach(async ({ page }) => {
	pageErrors = [];
	page.on('pageerror', error => pageErrors.push(error.message));
	await page.route('**/metadata-test', route => route.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="/@fs/${directory}/mount.js"></script>` }));
	await page.route(/\/listings(?:\?.*)?$|\/library\/[^/?]+(?:\?.*)?$/, route => route.request().isNavigationRequest() ? route.fulfill({ contentType: 'text/html', body: `<main class="wrap"><div id="app"></div></main><script type="module" src="/@fs/${directory}/routes.js"></script>` }) : route.continue());
	await page.goto(`${base}metadata-test`);
});
test.afterEach(() => { expect(pageErrors).toEqual([]); });

test('confirms a film explicitly and invalidates it when the search changes', async ({ page }) => {
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('button', { name: 'Moon (2001)' }).click();
	expect(await page.evaluate(() => (window as any).selected)).toBeNull();
	await page.getByRole('button', { name: 'Confirm film' }).click();
	await expect(page.getByRole('status')).toHaveText('Title confirmed.');
	expect(await page.evaluate(() => (window as any).selected)).toEqual({ workId: 'canonical-work', title: 'Moon', year: 2001 });
	await page.getByRole('searchbox').fill('Another title');
	expect(await page.evaluate(() => (window as any).selected)).toBeNull();
});

test('chooses specials and confirms the exact episode hierarchy', async ({ page }) => {
	await page.getByRole('radio', { name: 'TV / anime episode' }).check();
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('button', { name: 'Moon (2001)' }).click();
	await page.getByLabel('Season', { exact: true }).selectOption('0');
	await page.getByRole('button', { name: 'Episode 1: Arrival (2002)' }).click();
	await page.getByRole('button', { name: 'Confirm episode' }).click();
	await expect(page.getByRole('status')).toHaveText('Title confirmed.');
	expect(await page.evaluate(() => (window as any).calls.at(-1))).toEqual({ name: 'metadata:resolve', args: {kind:'episode',providerId:20,seriesProviderId:10,seasonNumber:0,episodeNumber:1} });
});

test('provider failure permits explicit unresolved creation', async ({ page }) => {
	await page.evaluate(() => { (window as any).fail = true; });
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByRole('alert')).toHaveText('TMDB metadata is unavailable. You can continue without identifying this title.');
	await page.getByRole('button', { name: 'Continue without identifying this title' }).click();
	await expect(page.getByRole('status')).toHaveText('Continuing without an identified title.');
	expect(await page.evaluate(() => ({ selected: (window as any).selected, unresolved: (window as any).unresolved }))).toEqual({selected:null,unresolved:true});
});

test('unexpected backend errors give a readable recovery message', async ({ page }) => {
	await page.evaluate(() => { (window as any).unexpectedFailure = true; });
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByRole('alert')).toHaveText('Metadata could not be loaded. Try again or continue without identifying this title.');
});

test('late confirmation cannot override an explicit unresolved decision', async ({ page }) => {
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('button', { name: 'Moon (2001)' }).click();
	await page.evaluate(() => { (window as any).delay = true; });
	await page.getByRole('button', { name: 'Confirm film' }).click();
	await page.getByRole('button', { name: 'Continue without identifying this title' }).click();
	await page.evaluate(() => { (window as any).release(); });
	await expect(page.getByRole('status')).toHaveText('Continuing without an identified title.');
	expect(await page.evaluate(() => (window as any).selected)).toBeNull();
});

test('restores browse filters from the URL, keeps them through pagination, and links legacy entries', async ({ page }, testInfo) => {
	const query = 'q=Moon&kind=movie&lang=ja&genre=Drama&country=GB&year=2009&decade=2000';
	await page.goto(`${base}listings?${query}`);
	await expect(page.getByRole('searchbox', { name: 'Search the archive' })).toHaveValue('Moon');
	await expect(page.getByRole('combobox', { name: 'Kind', exact: true })).toHaveValue('movie');
	await expect(page.getByRole('combobox', { name: 'Learnsub language' })).toHaveValue('ja');
	await expect(page.getByRole('combobox', { name: 'Genre', exact: true })).toHaveValue('Drama');
	await expect(page.getByRole('combobox', { name: 'Country', exact: true })).toHaveValue('GB');
	await expect(page.getByRole('combobox', { name: 'Year', exact: true })).toHaveValue('2009');
	await expect(page.getByRole('combobox', { name: 'Decade', exact: true })).toHaveValue('2000');
	expect(await page.evaluate(() => (window as any).queries.filter((query: any) => query.name === 'library:browse').at(-1).args)).toEqual({q:'Moon',kind:'movie',lang:'ja',genre:'Drama',country:'GB',year:2009,decade:2000,limit:24});
	await expect(page.getByRole('link', { name: 'Moon', exact: true })).toHaveCount(1);
	await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Moon', exact: true }) }).getByRole('cell').last()).toHaveText('2');
	await expect(page.getByRole('link', { name: 'Legacy title' })).toHaveAttribute('href', '/entry/99');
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
	await page.getByRole('combobox', { name: 'Learnsub language' }).selectOption('fr');
	await page.getByRole('button', { name: 'Apply filters' }).click();
	await expect(page).toHaveURL(`${base}listings?q=nothing&lang=fr`);
	await expect(page.getByText('No titles match these filters.')).toBeVisible();
	await expect(page.getByRole('link', { name: '← Previous' })).toHaveCount(0);
	await page.goBack();
	await expect(page.getByRole('searchbox', { name: 'Search the archive' })).toHaveValue('Moon');
	await expect(page.getByRole('combobox', { name: 'Learnsub language' })).toHaveValue('ja');
	await expect(page.getByRole('link', { name: 'Moon: second page' })).toBeVisible();
	await page.goForward();
	await expect(page.getByRole('searchbox', { name: 'Search the archive' })).toHaveValue('nothing');
	await expect(page.getByRole('combobox', { name: 'Learnsub language' })).toHaveValue('fr');
	await expect(page.getByText('No titles match these filters.')).toBeVisible();
});

test('series pages show available seasons and episodes, leading to each preserved version link', async ({ page }, testInfo) => {
	await page.goto(`${base}library/series-1`);
	await expect(page.getByRole('heading', { name: 'Voyagers', exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Specials', exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Season 1', exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Season 2', exact: true })).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Before arrival', exact: true })).toHaveAttribute('href', '/library/special-1');
	const episodeRow = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Arrival', exact: true }) });
	await expect(episodeRow).toContainText('FR, JA');
	await expect(episodeRow.getByRole('cell').last()).toHaveText('2');
	await page.screenshot({ path: testInfo.outputPath('library-series-desktop.png'), fullPage: true });
	await page.getByRole('link', { name: 'Arrival', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Arrival', exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: 'View series' })).toHaveAttribute('href', '/library/series-1');
	await expect(page.getByText('Season 1, episode 1', { exact: false })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Blu-ray', exact: true })).toHaveAttribute('href', '/entry/42');
	await expect(page.getByRole('link', { name: 'DVD', exact: true })).toHaveAttribute('href', '/entry/43');
	await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Blu-ray', exact: true }) })).toContainText('JA');
	await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: 'DVD', exact: true }) })).toContainText('FR');
	await page.setViewportSize({ width: 390, height: 844 });
	await page.screenshot({ path: testInfo.outputPath('library-episode-mobile.png'), fullPage: true });
});
