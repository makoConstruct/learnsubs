<script lang="ts">
	import { tick } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { fromTail, place, refit, type Cycle } from './cycle';
	import Disc from './Disc.svelte';
	import { mapView } from './map-open.svelte';
	import Telemetry from './Telemetry.svelte';
	import type { PeerRow, Session } from './session.svelte';
	import { peerStatus } from './peer-status';
	import { t, tAround } from '../i18n/index.svelte';
	import { errorText } from '../errors';

	// While scrolled to the bottom the log cycles (cycle.ts): new messages are written from the top down over the
	// oldest, so nothing on screen moves. Scrolling up, when there's anything above to see, turns it into an ordinary
	// log, newest at the bottom; scrolling back down to the bottom cycles again. The DOM stays in time order for screen
	// readers either way. Above the log (and hidable), who's here, how far behind the room each is, and who may control
	// playback. Each message is marked with where in the film its sender was. Beside the telemetry toggle, "network map"
	// opens the swarm map under the player (map-open.svelte.ts); `map`: there is one to open, so not without a player or
	// over the picture.
	let { session, overlay = false, map = false }: { session: Session; overlay?: boolean; map?: boolean } = $props();

	const kept = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
	const keep = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private window */ } };

	let log: HTMLElement;
	let height = $state(0);
	let cycling = $state(true);
	let cycle: Cycle = $state({ placed: [], cursor: 0 });
	let last: string | undefined; // the newest message laid out in the cycle
	let leftBottom = false;
	let text = $state('');
	let showPeople = $state(kept('cowatch-people') !== 'hidden');
	$effect(() => keep('cowatch-people', showPeople ? 'shown' : 'hidden'));
	let showTelemetry = $state(kept('cowatch-telemetry') === 'shown');
	$effect(() => keep('cowatch-telemetry', showTelemetry ? 'shown' : 'hidden'));
	// The server's clock, for counting down to when a slow peer is ready.
	let now = $state(session.now());
	$effect(() => {
		const timer = setInterval(() => (now = session.now()), 1000);
		return () => clearInterval(timer);
	});

	const msgs = $derived(session.chat);
	const pos = $derived(new Map(cycle.placed.map((p) => [p.id, p.y])));
	const heights = () => msgs.map((m) => ({ id: m._id, h: (log.querySelector(`[data-id="${m._id}"]`) as HTMLElement | null)?.offsetHeight ?? 0 }));

	/** Lay out what's on screen as the bottom of an ordinary log, cycling from the next message on. */
	function restart() {
		cycle = fromTail(heights(), log.clientHeight);
		last = msgs.at(-1)?._id;
	}
	$effect(() => {
		void msgs;
		if (!log) return;
		tick().then(() => {
			if (!cycling) return fits() && resume();
			const from = msgs.findIndex((m) => m._id === last) + 1;
			if (!from && last) return restart();
			const hs = heights();
			let c = cycle;
			for (let i = from; i < hs.length; i++) c = place(c, hs[i].id, hs[i].h, log.clientHeight);
			cycle = c;
			last = msgs.at(-1)?._id;
		});
	});
	// A change in height leaves what's on screen where it is, unless it no longer fits.
	$effect(() => {
		void height;
		if (cycling && log) tick().then(() => {
			const c = refit(cycle, new Map(heights().map((m) => [m.id, m.h])), log.clientHeight);
			if (c) cycle = c;
			else restart();
		});
	});

	/** Is any message out of sight (covered, or cut off at the top)? Only then is there anything to scroll up to. */
	const hidden = () => cycle.placed.length < msgs.length || cycle.placed.some((p) => p.y < 0);
	const fits = () => log.scrollHeight <= log.clientHeight + 2;
	const atBottom = () => log.scrollTop + log.clientHeight >= log.scrollHeight - 2;
	function resume() {
		cycling = true;
		tick().then(restart);
	}
	async function linear(dy: number) {
		cycling = false;
		leftBottom = false;
		await tick();
		log.scrollTop = log.scrollHeight - log.clientHeight + dy;
		if (fits() || atBottom()) resume(); // nothing to scroll through after all
	}
	function onwheel(e: WheelEvent) {
		if (cycling) {
			// Otherwise the page scrolls as usual.
			if (e.deltaY < 0 && hidden()) { e.preventDefault(); linear(e.deltaY); }
		} else if (e.deltaY > 0 && atBottom()) resume();
	}
	let touchY = 0;
	function ontouchmove(e: TouchEvent) {
		const y = e.touches[0].clientY;
		if (cycling && y > touchY + 8 && hidden()) linear(touchY - y);
		touchY = y;
	}
	function onkeydown(e: KeyboardEvent) {
		if (cycling && hidden() && ['ArrowUp', 'PageUp', 'Home'].includes(e.key)) { e.preventDefault(); linear(e.key === 'ArrowUp' ? -40 : -log.clientHeight); }
	}
	function onscroll() {
		if (cycling) return;
		if (!atBottom()) leftBottom = true;
		else if (leftBottom) resume();
	}

	function send(e: SubmitEvent) {
		e.preventDefault();
		const body = text;
		if (!body.trim()) return;
		text = '';
		session.say(body).catch((err) => { text ||= body; session.notice = errorText(err); });
	}
	// Messages fade to 0.6 over their first two minutes, by the server's clock, so they're as faded after a reload.
	const fade = (at: number) => (node: HTMLElement) => {
		const a = node.animate([{ opacity: 1 }, { opacity: 0.6 }], { duration: 120_000, delay: at - session.now(), fill: 'forwards' });
		return () => a.cancel();
	};
	const filmTime = (at: number) => {
		const s = Math.floor(at), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
		return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
	};

	const peers = $derived(session.room?.peers ?? []);
	// People show as their disc and name; a click on the disc hides their name (wherever they appear here), and another
	// shows it again.
	const unnamed = new SvelteSet<string>();
	function reveal(peer: string) {
		if (!unnamed.delete(peer)) unnamed.add(peer);
		if (cycling) tick().then(restart); // names change heights: lay out afresh
	}
	// How everyone who's said something looks now, here or gone: a message shows its sender as they are, not as they were.
	const looks = $derived(new Map([...(session.room?.gone ?? []), ...peers].map((p) => [p._id as string, p])));
	const nameOf = (id: string | undefined) => peers.find((p) => p._id === id)?.name;
	const via = (p: PeerRow) => { const parent = session.parentOf(p); return parent ? t('cowatch.chat.via', { name: nameOf(parent) ?? '' }) : undefined; };

	// Whoever acts on the room (plays, pauses, seeks, puts a film on, grants control) has their disc bump, wherever it
	// appears here, so everyone sees who did it: out to 1.2x over 100ms, back over 700ms. Actions from before we arrived don't.
	let seenAct: number | undefined;
	let section: HTMLElement;
	$effect(() => {
		const a = session.room?.acted;
		if (!session.room) return;
		const fresh = seenAct !== undefined && a && a.at !== seenAct;
		seenAct = a?.at ?? 0;
		if (fresh) for (const d of section.querySelectorAll(`.who[data-peer="${a.peer}"] .disc`))
			d.animate([{ transform: 'scale(1)', easing: 'ease-out' }, { transform: 'scale(1.2)', offset: 0.125, easing: 'ease-in-out' }, { transform: 'scale(1)' }], { duration: 800 });
	});

	// Controllers are told once, by the first person here who can't control playback, what the icon does.
	let hintDismissed = $state(kept('cowatch-control-hint') === 'dismissed');
	const hintFor = $derived(session.canControl && !hintDismissed ? peers.find((p) => !p.control)?._id : undefined);
	const [hintBefore, hintAfter] = $derived(tAround('cowatch.chat.hint', 'icon'));
	function dismissHint() {
		hintDismissed = true;
		keep('cowatch-control-hint', 'dismissed');
	}
	// While everyone may control playback, everyone shows with control and nobody's can be taken away one by one.
	const everyone = $derived(!!session.room?.everyone);
	function toggleControl(p: PeerRow) {
		dismissHint();
		session.grant(p._id, !p.control);
	}
