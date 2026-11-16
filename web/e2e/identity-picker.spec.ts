import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
let directory: string, base: string, server: ViteDevServer;
test.beforeAll(async () => {
 directory = mkdtempSync(join(tmpdir(), 'learnsubs-identity-'));
 const fixture=(name:string,source:string)=>{const p=join(directory,name);writeFileSync(p,source);return p;};
 const client=fixture('client.js', `import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js';
 export const useQuery=(ref,args)=>({get data(){const a=typeof args==='function'?args():args;if(a==='skip')return undefined;const name=getFunctionName(ref);if(name==='metadata:results')return window.result??{status:'done',candidates:[]};if(name==='identity:suggest')return window.suggestions??[];if(name==='identity:playable')return 'existing-episode';return [];},isLoading:false});
 export const useConvexClient=()=>({mutation:async(ref,args)=>{window.calls.push({name:getFunctionName(ref),args});if(window.delay)await new Promise(r=>window.release=r);if(window.fail)throw new Error('Provider unavailable');return 'lookup-id';}});`);
 fixture('mount.js', `import {mount} from 'svelte';import Picker from '/src/lib/library/IdentityPicker.svelte';window.calls=[];window.selected=null;mount(Picker,{target:document.querySelector('#app'),props:{initialTitle:'Moon',initialYear:2009,initialKind:'movie',...(window.hints??{}),onselect:s=>window.selected=s}});`);
 server=await createServer({configFile:false,root:resolve('.'),tsconfig:fixture('tsconfig.json','{}'),cacheDir:join(directory,'vite'),plugins:[svelte({configFile:false})],resolve:{dedupe:['svelte','convex'],conditions:['browser'],alias:{'convex-svelte':client}},server:{host:'127.0.0.1',port:0,hmr:false,ws:false,fs:{allow:[resolve('..'),directory]}}});
 await server.listen();base=server.resolvedUrls!.local[0];
});
test.afterAll(async()=>{await server?.close();rmSync(directory,{recursive:true,force:true});});
test.beforeEach(async({page})=>{
 await page.route('**/identity-test',r=>r.fulfill({contentType:'text/html',body:`<div id="app"></div><script type="module" src="/@fs/${directory}/mount.js"></script>`}));
});
const moon={qid:'Q1',kind:'movie',titles:[{language:'en',text:'Moon',native:true}],aliases:[],descriptions:[],years:[2009],genres:[],countries:[],creators:[],runtimes:[],fetchedAt:1};
test('searches on load and preselects the only title match without a separate confirmation or write',async({page})=>{
 await page.addInitScript(m=>{(window as any).result={status:'done',candidates:[m]};},moon);await page.goto(`${base}identity-test`);
 await expect(page.getByText('Ready to create:')).toBeVisible();
 expect(await page.evaluate(()=>(window as any).selected.draft)).toMatchObject({qid:'Q1',kind:'movie'});
 expect(await page.evaluate(()=>(window as any).calls.map((c:any)=>c.name))).toEqual(['metadata:request']);
});
test('asks which of several matches it is, selects on a click anywhere in a result, and allows none of those',async({page})=>{
 await page.addInitScript(m=>{(window as any).result={status:'done',candidates:[m,{...m,qid:'Q2',descriptions:[{language:'en',text:'The remake'}]}]};},moon);await page.goto(`${base}identity-test`);
 await expect(page.getByRole('alert')).toContainText('Is it one of these?');
 await expect(page.getByRole('button',{name:/Choose Moon/})).toHaveCount(2);
 expect(await page.evaluate(()=>(window as any).selected)).toBeNull();
 await page.getByText('The remake').click();
 expect(await page.evaluate(()=>(window as any).selected.draft.qid)).toBe('Q2');
 await page.getByRole('button',{name:'Change selection',exact:true}).click();
 await page.getByRole('button',{name:'No, it’s none of those',exact:true}).click();
 expect(await page.evaluate(()=>(window as any).selected.draft)).toMatchObject({title:'Moon',unverified:true});
});
test('keeps missing episode numbers blank and allows specials only after explicit input',async({page})=>{
 await page.addInitScript(()=>{(window as any).hints={initialKind:'series',initialEpisodeNumber:2};});await page.goto(`${base}identity-test`);
 await expect(page.getByLabel('Season',{exact:true})).toHaveValue('');
 await page.getByRole('button',{name:'Continue without a match',exact:true}).click();
 expect(await page.evaluate(()=>(window as any).selected)).toBeNull();
 await page.getByLabel('Season',{exact:true}).fill('0');
 expect(await page.evaluate(()=>(window as any).selected.draft)).toMatchObject({seasonNumber:0,episodeNumber:2,unverified:true});
});
test('ignores late lookup results after editing or choosing manual identity',async({page})=>{
 await page.addInitScript(m=>{(window as any).delay=true;(window as any).result={status:'done',candidates:[m]};},moon);await page.goto(`${base}identity-test`);
 await expect.poll(()=>page.evaluate(()=>typeof (window as any).release)).toBe('function');
 await page.getByLabel('Film title',{exact:true}).fill('Changed');
 await page.getByRole('button',{name:'Continue without a match',exact:true}).click();
 await page.evaluate(()=>(window as any).release());
 await expect(page.getByText('Unverified identity', { exact: true })).toBeVisible();
 expect(await page.evaluate(()=>(window as any).selected.draft)).toMatchObject({title:'Changed',unverified:true});
});
test('provider failure stays distinct from no results and permits manual creation',async({page})=>{
 await page.addInitScript(()=>{(window as any).fail=true;});await page.goto(`${base}identity-test`);
 await expect(page.getByRole('alert')).toContainText('Provider unavailable');
 await expect(page.getByText('Wikidata found nothing', { exact: false })).toHaveCount(0);
 await page.getByRole('button',{name:'Continue without a match',exact:true}).click();
 expect(await page.evaluate(()=>(window as any).selected.draft.unverified)).toBe(true);
});
test('shows a provider reading separately from the native and translated title', async ({ page }) => {
 const candidate = { ...moon, titles: [{ language: 'ja', text: '原題', native: true, romanizations: [{ text: 'Gendai', language: 'ja', source: 'wikidata', property: 'P2125' }] }, { language: 'en', text: 'Moon' }] };
 await page.addInitScript(m => { (window as any).result = { status: 'done', candidates: [m] }; }, candidate);
 await page.goto(`${base}identity-test`);
 await expect(page.getByRole('listitem').getByText('Gendai', { exact: true })).toBeVisible();
 await expect(page.getByRole('button', { name: 'Choose 原題' })).toBeVisible();
});

