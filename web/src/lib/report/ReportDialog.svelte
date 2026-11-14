<script lang="ts">
	import { untrack } from 'svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { errorText } from '#lib/errors.ts';
	import { account } from '#lib/auth.svelte.ts';
	import { CATEGORIES, clientId, collect, head, report, type Category, type Collected } from './context.svelte.ts';

	// The one report form, opened by openReport from anywhere (ReportButton, the footer, the player). What it collects
	// is shown before sending, and is exactly what's sent.
	const client = useConvexClient();
	const me = useQuery(api.economy.me, () => (account.signedIn ? {} : 'skip'));
	let dialog: HTMLDialogElement;
	let category = $state<Category>('other'), message = $state(''), contact = $state(''), attached = $state<File | null>(null);
	let collected = $state.raw<Collected | null>(null), page = '', about: string | undefined, detail = $state<string | undefined>();
	let sending = $state(false), sent = $state(false), error = $state('');

	$effect(() => {
		const request = report.request;
		if (!request) return;
		untrack(() => {
			collected = collect(request);
			page = JSON.parse(collected.context).page;
			category = request.category ?? 'other'; about = request.about; detail = request.detail;
			message = ''; attached = null; sent = false; error = '';
			if (!contact) contact = me.data?.email ?? '';
			if (!dialog.open) dialog.showModal();
		});
	});

	async function send(e: SubmitEvent) {
		e.preventDefault();
		if (!collected) return;
		sending = true; error = '';
		try {
			const files: { name: string; text: string; truncated: boolean; source: 'client' | 'user' }[] = collected.files.map((f) => ({ ...f, source: 'client' }));
			if (attached) files.push({ name: attached.name, ...head(await attached.text()), source: 'user' });
			await client.action(api.reports.submit, {
				category, message, page, client: clientId(), context: collected.context, files,
				...(contact.trim() && { contact: contact.trim() }), ...(about && { about }),
				...(collected.jobId && { jobId: collected.jobId }), ...(collected.entryNo !== undefined && { entryNo: collected.entryNo })
			});
			sent = true;
		} catch (err) {
			error = errorText(err);
		} finally {
			sending = false;
		}
	}
	const shownFiles = $derived(collected?.files.map((f) => ({ name: f.name, bytes: new TextEncoder().encode(f.text).length, truncated: f.truncated })));
</script>

<!-- Keys typed here stay here: the player listens for its shortcuts on the document. -->
<dialog bind:this={dialog} aria-label={t('report.link')} onclose={() => (report.request = null)} onkeydown={(e) => e.stopPropagation()}>
	<!-- Only while open: a closed form's fields would still be found by their labels. -->
	{#if report.request}
	<h2>{t('report.link')}</h2>
	{#if sent}
		<p role="status">{t('report.sent')}</p>
		<button class="btn small" type="button" onclick={() => dialog.close()}>{t('report.close')}</button>
	{:else}
		<form onsubmit={send}>
			<!-- The error the form was opened from, as it was shown: it goes with the report, so it needn't be typed again. -->
			{#if detail}<p class="label">{t('report.shownError')}</p><blockquote>{detail}</blockquote>{/if}
			<label for="report-category">{t('report.category')}</label>
			<select id="report-category" bind:value={category}>
				{#each CATEGORIES as c (c)}<option value={c}>{t(`report.category.${c}`)}</option>{/each}
			</select>
			<label for="report-message">{t('report.message')}</label>
			<textarea id="report-message" rows="5" maxlength="4000" bind:value={message}></textarea>
			<label for="report-contact">{t('report.contact')}</label>
			<input id="report-contact" type="email" autocomplete="email" maxlength="200" bind:value={contact} />
			<label for="report-file">{t('report.file')}</label>
			<input id="report-file" type="file" accept=".srt,.ass,.ssa,.vtt,text/plain" onchange={(e) => (attached = e.currentTarget.files?.[0] ?? null)} />
			<details>
				<summary>{t('report.included')}</summary>
				<p class="small dim">{t('report.includedNote')}</p>
				<pre>{JSON.stringify({ ...collected?.shown as object, files: shownFiles }, null, 2)}</pre>
			</details>
			{#if error}<p class="error small" role="alert">{error}</p>{/if}
			<div class="row">
				<button class="btn small" disabled={sending}>{t('report.send')}</button>
				<button class="btn small alt" type="button" onclick={() => dialog.close()}>{t('report.cancel')}</button>
			</div>
		</form>
	{/if}
	{/if}
</dialog>

<style>
	dialog { width:min(560px, calc(100vw - 32px)); max-height:calc(100dvh - 32px); box-sizing:border-box; padding:24px; border:var(--line) solid var(--rule); background:var(--bg); color:var(--ink); }
	dialog::backdrop { background:rgb(0 0 0 / .65); }
	h2 { margin:0 0 16px; }
	form { display:grid; gap:6px; }
	label { font-size:15px; margin-top:8px; }
	label:first-child { margin-top:0; }
	.label { font-size:15px; margin:0; }
	blockquote { margin:0 0 4px; padding:2px 0 2px 12px; border-inline-start:3px solid var(--rule); white-space:pre-wrap; overflow-wrap:anywhere; }
	details, .row, form > p { margin-top:8px; }
	select, textarea, input[type=email] { font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:8px; }
	textarea { resize:vertical; }
	input[type=file] { font:14px var(--sans); }
	summary { cursor:pointer; font-size:15px; }
	pre { max-height:260px; overflow:auto; font:12px/1.4 var(--mono); background:var(--soft); padding:10px; white-space:pre-wrap; overflow-wrap:anywhere; }
	.row { display:flex; gap:8px; flex-wrap:wrap; }
</style>
