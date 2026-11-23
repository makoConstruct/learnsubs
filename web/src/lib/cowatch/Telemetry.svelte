<script lang="ts">
	import Disc from './Disc.svelte';
	import { otherLinks } from './cards';
	import type { Session } from './session.svelte';
	import { peerBuffer, rates, type Rate, type Telemetry } from './telemetry';
	import { i18n, t } from '../i18n/index.svelte';
	import { displayLocales } from '../languages';

	// Each person here as this browser sees them: how many lanes link it to them, the path of that
	// link (candidate types, protocol, family) and its round trip, what it receives from and sends them, their NAT class
	// where they have shared it and the IP families they reach the internet in, and how much of the film they have, with
	// the seconds of it they hold without a gap from where they play (where this browser knows their pieces). A path is
	// P2P, or TURN when a relay carries it; your own row counts the relays brought to the session. Measured every second
	// while shown; paths every 2. Where this browser holds a peer's card (cards.ts, passed on peer to peer every few
	// seconds), it adds that peer's own links to others here, each P2P or TURN with its round trip and rates; and their NAT
	// class (or mapping), IP families and buffer come from the card where this browser doesn't know them itself.
	let { session }: { session: Session } = $props();
	let snap = $state<Telemetry | null>(null);
	let measured = $state<{ peers: Map<string, Rate>; total: Rate }>({ peers: new Map(), total: { down: 0, up: 0 } });
	$effect(() => {
		let ticks = 0, before: Telemetry | null = null;
		const take = () => {
			const next = session.telemetry(ticks++ % 2 === 0);
			measured = next ? rates(before, next) : { peers: new Map(), total: { down: 0, up: 0 } };
			snap = before = next;
		};
		take();
		const timer = setInterval(take, 1000);
		return () => clearInterval(timer);
	});

	const peers = $derived(session.room?.peers ?? []);
	const names = $derived(new Map<string, string>(peers.map((p) => [p._id, p.name])));
	const brought = $derived(peers.filter((p) => p.control && p.relay).length); // as cowatch.relays hands them out
	const number = $derived((i18n.tag, new Intl.NumberFormat(displayLocales(), { maximumFractionDigits: 1 })));
	const percent = $derived((i18n.tag, new Intl.NumberFormat(displayLocales(), { style: 'percent' })));
	const rate = (bits: number | undefined) => bits === undefined ? '—' : bits < 1e6 ? `${number.format(Math.round(bits / 1e3))} kb/s` : `${number.format(bits / 1e6)} Mb/s`;
</script>

<div class="telemetry">
	<ul>
		{#each peers as p (p._id)}
			{@const me = p._id === session.me}
			{@const link = snap?.links.find((l) => l.peer === p._id)}
			{@const r = me ? measured.total : measured.peers.get(p._id)}
			{@const card = me ? undefined : snap?.cards.find((c) => c.id === p._id)}
			{@const nat = me ? snap?.nat : (snap?.nats[p._id] ?? card?.nat ?? card?.mapping)}
			{@const others = card ? otherLinks(card, session.me!, (id) => names.has(id)) : []}
			{@const has = session.progress(p)}
			<li>
				<div class="line">
					<Disc hue={p.hue} angle={p.angle} sat={p.sat} shift={p.shift} /><b>{p.name}</b>
					<span>{me ? t('cowatch.chat.you') : link ? t('cowatch.telemetry.neighbour') + (link.lanes > 1 ? ` ×${link.lanes}` : '') : t('cowatch.telemetry.none')}</span>
					<span class="dim">NAT {nat ?? '—'}{me ? ` · ${session.mapping}` : ''} · {(me ? session.reach : (link?.ip ?? card?.ip)) ?? '—'}</span>
					{#if me}<span class="dim">TURN ×{brought}</span>{/if}
				</div>
				<div class="line dim">
					{#if link?.path}{@const relayed = link.path.local === 'relay' || link.path.remote === 'relay'}<span><span class:turn={relayed}>{relayed ? 'TURN' : 'P2P'}</span> {link.path.local} → {link.path.remote} · {link.path.protocol}{link.path.family ? `/${link.path.family}` : ''}</span>{/if}
					{#if link?.path?.rttMs !== undefined}<span>{number.format(link.path.rttMs)} ms</span>{/if}
					{#if me || link}<span>↓ {rate(r?.down)}</span><span>↑ {rate(r?.up)}</span>{/if}
					{#if has !== undefined}{@const buffer = snap ? peerBuffer(snap, p._id, session.me) : undefined}<span>{t('cowatch.telemetry.has', { percent: percent.format(has) })} · +{buffer === undefined ? '—' : number.format(Math.floor(buffer))} s</span>{/if}
				</div>
				{#if others.length}
					<div class="line dim"><span>{#each others as l, i}{i ? ' · ' : ''}{names.get(l.peer)} <span class:turn={l.relayed}>{l.relayed ? 'TURN' : 'P2P'}</span>{l.rtt === undefined ? '' : ` ${number.format(l.rtt)} ms`} ↓ {rate(l.down)} ↑ {rate(l.up)}{/each}</span></div>
				{/if}
			</li>
		{/each}
	</ul>
</div>

<style>
	.telemetry { flex: 0 0 auto; max-height: 50dvh; overflow-y: auto; padding: 2px 12px 8px; font: 11px var(--sans); font-variant-numeric: tabular-nums; border-bottom: 3px solid #ffffff10; }
	.turn { color: #f0b26a; }
	/* A line wider than the panel runs past its edge and scrolls sideways with no scrollbar, which would add to the
	   panel's height and push the comments down. */
	ul { list-style: none; margin: 0; padding: 0; overflow-x: auto; scrollbar-width: none; }
	li { padding: 3px 0; }
	li + li { border-top: 1px solid #ffffff0d; }
	.line { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; font-variant-numeric: tabular-nums; }
	b { font: 600 12px var(--sans); margin-inline-start: -6px; }
	.dim { color: #9c918c; }
</style>
