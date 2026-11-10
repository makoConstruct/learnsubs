import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// What a job's page says in each of its states, with Convex replaced by the job and entry each test sets.
let directory: string, base: string, server: ViteDevServer;
test.beforeAll(async () => {
 directory = mkdtempSync(join(tmpdir(), 'learnsubs-job-page-'));
 const fixture = (name: string, source: string) => { const path = join(directory, name); writeFileSync(path, source); return path; };
 const tsconfig = fixture('tsconfig.json', '{}');
 const client = fixture('client.svelte.js', `import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js';
export const useQuery=(reference,args)=>({get data(){const name=getFunctionName(reference),a=typeof args==='function'?args():args;return name==='jobs:get'?window.job:name==='jobs:log'?[]:name==='entries:byId'?(a==='skip'?undefined:window.entry):undefined;},isLoading:false});
export const useConvexClient=()=>({query:async()=>false,action:async()=>{}});`);
 const state = fixture('state.js', `export const page={params:{id:'test-job'},url:new URL(location.href)};`);
 fixture('mount.js', `import {mount} from 'svelte';import '/src/app.css';import Job from '/src/routes/job/[id]/+page.svelte';mount(Job,{target:document.querySelector('#app')});`);
 server = await createServer({configFile:false,root:resolve('.'),tsconfig,cacheDir:join(directory,'vite'),plugins:[svelte({configFile:false})],resolve:{dedupe:['svelte'],conditions:['browser'],alias:{'convex-svelte':client,'$app/state':state}},server:{host:'127.0.0.1',port:0,hmr:false,ws:false,fs:{allow:[resolve('..'),directory]}}});
 await server.listen();base=server.resolvedUrls!.local[0];
});
test.afterAll(async()=>{await server?.close();rmSync(directory,{recursive:true,force:true});});

const JOB = { _id: 'test-job', title: 'Episode', lang: 'ja', stages: [], startedAt: 1, finishedAt: 2, kind: 'entry' };
async function open(page: Page, job: object, entry: object | null = null) {
 const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message));
 await page.route('**/job-test', (route) => route.fulfill({ contentType: 'text/html', body: `<main class="wrap"><div id="app"></div></main><script type="module" src="/@fs/${directory}/mount.js"></script>` }));
 await page.addInitScript(([job, entry]) => Object.assign(window, { job, entry }), [{ ...JOB, ...job }, entry] as const);
 await page.goto(`${base}job-test`);
 await expect(page.locator('h1')).toBeVisible();
 return errors;
}
const intro = (page: Page) => page.locator('p.intro');

test('a failed job says why in the viewer\'s language, keeping the English detail for a report', async ({ page }) => {
 const errors = await open(page, { status: 'failed', error: 'Refused: these subtitles don\'t match the audio: only 18% of their lines fit', errorCode: 'subsMismatch' });
 await expect(page.locator('h1')).toHaveText('The job failed');
 await expect(intro(page)).toContainText('These subtitles don’t match the audio: they may be for another cut or episode.');
 await expect(page.getByText('only 18%')).toHaveCount(0);
 await expect(intro(page).getByRole('button', { name: 'Report this' })).toBeVisible();
 expect(errors).toEqual([]);
});

for (const [kind, job] of [['an unknown code', { errorCode: 'somethingNew', error: 'Refused: something new' }], ['an old job\'s English error', { error: 'ValueError: the audio is 10.0 min long' }]] as const)
 test(`a failed job with ${kind} says something went wrong, and nothing was charged`, async ({ page }) => {
  await open(page, { status: 'failed', ...job });
  await expect(intro(page)).toContainText('Something went wrong while making it. Nothing was charged. Report a problem and we’ll see the details.');
  await expect(page.getByText(job.error)).toHaveCount(0);
 });

