import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// A failed job's "Report this", through the report form to what's sent, with Convex replaced by a recorder.
let directory: string, base: string, server: ViteDevServer;
test.beforeAll(async () => {
 directory = mkdtempSync(join(tmpdir(), 'learnsubs-report-'));
 const fixture = (name: string, source: string) => { const path = join(directory, name); writeFileSync(path, source); return path; };
 const tsconfig = fixture('tsconfig.json', '{}');
 const client = fixture('client.svelte.js', `import {getFunctionName} from '/node_modules/convex/dist/esm/server/index.js';
window.sent=[];
export const useQuery=reference=>({get data(){const name=getFunctionName(reference);return name==='jobs:get'?{status:'failed',error:'The pipeline stopped without reporting.',title:'Episode',lang:'ja',stages:[{id:'transcribe',name:'Transcribe',where:'archive',done:3,total:10,unit:'minutes',state:'active'}],startedAt:Date.now()-60000,finishedAt:Date.now()}:name==='jobs:log'?[]:null;},isLoading:false});
export const useConvexClient=()=>({action:async(reference,args)=>{window.sent.push({name:getFunctionName(reference),args});},query:async()=>null});`);
 const state = fixture('state.js', `export const page={params:{id:'test-job'},url:new URL(location.href)};`);
 fixture('mount.js', `import {mount} from 'svelte';import '/src/app.css';import Job from '/src/routes/job/[id]/+page.svelte';import ReportDialog from '/src/lib/report/ReportDialog.svelte';import {install,note} from '/src/lib/report/log.ts';
install();note('earlier','Something at https://r2.example/x?X-Amz-Signature=abc');
mount(Job,{target:document.querySelector('#app')});mount(ReportDialog,{target:document.querySelector('#dialog')});`);
 server = await createServer({configFile:false,root:resolve('.'),tsconfig,cacheDir:join(directory,'vite'),plugins:[svelte({configFile:false})],resolve:{dedupe:['svelte'],conditions:['browser'],alias:{'convex-svelte':client,'$app/state':state}},server:{host:'127.0.0.1',port:0,hmr:false,ws:false,fs:{allow:[resolve('..'),directory]}}});
 await server.listen();base=server.resolvedUrls!.local[0];
});
test.afterAll(async()=>{await server?.close();rmSync(directory,{recursive:true,force:true});});

test('a failed job is reported with what the page knows, and nothing that opens anything', async ({ page }) => {
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/report-test*',route=>route.fulfill({contentType:'text/html',body:`<main class="wrap"><div id="app"></div></main><div id="dialog"></div><script type="module" src="/@fs/${directory}/mount.js"></script>`}));
 await page.goto(`${base}report-test?cowatch=SECRET-TOKEN&entry=4`);
 await page.getByRole('button',{name:'Report this'}).click();
 const dialog=page.getByRole('dialog',{name:'Report a problem'});
 await expect(dialog).toBeVisible();
 await expect(dialog.getByLabel("What's it about?")).toHaveValue('job');

 // The error it was opened from is quoted as it was shown, at the top, as included: it needn't be typed again.
 await expect(dialog.getByText('Displayed error')).toBeVisible();
 await expect(dialog.locator('blockquote')).toHaveText('The pipeline stopped without reporting.');
 if (process.env.REPORT_SCREENSHOT) await dialog.screenshot({ path: process.env.REPORT_SCREENSHOT });

 // What's included is shown, and is exactly what's sent.
 await dialog.locator('summary').click();
 const shown=await dialog.locator('pre').textContent();
 expect(shown).toContain('"status": "failed"');
 expect(shown).toContain('The pipeline stopped without reporting.');
 expect(shown).toContain('earlier: Something at [url]');
 expect(shown).not.toContain('SECRET-TOKEN');
 expect(shown).not.toContain('X-Amz-Signature');

 // Keys typed in the form don't reach the page's shortcuts.
 await page.evaluate(()=>{(window as any).keys=0;document.addEventListener('keydown',()=>(window as any).keys++);});
 await dialog.getByLabel('What happened?').fill('');
 await dialog.getByLabel('What happened?').pressSequentially('It stopped at 3 minutes, see cowatch=SECRET-TOKEN');
 expect(await page.evaluate(()=>(window as any).keys)).toBe(0);
 await dialog.getByLabel("Your email, if you'd like a reply").fill('me@example.com');
 await dialog.getByRole('button',{name:'Send'}).click();
 await expect(dialog.getByRole('status')).toHaveText('Thank you. Your report has been sent.');

 const [sent]=await page.evaluate(()=>(window as any).sent);
 expect(sent.name).toBe('reports:submit');
 expect(sent.args).toMatchObject({ category:'job', about:'error', jobId:'test-job', contact:'me@example.com', page:'/report-test?entry=4&cowatch=', files:[] });
 expect(sent.args.client).toMatch(/^[\w-]{8,64}$/);
 const context=JSON.parse(sent.args.context);
 expect(context.job).toMatchObject({ status:'failed', lang:'ja', stages:[{ id:'transcribe', state:'active', done:3, total:10 }] });
 expect(context.shown).toBe('The pipeline stopped without reporting.');
 expect(context.env.learnsubVersion).toBeGreaterThan(0);
 expect(sent.args.context).not.toContain('SECRET-TOKEN');
 await dialog.getByRole('button',{name:'Close'}).click();
 await expect(dialog).toBeHidden();
 expect(errors).toEqual([]);
});
