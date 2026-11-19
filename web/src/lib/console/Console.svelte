<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { ConvexClient } from 'convex/browser';
	import { setConvexClientContext } from 'convex-svelte';
	import type { FunctionReturnType } from 'convex/server';
	import type { internal } from '../../../convex/_generated/api';
	import { adminCall, adminQuery } from '#lib/admin.svelte.ts';
	import LibraryAdmin from '#lib/library/LibraryAdmin.svelte';
	import ReportsAdmin from './ReportsAdmin.svelte';
	import { usd as micros } from '#lib/money.ts';

	// Only under `npm run console`: every call goes through the local POST /__admin with the deploy key (#lib/admin.svelte.ts).
	// Public calls below (the library tools' lookups) get their own client on the same deployment, not the site's.
	const deployment = __ADMIN_CONVEX_URL__;
	const convex = setConvexClientContext(new ConvexClient(deployment));
	onDestroy(() => void convex.close());
	const fail = (e: unknown) => (e instanceof Error ? e.message : String(e));
	let days = $state(30);
	// The window's first UTC day, `days - 1` days before today's. Worked out when `days` changes, not on each poll, so a poll
	// repeats the same args and Convex answers it from its cache until the data changes; past midnight it keeps
	// yesterday's window until `days` changes or a reload.
	const DAY = 86_400_000;
	const fromDay = () => Math.floor(Date.now() / DAY) - days + 1;
	const spend = adminQuery<FunctionReturnType<typeof internal.console.spend>>('console.spend', () => ({ fromDay: fromDay() }));
	const films = adminQuery<FunctionReturnType<typeof internal.console.films>>('console.films', () => ({ since: fromDay() * DAY }));
	const settings = adminQuery<FunctionReturnType<typeof internal.settings.get>>('settings.get');
	let switchNote = $state('');
	// Saves a switch; false when it was rejected (the note says why).
	const toggle = (patch: { lockAll?: boolean; lockTranscribe?: boolean; notifyOnUse?: boolean; notifyOnReport?: boolean; spendCapUsd?: number | null }) => {
		switchNote = '';
		return adminCall('settings.set', patch).then(() => true, (e) => { switchNote = fail(e); return false; }).finally(settings.refresh);
	};
	// A checkbox's save; a rejected one puts the box back as it was.
	const flip = (box: HTMLInputElement, patch: Parameters<typeof toggle>[0]) => { const was = !box.checked; void toggle(patch).then((ok) => { if (!ok) box.checked = was; }); };
	// The economy's amounts are µUSD (convex/economy.ts), edited here in dollars.
	const eco = adminQuery<FunctionReturnType<typeof internal.economy.consoleEconomy>>('economy.consoleEconomy');
	let grantEmail = $state(''), grantAmount = $state<number | null>(null), grantNote = $state(''), ecoNote = $state(''), refitNote = $state('');
	async function grant() {
		grantNote = '';
		const amount = Math.round((grantAmount ?? 0) * 1e6);
		try {
			await adminCall('economy.grant', { email: grantEmail, amount });
			grantNote = `Granted ${micros(amount)} to ${grantEmail}.`; grantAmount = null;
		} catch (e) { grantNote = fail(e); }
		eco.refresh();
	}
	// A pool or the margin (shown as a percent), saved when its field changes.
	// An empty field is not saved; after a rejected save the field goes back to the server's value.
	async function setEco(input: HTMLInputElement, was: number, patch: { dailyAllowance?: number; freeAnon?: number; freeAccount?: number; freePerAccount?: number; margin?: number }) {
		ecoNote = '';
		if (!input.value.trim()) return void (input.value = String(was));
		try { await adminCall('settings.set', patch); } catch (e) { ecoNote = fail(e); input.value = String(was); }
		eco.refresh();
	}
	const refit = async () => {
		refitNote = '';
		try { await adminCall('economy.refitNow'); eco.refresh(); refitNote = 'Refit requested. With fewer than 20 jobs with costs it leaves the estimator as it is.'; } catch (e) { refitNote = fail(e); }
	};
	// CSV of the economy's jobs, built here. Fields are quoted when they hold a comma, quote or newline.
	const cell = (v: unknown) => { const t = v === undefined || v === null ? '' : String(v); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
	const KINDS = ['transcribe', 'gloss', 'align', 'readings', 'influence'] as const;
	function downloadCsv(jobs: NonNullable<typeof eco.data>['jobs']) {
		const head = ['id', 'at', 'title', 'status', 'minutes', 'transcriber', 'srcChars', 'srcGuessed', 'trChars', 'align', 'aids', 'translations',
			'transcribed', 'words', 'pairs', ...KINDS.map((k) => `cost_${k}`), 'cost', 'pred', 'low', 'high', 'charged', 'free'];
		const rows = jobs.map((j) => [j.id, new Date(j.at).toISOString(), j.title, j.status, j.q.minutes, j.q.transcriber, j.q.srcChars, j.q.srcGuessed, j.q.trChars, j.q.align, j.q.aids, j.q.translations,
			j.measured.transcribed, j.measured.words, j.measured.pairs, ...KINDS.map((k) => j.costs?.[k]), j.cost, j.pred, j.estimate?.low, j.estimate?.high, j.charged, j.free]);
		const url = URL.createObjectURL(new Blob(['\uFEFF' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }));
		const a = document.createElement('a');
		a.href = url; a.download = 'learnsubs-jobs.csv'; a.click();
		URL.revokeObjectURL(url);
	}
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
			await adminCall('settings.subscribe', { endpoint: sub.endpoint, p256dh: j.keys!.p256dh, auth: j.keys!.auth });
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
				await adminCall('settings.unsubscribe', { endpoint: sub.endpoint });
				await sub.unsubscribe();
			}
			push = 'off';
		} catch (e) {
			push = 'on';
			pushError = e instanceof Error ? e.message : String(e);
		}
	}
	const usd = (x: number) => `$${x.toFixed(x < 1 ? 3 : 2)}`;