test('without a title from the file, requires one and searches Wikidata on Enter or leaving the field', async ({ page }) => {
 await page.clock.install();
 await page.addInitScript(() => { (window as any).hints = { initialTitle: '', initialYear: undefined }; });
 await page.goto(`${base}identity-test`);
 await expect(page.getByText('No title could be read from the file.', { exact: false })).toBeVisible();
 await expect(page.getByLabel('Film title', { exact: true })).toHaveAttribute('aria-invalid', 'true');
 await page.getByLabel('Film title', { exact: true }).fill('apothecary');
 await page.clock.runFor(1000);
 expect(await page.evaluate(() => (window as any).calls)).toEqual([]);
 await expect(page.getByText('No title could be read from the file.', { exact: false })).toHaveCount(0);
 await page.getByLabel('Film title', { exact: true }).press('Enter');
 await expect(page.getByRole('alert')).toContainText('Wikidata found nothing for “apothecary”.');
 expect(await page.evaluate(() => (window as any).calls)).toEqual([{ name: 'metadata:request', args: { title: 'apothecary', locale: 'en' } }]);
 await page.getByLabel('Film title', { exact: true }).fill('another title');
 await page.clock.runFor(1000);
 expect(await page.evaluate(() => (window as any).calls.length)).toBe(1);
 await page.getByLabel('Film title', { exact: true }).blur();
 await expect.poll(() => page.evaluate(() => (window as any).calls.at(-1).args.title)).toBe('another title');
 await expect(page.getByRole('status')).toHaveCount(0);
 await page.getByLabel('Film title', { exact: true }).fill('third title');
 await page.getByRole('button', { name: 'Continue without a match', exact: true }).click();
 await page.clock.runFor(100);
 expect(await page.evaluate(() => (window as any).calls.length)).toBe(2);
 expect(await page.evaluate(() => (window as any).selected.draft)).toMatchObject({ title: 'third title', unverified: true });
 await page.getByRole('button', { name: 'Change selection', exact: true }).click();
 await page.getByLabel('Film title', { exact: true }).fill('fourth title');
 await page.getByRole('radio', { name: 'Other video' }).click();
 await page.clock.runFor(100);
 await expect.poll(() => page.evaluate(() => (window as any).calls.at(-1).args.title)).toBe('fourth title');
});