test('a failed addition links to its entry and to Get a learnsub; a failed new learnsub only to Get a learnsub', async ({ page }) => {
 await open(page, { status: 'failed', errorCode: 'subsCoverage', kind: 'subtitles', target: 'de', entryId: 'entry-7' }, { _id: 'entry-7', no: 7 });
 await expect(intro(page)).toContainText('These subtitles cover too little of the spoken lines to be added.');
 await expect(page.getByRole('link', { name: 'Entry 0007' })).toHaveAttribute('href', '/entry/7');
 await expect(page.getByRole('link', { name: 'Get a learnsub' })).toHaveAttribute('href', '/get');
 await open(page, { status: 'failed', errorCode: 'noReport' });
 await expect(intro(page)).toContainText('Processing stopped without saying why. Nothing was charged.');
 await expect(page.getByRole('link', { name: /^Entry/ })).toHaveCount(0);
 await expect(page.getByRole('link', { name: 'Get a learnsub' })).toHaveAttribute('href', '/get');
});

test('subtitles added from the video have their own heading and intro, while running and when ready', async ({ page }) => {
 const subtitles = { kind: 'subtitles', target: 'de', entryId: 'entry-7' };
 await open(page, { status: 'running', ...subtitles }, { _id: 'entry-7', no: 7 });
 await expect(page.locator('h1')).toHaveText('Adding subtitles in German');
 await expect(intro(page)).toHaveText('Your subtitles are being paired with the spoken lines, then every word pair is checked. You can close this page and come back.');
 await open(page, { status: 'done', ...subtitles }, { _id: 'entry-7', no: 7 });
 await expect(page.locator('h1')).toHaveText('The subtitles in German are ready');
 await expect(intro(page)).toHaveText('Added to entry 0007, for everyone who has this video.');
});

test('a new source in an existing entry says it was added alongside its text, not as a new entry', async ({ page }) => {
 await open(page, { status: 'done', kind: 'source', entryId: 'entry-7' }, { _id: 'entry-7', no: 7 });
 await expect(intro(page)).toHaveText('Added to entry 0007, alongside the text it already had.');
 await open(page, { status: 'done', entryId: 'entry-8' }, { _id: 'entry-8', no: 8 });
 await expect(intro(page)).toContainText('Added to the archive as entry 0008.');
});

test('a job still waiting for its files says so, not that it is being made', async ({ page }) => {
 await open(page, { status: 'uploading', startedAt: undefined, finishedAt: undefined });
 await expect(intro(page)).toHaveText('This job is still waiting for its files. If the page that started it was closed, start again from your video.');
});

test('a job whose learnsub was taken out of the archive says so, not that there is no such job', async ({ page }) => {
 await open(page, { status: 'done' });
 await expect(page.locator('h1')).toHaveText('This learnsub has been taken out of the archive.');
 await open(page, { status: 'done', entryId: 'gone' }, null);
 await expect(page.locator('h1')).toHaveText('This learnsub has been taken out of the archive.');
});

test('a failed new learnsub whose source was published links to the entry it left', async ({ page }) => {
 const errors = await open(page, { status: 'failed', errorCode: 'noReport', entryId: 'entry-9' }, { _id: 'entry-9', no: 9 });
 await expect(page.locator('h1')).toHaveText('The job failed');
 await expect(page.getByRole('link', { name: 'Entry 0009' })).toHaveAttribute('href', '/entry/9');
 expect(errors).toEqual([]);
});

test('a done job whose supplied subtitles were skipped says why under its ready line, only for a reason with its own words', async ({ page }) => {
 const errors = await open(page, { status: 'done', entryId: 'entry-8', skippedCode: 'subsCoverage' }, { _id: 'entry-8', no: 8 });
 await expect(page.locator('h1')).toHaveText('Your learnsub is ready');
 await expect(intro(page)).toHaveText([/^Added to the archive as entry 0008\./, 'These subtitles cover too little of the spoken lines to be added.']);
 if (process.env.SCREENSHOTS) await page.screenshot({ path: join(process.env.SCREENSHOTS, 'job-skipped-subtitles.png'), fullPage: true });
 expect(errors).toEqual([]);
 for (const skippedCode of ['subsMismatch', undefined]) {
  await open(page, { status: 'done', entryId: 'entry-8', skippedCode }, { _id: 'entry-8', no: 8 });
  await expect(intro(page)).toContainText('Added to the archive as entry 0008.');
  await expect(page.locator('.mast p')).toHaveCount(1);
 }
});
