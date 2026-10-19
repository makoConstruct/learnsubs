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
 export const useQuery=(ref,args)=>({get data(){const a=typeof args==='function'?args():args;if(a==='skip')return undefined;const name=getFunctionName(ref);if(name==='metadata:result')return window.result??{status:'done',candidates:[]};if(name==='identity:playable')return 'existing-episode';return [];},isLoading:false});
 export const useConvexClient=()=>({mutation:async(ref,args)=>{window.calls.push({name:getFunctionName(ref),args});if(window.delay)await new Promise(r=>window.release=r);if(window.fail)throw new Error('Provider unavailable');return 'lookup-id';}});`);
 fixture('mount.js', `import {mount} from 'svelte';import Picker from '/src/lib/library/IdentityPicker.svelte';window.calls=[];window.selected=null;mount(Picker,{target:document.querySelector('#app'),props:{initialTitle:'Moon',initialYear:2009,...(window.hints??{}),onselect:s=>window.selected=s}});`);
 server=await createServer({configFile:false,root:resolve('.'),tsconfig:fixture('tsconfig.json','{}'),cacheDir:join(directory,'vite'),plugins:[svelte({configFile:false})],resolve:{dedupe:['svelte','convex'],conditions:['browser'],alias:{'convex-svelte':client}},server:{host:'127.0.0.1',port:0,hmr:false,ws:false,fs:{allow:[resolve('..'),directory]}}});
 await server.listen();base=server.resolvedUrls!.local[0];
});
test.afterAll(async()=>{await server?.close();rmSync(directory,{recursive:true,force:true});});
test.beforeEach(async({page})=>{
 await page.route('**/identity-test',r=>r.fulfill({contentType:'text/html',body:`<div id="app"></div><script type="module" src="/@fs/${directory}/mount.js"></script>`}));
});
const moon={qid:'Q1',kind:'movie',titles:[{language:'en',text:'Moon',native:true}],aliases:[],descriptions:[],years:[2009],genres:[],countries:[],creators:[],runtimes:[],fetchedAt:1};
test('preselects a supported identity without a separate confirmation or write',async({page})=>{
 await page.addInitScript(m=>{(window as any).result={status:'done',candidates:[m]};},moon);await page.goto(`${base}identity-test`);
 await expect(page.getByText('Ready to create:')).toBeVisible();
 expect(await page.evaluate(()=>(window as any).selected.draft)).toMatchObject({qid:'Q1',kind:'movie'});
 expect(await page.evaluate(()=>(window as any).calls.map((c:any)=>c.name))).toEqual(['metadata:request']);
});
test('requires a choice between adaptations and allows explicit unverified creation',async({page})=>{
 await page.addInitScript(m=>{(window as any).result={status:'done',candidates:[m,{...m,qid:'Q2'}]};},moon);await page.goto(`${base}identity-test`);
 await expect(page.getByRole('button',{name:/Choose Moon/})).toHaveCount(2);
 expect(await page.evaluate(()=>(window as any).selected)).toBeNull();
 await page.getByRole('button',{name:/Choose Moon/}).nth(1).click();
 expect(await page.evaluate(()=>(window as any).selected.draft.qid)).toBe('Q2');
 await page.getByLabel('Film title',{exact:true}).fill('Missing movie');
 await page.getByRole('button',{name:'Create unverified',exact:true}).click();
 expect(await page.evaluate(()=>(window as any).selected.draft)).toMatchObject({title:'Missing movie',unverified:true});
});
test('keeps missing episode numbers blank and allows specials only after explicit input',async({page})=>{
 await page.addInitScript(()=>{(window as any).hints={initialKind:'series',initialEpisodeNumber:2};});await page.goto(`${base}identity-test`);
 await expect(page.getByLabel('Season',{exact:true})).toHaveValue('');
 await page.getByRole('button',{name:'Create unverified',exact:true}).click();
 expect(await page.evaluate(()=>(window as any).selected)).toBeNull();
 await page.getByLabel('Season',{exact:true}).fill('0');
 await page.getByRole('button',{name:'Create unverified',exact:true}).click();
 expect(await page.evaluate(()=>(window as any).selected.draft)).toMatchObject({seasonNumber:0,episodeNumber:2,unverified:true});
});
test('ignores late lookup results after editing or choosing manual identity',async({page})=>{
 await page.addInitScript(m=>{(window as any).delay=true;(window as any).result={status:'done',candidates:[m]};},moon);await page.goto(`${base}identity-test`);
 await expect.poll(()=>page.evaluate(()=>typeof (window as any).release)).toBe('function');
 await page.getByLabel('Film title',{exact:true}).fill('Changed');
 await page.getByRole('button',{name:'Create unverified',exact:true}).click();
 await page.evaluate(()=>(window as any).release());
 await expect(page.getByText('Unverified identity')).toBeVisible();
 expect(await page.evaluate(()=>(window as any).selected.draft)).toMatchObject({title:'Changed',unverified:true});
});
test('provider failure stays distinct from no results and permits manual creation',async({page})=>{
 await page.addInitScript(()=>{(window as any).fail=true;});await page.goto(`${base}identity-test`);
 await expect(page.getByRole('alert')).toContainText('Provider unavailable');
 await expect(page.getByText('No matching screen works found.')).toHaveCount(0);
 await page.getByRole('button',{name:'Create unverified',exact:true}).click();
 expect(await page.evaluate(()=>(window as any).selected.draft.unverified)).toBe(true);
});
test('shows a provider reading separately from the native and translated title', async ({ page }) => {
 const candidate = { ...moon, titles: [{ language: 'ja', text: '原題', native: true, romanizations: [{ text: 'Gendai', language: 'ja', source: 'wikidata', property: 'P2125' }] }, { language: 'en', text: 'Moon' }] };
 await page.addInitScript(m => { (window as any).result = { status: 'done', candidates: [m] }; }, candidate);
 await page.goto(`${base}identity-test`);
 await expect(page.getByText('Gendai', { exact: true })).toBeVisible();
 await expect(page.getByRole('button', { name: 'Choose 原題' })).toBeVisible();
});