test('also searches the file’s other titles and matches any of them', async ({ page }) => {
 await page.addInitScript(m => {
  (window as any).hints = { initialTitle: 'Tsuki', alternateTitles: ['Moon', 'tsuki'] };
  (window as any).result = { status: 'done', candidates: [m] };
 }, moon);
 await page.goto(`${base}identity-test`);
 await expect(page.getByText('Ready to create:')).toBeVisible();
 expect(await page.evaluate(() => (window as any).calls.map((c: any) => c.args.title))).toEqual(['Tsuki', 'Moon']);
 await page.getByLabel('Film title', { exact: true }).fill('Luna');
 await page.getByLabel('Film title', { exact: true }).press('Enter');
 expect(await page.evaluate(() => (window as any).calls.slice(2).map((c: any) => c.args.title))).toEqual(['Luna']);
});

test('selecting an existing series clearly replaces the unverified fallback and preserves the episode choice', async ({ page }) => {
 await page.addInitScript(() => {
  (window as any).hints = { initialTitle: 'apothecary', initialKind: 'series', initialSeasonNumber: 1, initialEpisodeNumber: 5 };
  (window as any).suggestions = [{ id: 'apothecary-series', title: '薬屋のひとりごと', kind: 'series' }];
 });
 await page.goto(`${base}identity-test`);
 await page.getByRole('button', { name: /薬屋のひとりごと — use existing/ }).click();
 await expect(page.getByRole('button', { name: /薬屋のひとりごと — selected/ })).toHaveAttribute('aria-pressed', 'true');
 await expect(page.getByText('Using a series already in the archive:', { exact: true })).toBeVisible();
 await expect(page.getByRole('button', { name: 'Continue without a match', exact: true })).toHaveCount(0);
 expect(await page.evaluate(() => (window as any).selected.draft)).toEqual({ title: '薬屋のひとりごと', kind: 'series', existingId: 'apothecary-series', seasonNumber: 1, episodeNumber: 5 });
 expect(await page.evaluate(() => (window as any).calls.map((c: any) => c.name))).toEqual(['metadata:request']);
 await page.getByLabel('Episode', { exact: true }).fill('6');
 expect(await page.evaluate(() => (window as any).selected.draft.episodeNumber)).toBe(6);
 await page.getByRole('button', { name: 'Change selection', exact: true }).click();
 expect(await page.evaluate(() => (window as any).selected)).toBeNull();
 await expect(page.getByRole('button', { name: 'Continue without a match', exact: true })).toBeVisible();
});

test('choosing the library while Wikidata is searching clears busy state and ignores the late response', async ({ page }) => {
 await page.addInitScript(m => {
  (window as any).delay = true;
  (window as any).result = { status: 'done', candidates: [m] };
  (window as any).suggestions = [{ id: 'local-moon', title: 'Moon', kind: 'movie', examples: [{ no: 5, minutes: 97 }] }];
 }, moon);
 await page.goto(`${base}identity-test`);
 await expect(page.getByRole('button', { name: 'Searching Wikidata…', exact: true })).toBeDisabled();
 await expect(page.getByText('#5 · 97 min', { exact: true })).toBeVisible();
 await page.getByRole('button', { name: 'Moon — use existing', exact: true }).click();
 await page.evaluate(() => (window as any).release());
 await expect(page.getByText('Using a film already in the archive:', { exact: true })).toBeVisible();
 await expect(page.getByRole('button', { name: 'Search Wikidata', exact: true })).toBeEnabled();
 expect(await page.evaluate(() => (window as any).selected.draft)).toEqual({ title: 'Moon', kind: 'movie', existingId: 'local-moon' });
});

test('retrying a failed explicit search shows the new result and clears the error', async ({ page }) => {
 await page.addInitScript(() => { (window as any).fail = true; });
 await page.goto(`${base}identity-test`);
 await expect(page.getByRole('alert')).toContainText('Provider unavailable');
 await page.evaluate(() => { (window as any).fail = false; });
 await page.getByRole('button', { name: 'Retry Wikidata search', exact: true }).click();
 await expect(page.getByRole('alert')).toContainText('Wikidata found nothing for “Moon”.');
 await expect(page.getByText('Provider unavailable')).toHaveCount(0);
 expect(await page.evaluate(() => (window as any).calls.length)).toBe(2);
});