</script>

<svelte:head><title>Console · The Learnsubs Archive</title></svelte:head>

<div class="mast measure">
	<div class="kicker">Console · <span class="mono">{deployment}</span></div>
	<h1>Spend</h1>
</div>

{#if spend.error && !spend.data}
	<p class="error small" role="alert">{spend.error.message}</p>
{:else if spend.data}
	{@const s = spend.data}
	<ReportsAdmin />
	<LibraryAdmin />

	<p class="small" style="margin-top:24px">
		Last
		{#each [7, 30, 90] as d (d)}<button class="linkbtn" style="margin-left:10px" aria-pressed={days === d} onclick={() => (days = d)}>{d} days</button>{/each}
	</p>
	<dl class="facts section" style="margin-top:20px">
		<dt>Total</dt><dd>{usd(s.total)}</dd>
		<dt>Generated text</dt><dd>{usd(s.generated)} · {Math.round(s.share * 100)}%</dd>
		{#if films.data}<dt>Jobs</dt><dd>{films.data.jobs}{films.data.more ? '+' : ''}, {films.data.genJobs.length} with generated text</dd>{/if}
	</dl>

	{#if settings.data}
		{@const st = settings.data}
		<section class="section">
			<h3>Switches</h3>
			<div class="switches">
				<label><input type="checkbox" checked={st.lockTranscribe} onchange={(e) => flip(e.currentTarget, { lockTranscribe: e.currentTarget.checked })} />
					Lock transcription <span class="dim small">New jobs need subtitles in the spoken language, so nothing is transcribed.</span></label>
				<label><input type="checkbox" checked={st.lockAll} onchange={(e) => flip(e.currentTarget, { lockAll: e.currentTarget.checked })} />
					Lock everything <span class="dim small">No new jobs start. Running ones finish.</span></label>
				<label><input type="checkbox" checked={st.notifyOnUse} onchange={(e) => flip(e.currentTarget, { notifyOnUse: e.currentTarget.checked })} />
					Notify when anyone starts a job</label>
				<label><input type="checkbox" checked={st.notifyOnReport} onchange={(e) => flip(e.currentTarget, { notifyOnReport: e.currentTarget.checked })} />
					Notify on each problem report</label>
				<label>Spend cap $<input type="number" min="0" step="any" style="width:6em" value={st.spendCapUsd ?? ''} placeholder={String(st.defaultSpendCapUsd)} onchange={(e) => setCap(e.currentTarget.value)} />
					an hour <span class="dim small">Locks everything when spend over the last hour reaches it. Empty: the default, ${st.defaultSpendCapUsd}.</span></label>
			</div>
			{#if switchNote}<p class="error small" role="status">{switchNote}</p>{/if}
			<p class="small" style="margin-top:16px">
				Notifications on this browser:
				{#if push === 'unsupported'}<span class="dim">this browser can't receive them.</span>
				{:else if push === 'denied'}<span class="error">blocked in the browser's site settings.</span>
				{:else if push === 'on'}on · <button class="linkbtn" onclick={() => adminCall('settings.test').catch((e) => (pushError = e instanceof Error ? e.message : String(e)))}>send a test</button> · <button class="linkbtn" onclick={pushOff}>turn off</button>
				{:else if push === 'busy'}<span class="dim">…</span>
				{:else}<button class="linkbtn" onclick={pushOn}>turn on</button>{/if}
			</p>
			{#if pushError}<p class="error small">{pushError}</p>{/if}
			<p class="dim small measure">Spend alerts go to every browser with notifications on, when spend over the last hour reaches {st.milestones.map((m) => usd(m)).join(', ')}. Each milestone alerts at most once an hour.</p>
		</section>

		<section class="section">
			<h3>Economy</h3>
			{#if eco.data}
				{@const e = eco.data}
				<p class="dim small measure">Free generations anyone gets a day (reset at 00:00 New Zealand time, used before the pools; /get shows them added to Anonymous left), those left in each pool, the free ones one account may use, and the margin added to paid generations.</p>
				<div class="switches">
					<label>Daily allowance <input type="number" min="0" step="1" style="width:6em" value={e.pools.dailyAllowance} onchange={(ev) => setEco(ev.currentTarget, e.pools.dailyAllowance, { dailyAllowance: Number(ev.currentTarget.value) })} /> <span class="dim">{e.pools.freeDaily} left today</span></label>
					<label>Anonymous left <input type="number" min="0" step="1" style="width:6em" value={e.pools.freeAnon} onchange={(ev) => setEco(ev.currentTarget, e.pools.freeAnon, { freeAnon: Number(ev.currentTarget.value) })} /></label>
					<label>Signed-in left <input type="number" min="0" step="1" style="width:6em" value={e.pools.freeAccount} onchange={(ev) => setEco(ev.currentTarget, e.pools.freeAccount, { freeAccount: Number(ev.currentTarget.value) })} /></label>
					<label>Per account <input type="number" min="0" step="1" style="width:6em" value={e.pools.freePerAccount} onchange={(ev) => setEco(ev.currentTarget, e.pools.freePerAccount, { freePerAccount: Number(ev.currentTarget.value) })} /></label>
					<label>Margin <input type="number" min="0" step="any" style="width:6em" value={+(e.margin * 100).toFixed(4)} onchange={(ev) => setEco(ev.currentTarget, +(e.margin * 100).toFixed(4), { margin: Number(ev.currentTarget.value) / 100 })} />%</label>
				</div>
				{#if ecoNote}<p class="error small" role="status">{ecoNote}</p>{/if}
			{/if}
			<form class="grant" onsubmit={(e) => { e.preventDefault(); void grant(); }}>
				<input type="email" placeholder="Account email" aria-label="Account email" required bind:value={grantEmail} />
				$<input type="number" step="any" style="width:6em" placeholder="5" aria-label="Amount in dollars" required bind:value={grantAmount} />
				<button class="btn small">Grant credit</button>
			</form>
			{#if grantNote}<p class="small" role="status">{grantNote}</p>{/if}
		</section>
	{/if}

	{#if eco.data}
		{@const e = eco.data}
		{@const est = e.estimator}
		<section class="section">
			<h3>Estimator</h3>
			<p class="dim small measure">{est.fittedAt ? `Fitted ${new Date(est.fittedAt).toISOString().slice(0, 16).replace('T', ' ')} from ${est.n} jobs.` : 'Defaults, never fitted.'}
				p10 {est.low} · p95 {est.high} · {est.cpm} characters a minute.</p>
			<div class="tablewrap"><table class="list">
				<thead><tr><th>Rate</th><th class="num">µUSD per unit</th></tr></thead>
				<tbody>{#each Object.entries(est.rates) as [r, v] (r)}<tr><td>{r}</td><td class="num">{+v.toFixed(4)}</td></tr>{/each}</tbody>
			</table></div>
			<div class="tablewrap"><table class="list">
				<thead><tr><th>Kind</th><th class="num">n</th><th class="num">r2</th></tr></thead>
				<tbody>{#each KINDS as k (k)}<tr><td>{k}</td><td class="num">{est.n}</td><td class="num">{est.r2[k] === undefined ? '–' : est.r2[k]!.toFixed(2)}</td></tr>{/each}</tbody>
			</table></div>
			<p class="small"><button class="btn small" onclick={refit}>Refit now</button> <button class="btn small" onclick={() => downloadCsv(e.jobs)}>Download CSV</button></p>
			{#if refitNote}<p class="small" role="status">{refitNote}</p>{/if}
			<p class="dim small measure">The last 50 jobs. Marked when the cost plus margin went over the top of the range shown.</p>
			<div class="tablewrap"><table class="list">
				<thead><tr><th>Film</th><th class="num">Minutes</th><th class="num">Predicted</th><th class="num">Cost</th><th class="num">Cost ÷ pred</th><th class="num">Range</th><th class="num">Charged</th></tr></thead>
				<tbody>
					{#each e.jobs.slice(0, 50) as j (j.id)}
						<tr class:warn={j.cost !== undefined && !!j.estimate && j.cost * (1 + e.margin) > j.estimate.high}>
							<td><a href="/job/{j.id}">{j.title}</a></td>
							<td class="num">{j.q.minutes}</td>
							<td class="num">{micros(j.pred)}</td>
							<td class="num">{j.cost === undefined ? '–' : micros(j.cost)}</td>
							<td class="num">{j.cost === undefined || !j.pred ? '–' : (j.cost / j.pred).toFixed(2)}</td>
							<td class="num">{j.estimate ? `${micros(j.estimate.low)}–${micros(j.estimate.high)}` : '–'}</td>
							<td class="num">{j.charged === undefined ? '–' : micros(j.charged)}</td>
						</tr>
					{:else}<tr><td colspan="7" class="dim">No jobs with an estimate yet.</td></tr>{/each}
				</tbody>
			</table></div>
		</section>
	{/if}

	{#if films.error && !films.data}<p class="error small" role="alert">{films.error.message}</p>{/if}
	{#if films.data}
	{@const f = films.data}
	<section class="section">
		<h3>Films</h3>
		<p class="dim small measure">The newest 50 jobs in this window, and any still being processed, those first.</p>
		<div class="tablewrap"><table class="list">
			<thead><tr><th>When</th><th>Film</th><th class="num">Minutes</th><th>Status</th><th class="num">Spend</th></tr></thead>
			<tbody>
				{#each f.films as j (j.id)}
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
	{/if}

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

	{#if films.data}
	<section class="section">
		<h3>Generations</h3>
		<p class="dim small measure">Jobs whose text we generated.</p>
		<div class="tablewrap"><table class="list">
			<thead><tr><th>When</th><th>Film</th><th>Generated</th><th class="num">Spend</th></tr></thead>
			<tbody>
				{#each films.data.genJobs as j (j.id)}
					<tr><td class="mono small">{new Date(j.at).toISOString().slice(0, 16).replace('T', ' ')}</td><td>{j.title}</td><td>{j.sides.map((x) => (x === 'src' ? 'transcript' : 'translation')).join(', ')}</td><td class="num">{usd(j.usd)}</td></tr>
				{:else}<tr><td colspan="4" class="dim">None yet.</td></tr>{/each}
			</tbody>
		</table></div>
	</section>
	{/if}
{:else}
	<p class="dim">Loading…</p>
{/if}

<style>
	.grant { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:16px; }
	.grant input { font:15px var(--sans); background:var(--bg); color:var(--ink); border:var(--line) solid var(--rule); padding:6px; }
	tr.warn td { color: var(--warn); }
	.switches {
		display: grid;
		gap: 10px;
	}
	.switches .small {
		display: block;
		margin-left: 1.6em;
	}
</style>
