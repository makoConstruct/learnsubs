<script lang="ts">
	import { onMount } from 'svelte';
	import { useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../../convex/_generated/api';
	import LibraryAdmin from '#lib/library/LibraryAdmin.svelte';

	// Until there are accounts, the console needs the deployment's CONSOLE_KEY, kept in this browser.
	const load = () => { try { return localStorage.getItem('console-key') ?? ''; } catch { return ''; } };
	let key = $state(load());
	let draft = $state('');
	let days = $state(30);
	const spend = useQuery(api.console.spend, () => (key ? { key, days } : 'skip'));
	const client = useConvexClient();
	const settings = useQuery(api.settings.get, () => (key ? { key } : 'skip'));
	const toggle = (patch: { lockAll?: boolean; lockTranscribe?: boolean; notifyOnUse?: boolean; spendCapUsd?: number | null }) => client.mutation(api.settings.set, { key, ...patch });
	const setCap = (text: string) => { const usd = Number(text); if (!text.trim() || usd > 0) void toggle({ spendCapUsd: text.trim() ? usd : null }); };

	// Push notifications for this browser: the site's service worker (src/service-worker.ts, registered by SvelteKit)
	// shows them, from a Web Push subscription on its registration kept in Convex.
	let push: 'unsupported' | 'denied' | 'off' | 'on' | 'busy' = $state('off');
	let pushError = $state('');
	onMount(async () => {
		if (!('serviceWorker' in navigator) || !('PushManager' in window)) return void (push = 'unsupported');
		if (Notification.permission === 'denied') return void (push = 'denied');
		const reg = await navigator.serviceWorker.getRegistration('/').catch(() => undefined);
		push = (await reg?.pushManager.getSubscription().catch(() => null)) ? 'on' : 'off';
	});
	const worker = () => Promise.race([navigator.serviceWorker.ready,
		new Promise<never>((_, reject) => setTimeout(() => reject(new Error('The page’s service worker didn’t start. Reload the page.')), 10_000))]);
	const b64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
	async function pushOn() {
		pushError = '';
		const vapid = settings.data?.vapidPublicKey;
		if (!vapid) return void (pushError = 'VAPID_PUBLIC_KEY isn’t set on this deployment.');
		push = 'busy';
		try {
			if ((await Notification.requestPermission()) !== 'granted') return void (push = Notification.permission === 'denied' ? 'denied' : 'off');
			const reg = await worker();
			const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(vapid) }));
			const j = sub.toJSON();
			await client.mutation(api.settings.subscribe, { key, endpoint: sub.endpoint, p256dh: j.keys!.p256dh, auth: j.keys!.auth });
			push = 'on';
		} catch (e) {
			push = 'off';
			pushError = e instanceof Error ? e.message : String(e);
		}
	}
	async function pushOff() {
		pushError = '';
		push = 'busy';
		try {
			const sub = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription();
			if (sub) {
				await client.mutation(api.settings.unsubscribe, { key, endpoint: sub.endpoint });
				await sub.unsubscribe();
			}
			push = 'off';
		} catch (e) {
			push = 'on';
			pushError = e instanceof Error ? e.message : String(e);
		}
	}
	const usd = (x: number) => `$${x.toFixed(x < 1 ? 3 : 2)}`;
	function save() {
		key = draft.trim();
		try { localStorage.setItem('console-key', key); } catch {}
	}
</script>

<svelte:head><title>Console · The learnsubs Archive</title></svelte:head>

<div class="mast measure">
	<div class="kicker">Console</div>
	<h1>Spend</h1>
</div>