test('confirming Japanese IME composition does not trigger a Wikidata search', async ({ page }) => {
 await page.addInitScript(() => { (window as any).hints = { initialTitle: '' }; });
 await page.goto(`${base}identity-test`);
 const title = page.getByLabel('Film title', { exact: true });
 await title.fill('薬屋のひとりごと');
 await title.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
 await title.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
 expect(await page.evaluate(() => (window as any).calls)).toEqual([]);
 await title.press('Enter');
 await expect(page.getByRole('alert')).toContainText('Wikidata found nothing');
 expect(await page.evaluate(() => (window as any).calls.length)).toBe(1);
});

test('defaults to TV/anime and searches all languages unless the modal filter is applied', async ({ page }) => {
 await page.addInitScript(() => { (window as any).hints = { initialKind: undefined, searchLanguage: 'ja' }; });
 await page.goto(`${base}identity-test`);
 await expect(page.getByRole('radio', { name: 'TV / anime episode' })).toBeChecked();
 await expect(page.getByLabel('Search language', { exact: true })).not.toBeVisible();
 await page.getByRole('button', { name: 'Language: All languages' }).click();
 const dialog = page.getByRole('dialog', { name: 'Search language' });
 await expect(dialog).toBeVisible();
 await expect(dialog.getByRole('checkbox', { name: 'Filter title language' })).not.toBeChecked();
 await dialog.getByRole('checkbox', { name: 'Filter title language' }).check();
 await dialog.getByLabel('Language code').fill('ja');
 expect(await page.evaluate(() => (window as any).calls[0].args)).not.toHaveProperty('language');
 await dialog.getByRole('button', { name: 'Apply' }).click();
 await expect(dialog).not.toBeVisible();
 expect(await page.evaluate(() => (window as any).calls[1].args)).toMatchObject({ language: 'ja' });
 await page.getByRole('button', { name: 'Language: ja' }).click();
 await dialog.getByRole('checkbox', { name: 'Filter title language' }).uncheck();
 await dialog.getByRole('button', { name: 'Apply' }).click();
 expect(await page.evaluate(() => (window as any).calls[2].args)).not.toHaveProperty('language');
 await page.getByRole('button', { name: 'Language: All languages' }).click();
 await dialog.getByRole('checkbox', { name: 'Filter title language' }).check();
 await page.keyboard.press('Escape');
 await expect(page.getByRole('button', { name: 'Language: All languages' })).toBeFocused();
});

test('automatically selects the series from title and episode runtime and keeps other video selectable', async ({ page }) => {
 await page.addInitScript(m => {
  (window as any).hints = { initialKind: undefined, initialYear: undefined, durationSeconds: 1440 };
  (window as any).result = { status: 'done', candidates: [
   { ...m, runtimes: [{ amount: 120, unit: 'Q7727', seconds: 7200 }] },
   { ...m, qid: 'Q2', kind: 'series', runtimes: [{ amount: 24, unit: 'Q7727', seconds: 1440, qualifiers: JSON.stringify({ P518: [{ snaktype: 'value', datavalue: { value: { id: 'Q21191270' } } }] }) }] },
   { ...m, qid: 'Q3', kind: 'other', titles: [{ language: 'en', text: 'Music video' }] },
   { ...m, qid: 'Q4', kind: 'unknown', titles: [{ language: 'en', text: 'Light novel' }] }
  ] };
 }, moon);
 await page.goto(`${base}identity-test`);
 await expect(page.getByRole('button', { name: 'Choose Moon', exact: true }).nth(0)).toHaveAttribute('aria-pressed', 'true');
 await expect(page.getByRole('radio', { name: 'TV / anime episode' })).toBeChecked();
 await expect(page.getByText('Light novel', { exact: true })).toHaveCount(0);
 await page.getByRole('button', { name: 'Choose Music video' }).click();
 await expect(page.getByRole('radio', { name: 'Other video' })).toBeChecked();
 await expect(page.getByLabel('Season', { exact: true })).toHaveCount(0);
 expect(await page.evaluate(() => (window as any).selected.draft)).toMatchObject({ kind: 'other', qid: 'Q3' });
});