</script>

{#snippet who(peer: string, name: string, hue: number, angle: number)}
	<button class="who" type="button" data-peer={peer} aria-label={name} aria-pressed={!unnamed.has(peer)} onclick={() => reveal(peer)}><Disc {hue} {angle} /></button>{#if !unnamed.has(peer)}<b>{name}</b>{/if}
{/snippet}

<section class="chat" class:overlay aria-label={t('cowatch.chat.label')} bind:this={section}>
	<div class="heads">
		<button class="people" type="button" aria-expanded={showPeople} onclick={() => (showPeople = !showPeople)}>
			{t('cowatch.chat.here', { count: peers.length })} <span aria-hidden="true">{showPeople ? '▴' : '▾'}</span>
		</button>
		<button class="people" type="button" aria-expanded={showTelemetry} onclick={() => (showTelemetry = !showTelemetry)}>
			{t('cowatch.telemetry.open')} <span aria-hidden="true">{showTelemetry ? '▴' : '▾'}</span>
		</button>
		{#if map}
			<button class="people" type="button" aria-expanded={mapView.open} onclick={() => (mapView.reveal = mapView.open = !mapView.open)}>
				{t('cowatch.telemetry.map')} <span aria-hidden="true">{mapView.open ? '▴' : '▾'}</span>
			</button>
		{/if}
	</div>
	{#if showPeople}
		<ul class="roster" aria-label={t('cowatch.chat.roster')}>
			<li>
				<span class="all">{t('cowatch.chat.everyone')}</span>
				<button class="ctl" type="button" aria-pressed={everyone} disabled={!session.canControl} aria-label={t('cowatch.chat.everyone')}
					title={session.canControl ? (everyone ? t('cowatch.chat.canTake') : t('cowatch.chat.cannotGive')) : everyone ? t('cowatch.chat.can') : t('cowatch.chat.cannot')}
					onclick={() => { dismissHint(); session.everyone(!everyone); }}>
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5 18 12 8 18.5Z" /></svg>
				</button>
			</li>
			{#each peers as p (p._id)}
				<li class:behind={p.lag >= 3 && !p.joining} data-seed={p.film === session.film?.id && session.seed(p) ? 'true' : undefined}>
					{@render who(p._id, p.name, p.hue, p.angle)}{#if p._id === session.me}<span class="t">{t('cowatch.chat.you')}</span>{/if}
					<span class="where" title={via(p)}>{peerStatus(p, session.film, now, session.progress(p), session.seed(p))}</span>
					<button class="ctl" type="button" aria-pressed={p.control} disabled={!session.canControl || everyone || p._id === session.me}
						aria-label={p.control ? t('cowatch.chat.canAria', { name: p.name }) : t('cowatch.chat.cannotAria', { name: p.name })}
						title={session.canControl && !everyone && p._id !== session.me ? (p.control ? t('cowatch.chat.canTake') : t('cowatch.chat.cannotGive')) : p.control ? t('cowatch.chat.can') : t('cowatch.chat.cannot')}
						onclick={() => toggleControl(p)}>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5 18 12 8 18.5Z" /></svg>
					</button>
				</li>
				{#if hintFor === p._id}
					<li class="hint" role="note">
						<span>{hintBefore}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5 18 12 8 18.5Z" /></svg>{hintAfter}</span>
						<button type="button" aria-label={t('cowatch.chat.dismiss')} onclick={dismissHint}>×</button>
					</li>
				{/if}
			{/each}
		</ul>
	{/if}
	{#if showTelemetry}<Telemetry {session} />{/if}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions: scrollable with the keyboard -->
	<div class="chatlog" class:cycling bind:this={log} bind:clientHeight={height} role="log" aria-label={t('cowatch.chat.messages')} tabindex="0"
		{onwheel} {onscroll} {onkeydown} ontouchstart={(e) => (touchY = e.touches[0].clientY)} {ontouchmove}>
		{#each msgs as m (m._id)}
			<p class="msg" data-id={m._id} style:top={cycling ? `${pos.get(m._id) ?? 0}px` : undefined} class:off={cycling && !pos.has(m._id)} {@attach fade(m.at)}>
				{#if m.t !== undefined}<span class="t" class:other={m.film !== session.film?.id} title={m.film !== session.film?.id ? t('cowatch.chat.earlierFilm') : t('cowatch.chat.filmPosition')}>{filmTime(m.t)}</span>{/if}
				{#if looks.get(m.peer)}{@const look = looks.get(m.peer)!}{@render who(m.peer, look.name, look.hue, look.angle)}{/if} {m.text}
			</p>
		{/each}
		{#if cycling && cycle.placed.length && cycle.cursor < height}
			<i class="cursor" style:top="{cycle.cursor}px" aria-hidden="true"></i>
		{/if}
		{#if !msgs.length}<p class="empty">{t('cowatch.chat.empty')}</p>{/if}
	</div>
	{#if session.notice}<p class="notice" role="status">{session.notice}</p>{/if}
	<form onsubmit={send}>
		<!-- A one-line textarea, not an input: mobile browsers put their autofill bar (keys, cards) over the keyboard for
			inputs whatever autocomplete says, and leave textareas alone. Enter still sends. -->
		<textarea bind:value={text} rows="1" maxlength="500" placeholder={t('cowatch.chat.placeholder')} aria-label={t('cowatch.chat.message')}
			autocomplete="off" enterkeyhint="send" oninput={() => (text = text.replace(/\n/g, ' '))} onkeydown={(e) => {
				if (e.key === 'Escape') (e.currentTarget as HTMLElement).blur();
				else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
			}}></textarea>
	</form>
</section>

<style>
	.chat { flex: 1; min-width: 0; display: flex; flex-direction: column; font: 13.5px/1.45 var(--sans); color: #e9ebee; }
	.chatlog { position: relative; flex: 1; min-height: 0; overflow-y: auto; padding: 0 12px; overscroll-behavior: contain; }
	.chatlog.cycling { overflow: hidden; }
	.msg { margin: 0; padding: 5px 0; overflow-wrap: anywhere; }
	.cycling .msg { position: absolute; inset-inline: 12px; }
	.msg.off { visibility: hidden; }
	b { font-weight: 600; margin-inline-end: 6px; }
	.t { font: 11px var(--mono); color: #8c939c; margin-inline-end: 6px; }
	.t.other { opacity: .5; }
	.who { display: inline-grid; place-items: center; padding: 2px; margin: -2px 4px -2px -2px; border: 0; border-radius: 50%; background: none; color: inherit; cursor: pointer; vertical-align: -0.15em; }
	.who:hover { background: #ffffff18; }
	.cursor { position: absolute; inset-inline: 12px; height: 3px; background: #ffffff1f; }
	.empty { color: #8c939c; margin: 12px 0; }
	.heads { display: flex; gap: 2px; margin: 6px 8px 0; }
	.people { align-self: flex-start; margin: 0; padding: 2px 6px; font: 11px var(--mono); color: #8c939c; background: none; border: 0; border-radius: 4px; cursor: pointer; }
	.people:hover { color: #e9ebee; background: #ffffff10; }
	.roster { list-style: none; margin: 0; padding: 2px 12px 8px; max-height: 8em; overflow-y: auto; flex: 0 0 auto; font-size: 12.5px; border-bottom: 3px solid #ffffff10; }
	.roster li { display: flex; align-items: center; min-height: 24px; }
	.roster .all { margin-inline-end: auto; font-weight: 600; }
	.roster .where { margin-inline-start: auto; color: #8c939c; white-space: nowrap; font-variant-numeric: tabular-nums; }
	.roster .behind .where { color: #f0b26a; }
	.ctl { display: grid; place-items: center; width: 28px; height: 28px; margin-inline-start: 8px; padding: 0; border: 0; border-radius: 4px; background: none; color: #e9ebee; cursor: pointer; }
	.ctl svg, .hint svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linejoin: round; }
	.ctl svg { width: 19px; height: 19px; }
	.ctl[aria-pressed=true] svg { fill: currentColor; }
	.ctl:not(:disabled):hover { background: #ffffff18; }
	.ctl:disabled { cursor: default; opacity: .7; }
	.hint { display: flex; gap: 8px; align-items: flex-start; margin: 2px 0 4px; padding: 6px 8px; border-inline-start: 3px solid #f0b26a; background: #ffffff0a; color: #e9ebee; }
	.hint svg { vertical-align: -0.15em; }
	.hint button { margin-inline-start: auto; padding: 0 4px; border: 0; background: none; color: #8c939c; font-size: 15px; line-height: 1; cursor: pointer; }
	.hint button:hover { color: #e9ebee; }
	.notice { margin: 0; padding: 6px 12px; font-size: 12.5px; color: #f0b26a; }
	form { padding: 8px 12px 10px; }
	textarea { display: block; width: 100%; font: inherit; color: inherit; background: #ffffff0d; border: 0; border-radius: 6px; padding: 8px 10px; resize: none; overflow: hidden; white-space: nowrap; }
	textarea:focus { outline: 2px solid #ffffff40; }
	.overlay { text-shadow: 0 1px 2px #000, 0 0 6px #000; }
	.overlay .roster { border-bottom: 0; }
	.overlay .hint { background: #00000080; }
	.overlay textarea { background: #00000059; }
	.chatlog:focus-visible { outline: 2px solid #ffffff40; outline-offset: -2px; }
</style>