{#if !key || spend.data === null}
	<form class="search" onsubmit={(e) => { e.preventDefault(); save(); }}>
		<input type="password" bind:value={draft} placeholder="Console key" aria-label="Console key" autocomplete="off" />
	</form>
	{#if key && spend.data === null}<p class="error small" style="margin-top:12px">That key isn't right.</p>{/if}
{:else if spend.data}
	{@const s = spend.data}
	<LibraryAdmin {key} />
	{#if s.alert}
		<div class="notice measure" style="border-color:var(--warn)">
			<h2 style="color:var(--warn)">Generating subtitles is {Math.round(s.share * 100)}% of spend</h2>
			<p>Over the last {days} days, {usd(s.generated)} of {usd(s.total)} went on transcripts and translations we made ourselves. Those can't be archived, so every viewer of such a film pays again. The alert shows above {Math.round(s.threshold * 100)}%.</p>
		</div>
	{/if}

	<p class="small" style="margin-top:24px">
		Last
		{#each [7, 30, 90] as d (d)}<button class="linkbtn" style="margin-left:10px" aria-pressed={days === d} onclick={() => (days = d)}>{d} days</button>{/each}
	</p>
	<dl class="facts section" style="margin-top:20px">
		<dt>Total</dt><dd>{usd(s.total)}</dd>
		<dt>Generated text</dt><dd>{usd(s.generated)} · {Math.round(s.share * 100)}%</dd>
		<dt>Jobs</dt><dd>{s.jobs}, {s.genJobs.length} with generated text</dd>
	</dl>

	{#if settings.data}
		{@const st = settings.data}
		<section class="section">
			<h3>Switches</h3>
			<div class="switches">
				<label><input type="checkbox" checked={st.lockTranscribe} onchange={(e) => toggle({ lockTranscribe: e.currentTarget.checked })} />
					Lock transcription <span class="dim small">New jobs need subtitles in the spoken language, so nothing is transcribed.</span></label>
				<label><input type="checkbox" checked={st.lockAll} onchange={(e) => toggle({ lockAll: e.currentTarget.checked })} />
					Lock everything <span class="dim small">No new jobs start. Running ones finish.</span></label>
				<label><input type="checkbox" checked={st.notifyOnUse} onchange={(e) => toggle({ notifyOnUse: e.currentTarget.checked })} />
					Notify when anyone starts a job</label>
				<label>Spend cap $<input type="number" min="0" step="any" style="width:6em" value={st.spendCapUsd ?? ''} placeholder="none" onchange={(e) => setCap(e.currentTarget.value)} />
					an hour <span class="dim small">Locks everything when spend over the last hour reaches it. Empty: no cap.</span></label>
			</div>
			<p class="small" style="margin-top:16px">
				Notifications on this browser:
				{#if push === 'unsupported'}<span class="dim">this browser can't receive them.</span>
				{:else if push === 'denied'}<span class="error">blocked in the browser's site settings.</span>
				{:else if push === 'on'}on · <button class="linkbtn" onclick={() => client.mutation(api.settings.test, { key }).catch((e) => (pushError = e instanceof Error ? e.message : String(e)))}>send a test</button> · <button class="linkbtn" onclick={pushOff}>turn off</button>
				{:else if push === 'busy'}<span class="dim">…</span>
				{:else}<button class="linkbtn" onclick={pushOn}>turn on</button>{/if}
			</p>
			{#if pushError}<p class="error small">{pushError}</p>{/if}
			<p class="dim small measure">Spend alerts go to every browser with notifications on, when spend over the last hour reaches {st.milestones.map((m) => usd(m)).join(', ')}. Each milestone alerts at most once an hour.</p>
		</section>
	{/if}

	<section class="section">
		<h3>Films</h3>
		<p class="dim small measure">Every job in this window, the ones still being processed first.</p>
		<div class="tablewrap"><table class="list">
			<thead><tr><th>When</th><th>Film</th><th class="num">Minutes</th><th>Status</th><th class="num">Spend</th></tr></thead>
			<tbody>
				{#each s.films as j (j.id)}
					<tr>
						<td class="mono small">{new Date(j.at).toISOString().slice(0, 16).replace('T', ' ')}</td>
						<td><a href="/job/{j.id}">{j.title}</a>{#if j.year} <span class="dim">({j.year})</span>{/if}</td>
						<td class="num">{j.minutes}</td>
						<td class:error={j.status === 'failed'} title={j.error}>{j.status}{#if j.stage && (j.status === 'queued' || j.status === 'running')} · {j.stage}{/if}{#if j.active && j.dispatch === 'uncertain'} · <span title="The pipeline didn't confirm it got this job. It may still run; if not, it fails 6.5 hours after it started.">unconfirmed</span>{/if}</td>
						<td class="num">{usd(j.usd)}</td>
					</tr>
				{:else}<tr><td colspan="5" class="dim">No jobs yet.</td></tr>{/each}
			</tbody>
		</table></div>
	</section>

	<section class="section">
		<h3>By kind</h3>
		<div class="tablewrap"><table class="list">
			<thead><tr><th>Kind</th><th class="num">Calls</th><th class="num">Spend</th><th class="num">Of which generated</th></tr></thead>
			<tbody>
				{#each Object.entries(s.byKind) as [kind, k] (kind)}
					<tr><td>{kind}</td><td class="num">{k.n}</td><td class="num">{usd(k.usd)}</td><td class="num">{usd(k.generated)}</td></tr>
				{:else}<tr><td colspan="4" class="dim">Nothing spent yet.</td></tr>{/each}
			</tbody>
		</table></div>
	</section>

	<section class="section">
		<h3>Generations</h3>
		<p class="dim small measure">Jobs whose text we generated. Their timings fit only that copy of the text, so nothing from them is archived.</p>
		<div class="tablewrap"><table class="list">
			<thead><tr><th>When</th><th>Film</th><th>Generated</th><th class="num">Spend</th></tr></thead>
			<tbody>
				{#each s.genJobs as j (j.id)}
					<tr><td class="mono small">{new Date(j.at).toISOString().slice(0, 16).replace('T', ' ')}</td><td>{j.title}</td><td>{j.sides.map((x) => (x === 'src' ? 'transcript' : 'translation')).join(', ')}</td><td class="num">{usd(j.usd)}</td></tr>
				{:else}<tr><td colspan="4" class="dim">None yet.</td></tr>{/each}
			</tbody>
		</table></div>
	</section>
{:else}
	<p class="dim">Loading…</p>
{/if}

<style>
	.switches {
		display: grid;
		gap: 10px;
	}
	.switches .small {
		display: block;
		margin-left: 1.6em;
	}
</style>
