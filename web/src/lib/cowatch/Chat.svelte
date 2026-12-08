<script lang="ts">
	import { tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { fromTail, place, refit, type Cycle, type Placed } from './cycle';
	import Disc from './Disc.svelte';
	import PersonCard, { type Person as Mark } from '../PersonCard.svelte';
	import { mapView } from './map-open.svelte';
	import Telemetry from './Telemetry.svelte';
	import type { PeerRow, Session } from './session.svelte';
	import { filmRef } from './room/wire';
	import { peerStatus } from './peer-status';
	import { i18n, t, tAround } from '../i18n/index.svelte';
	import { displayLocales } from '../languages';
	import { errorText } from '../errors';

	// The log is an ordinary one, newest at the bottom, each message pushing the others up from there. In "low motion"
	// it fills the view from the top down instead, like a teletype, so nothing on screen moves when a message comes in
	// (cycle.ts). Once a message doesn't fit, it wraps: the log is scrolled up to put it at the top, and under it,
	// instead of blank space, is a still copy of what was on screen before, written over from the top as more come in.
	// Scrolling up from there moves it all down together, an ordinary log; the bottom is where it was. Above the log
	// (and hidable), who's here, how far behind the room each is, and who
	// may control playback. Each message is marked with where in the film its sender was. Among the messages, smaller and
	// dimmer, what controllers did to playback (state.ts timeline): an icon of it, who, and where in the film it put
	// everyone (or the speed it set); a drag along the bar shows as one. Beside the telemetry toggle,
	// "network map" opens the swarm map under the player (map-open.svelte.ts); `map`: there is one to open, so not
	// without a player or over the picture. `fixed`: in a player filling the screen, which the page can't scroll to keep
	// the input in view.
	let { session, overlay = false, map = false, fixed = false }: { session: Session; overlay?: boolean; map?: boolean; fixed?: boolean } = $props();

	const kept = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
	const keep = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private window */ } };

	let log: HTMLElement;
	let height = $state(0);
	let cycle: Cycle = $state({ placed: [], cursor: 0 });
	let last: string | undefined; // the newest message laid out in the cycle
	let laid = new Set<string>(); // the messages there were then
	let top: string | undefined = $state(); // the message at the top of the view at the bottom (the latest to wrap)
	let stuck = true; // scrolled to the bottom: it stays there
	let cursorEl: HTMLElement | undefined = $state();
	let rest: HTMLElement | undefined = $state();
	const leaving = new SvelteMap<string, Placed>(); // copies of covered messages, still showing while they fade out
	let text = $state('');
	// Who's here: listed in full, as just their discs (compact), or hidden; "N here" steps through them in turn.
	const PEOPLE = ['shown', 'compact', 'hidden'] as const;
	let people: (typeof PEOPLE)[number] = $state(PEOPLE.find((v) => v === kept('cowatch-people')) ?? 'shown');
	$effect(() => keep('cowatch-people', people));
	let showTelemetry = $state(kept('cowatch-telemetry') === 'shown');
	$effect(() => keep('cowatch-telemetry', showTelemetry ? 'shown' : 'hidden'));
	let lowMotion = $state(kept('cowatch-chat-motion') === 'low'); // the teletype: nothing on screen moves
	$effect(() => keep('cowatch-chat-motion', lowMotion ? 'low' : 'push'));
	// The server's clock, for counting down to when a slow peer is ready.
	let now = $state(session.now());
	$effect(() => {
		const timer = setInterval(() => (now = session.now()), 1000);
		return () => clearInterval(timer);
	});

	type Msg = Session['log'][number];
	const msgs = $derived(session.log);
	const byId = $derived(new Map<string, { m: Msg; i: number }>(msgs.map((m, i) => [m._id, { m, i }])));
	// What's on screen at the bottom from before the latest wrap: the copy under the newest messages.
	const shot = $derived.by(() => {
		const from = top === undefined ? 0 : (byId.get(top)?.i ?? 0);
		return [...cycle.placed.filter((p) => (byId.get(p.id)?.i ?? -1) < from), ...leaving.values()];
	});
	// The cursor is a 3px line with as much again clear under it: what it's passed over is hidden down to there.
	const GAP = 6;
	const heights = () => msgs.map((m) => ({ id: m._id, h: msgEl(m._id)?.getBoundingClientRect().height ?? 0 })); // not offsetHeight: rounded, it drifts from the log
	const msgEl = (id: string) => log.querySelector(`[data-id="${id}"]`) as HTMLElement | null;
	const shotEl = (id: string) => log.querySelector(`[data-shot="${id}"]`) as HTMLElement | null;
	const atBottom = () => log.scrollTop + log.clientHeight >= log.scrollHeight - 2;
	/** Once the layout has changed, back to the bottom if it was there. */
	async function settle() {
		const was = stuck;
		await tick();
		if (was) log.scrollTop = log.scrollHeight;
	}

	/** Lay out what's on screen as the bottom of an ordinary log, `free` clear below it, cycling from the next message on. */
	function restart(free = 0) {
		cycle = fromTail(heights(), log.clientHeight - free);
		top = cycle.placed[0]?.id;
		last = msgs.at(-1)?._id;
		laid = new Set(msgs.map((m) => m._id));
		leaving.clear();
		return settle();
	}
	$effect(() => {
		void msgs;
		if (!log) return;
		// Pushed from the bottom, there's nothing to lay out; with no `last`, switching to the teletype starts it afresh.
		if (!lowMotion) { last = undefined; leaving.clear(); settle(); return; }
		tick().then(async () => {
			const from = msgs.findIndex((m) => m._id === last) + 1;
			// A sync's older messages go in above the newest laid out, and what's on screen no longer matches the cycle.
			if (!from || msgs.slice(0, from).some((m) => !laid.has(m._id))) return restart();
			const hs = heights();
			const before = cycle;
			let c = before, wrapped = false;
			for (let i = from; i < hs.length; i++) {
				const at = c.cursor;
				c = place(c, hs[i].id, hs[i].h, log.clientHeight, GAP);
				if (at > 0 && c.cursor === hs[i].h) { wrapped = true; top = hs[i].id; }
			}
			const ids = new Set(c.placed.map((p) => p.id));
			const covered = wrapped && stuck ? before.placed.filter((p) => !ids.has(p.id)) : [];
			for (const p of covered) leaving.set(p.id, p);
			cycle = c;
			last = msgs.at(-1)?._id;
			laid = new Set(msgs.map((m) => m._id));
			const shown = stuck;
			await settle();
			if (wrapped && shown) sweep(covered, before.placed, c.placed, c.cursor);
		});
	});
	// Wrapping back to the top, and only then, is shown: the separator comes down from the top to below the new messages,
	// uncovering them and covering what was there as it passes (what's covered entirely fading out quickly), and flashes,
	// settling back over a second. Later messages write over the old quietly.
	const SWEEP = 200;
	function sweep(covered: Placed[], was: Placed[], now: Placed[], to: number) {
		for (const p of covered) {
			const a = shotEl(p.id)?.animate([{ opacity: 0 }], { duration: SWEEP, fill: 'forwards' });
			const done = () => { if (leaving.get(p.id) === p) leaving.delete(p.id); };
			if (a) a.finished.then(done, done); else done();
		}
		// Easing out; what it uncovers and covers is keyed to where it is, so as to keep pace with it.
		const timing = { duration: SWEEP, easing: 'ease-out' };
		cursorEl?.animate([{ transform: `translateY(${-to}px)` }, { transform: 'none' }], timing);
		cursorEl?.animate([{ background: '#fff' }, { background: '#ffffff1f' }], { duration: 1000, easing: 'ease-out' });
		const at = (y: number) => Math.min(1, Math.max(0, y / to)); // how far along the cursor is when it reaches y
		for (const p of now) {
			const old = was.find((q) => q.id === p.id);
			if (!old) msgEl(p.id)?.animate([
				{ offset: 0, clipPath: 'inset(0 0 100% 0)' }, { offset: at(p.y), clipPath: 'inset(0 0 100% 0)' },
				{ offset: at(p.y + p.h), clipPath: 'inset(0)' }, { offset: 1, clipPath: 'inset(0)' }], timing);
			else if ((p.clip ?? 0) > (old.clip ?? 0)) shotEl(p.id)?.animate([
				{ offset: 0, clipPath: `inset(${old.clip ?? 0}px 0 0 0)` }, { offset: at(p.y + (old.clip ?? 0) - GAP), clipPath: `inset(${old.clip ?? 0}px 0 0 0)` },
				{ offset: 1, clipPath: `inset(${p.clip}px 0 0 0)` }], timing);
		}
	}
	// Scrolled up past it, the copy of the screen from before the latest wrap goes, and coming back down there's just
	// some clear space under the newest message (as much as fits, up to 200px), for the next to be written into.
	function onscroll() {
		stuck = atBottom();
		if (lowMotion && !stuck && shot.length && rest && rest.offsetTop >= log.scrollTop + log.clientHeight) restart(Math.min(200, log.clientHeight / 2));
	}
	// A change in height leaves what's on screen where it is, unless it no longer fits.
	$effect(() => {
		void height;
		if (log) tick().then(() => {
			if (!lowMotion) return settle();
			const c = refit(cycle, new Map(heights().map((m) => [m.id, m.h])), log.clientHeight);
			if (!c) return restart();
			cycle = c;
			settle();
		});
	});

	// Fixed, the input stays above an on-screen keyboard: the log gives up its foot to make room, so its newest messages
	// move up above the input, and once it has none left to give, the input floats up over what's above it.
	let shrink = $state(0), float = $state(0);
	$effect(() => {
		const view = window.visualViewport;
		if (!fixed || !view) { shrink = float = 0; return; }
		let frame = 0;
		const measure = () => {
			frame = 0;
			const covered = Math.max(0, Math.round(section.getBoundingClientRect().bottom - (view.offsetTop + view.height)));
			const room = log.clientHeight + shrink; // the log's height with nothing given up
			shrink = Math.min(covered, room);
			float = covered - shrink;
		};
		const soon = () => { frame ||= requestAnimationFrame(measure); };
		// What's around the log changing (a notice, the roster) changes what it has to give.
		const sized = new ResizeObserver(soon);
		sized.observe(log);
		view.addEventListener('resize', soon);
		view.addEventListener('scroll', soon);
		return () => { cancelAnimationFrame(frame); sized.disconnect(); view.removeEventListener('resize', soon); view.removeEventListener('scroll', soon); };
	});

	function send(e: SubmitEvent) {
		e.preventDefault();
		const body = text;
		if (!body.trim()) return;
		text = '';
		session.say(body).catch((err) => { text ||= body; session.flash(errorText(err)); });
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

	const rateFormat = $derived((i18n.tag, new Intl.NumberFormat(displayLocales(), { maximumFractionDigits: 2 })));

	const filmOn = $derived(session.film ? filmRef(session.film.id) : undefined);
	const peers = $derived(session.room?.peers ?? []);
	// People show as their disc and name; a click on either opens their card: their mark, name and bio.
	let card: PersonCard;
	const open = (peer: string, from: HTMLElement) => { const l = looks.get(peer); if (l) card.show(l, from); };
	// How everyone who's said something looks now, here or gone: a message shows its sender as they are, not as they were.
	const looks = $derived(new Map([...(session.room?.gone ?? []), ...peers].map((p) => [p._id as string, p])));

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

{#snippet disc(peer: string, l: Mark)}
	<button class="who" type="button" data-peer={peer} aria-label={l.name} aria-haspopup="dialog" onclick={(e) => open(peer, e.currentTarget)}><Disc hue={l.hue} angle={l.angle} sat={l.sat} shift={l.shift} /></button>
{/snippet}
{#snippet named(peer: string, name: string)}
	<button class="name" type="button" aria-haspopup="dialog" onclick={(e) => open(peer, e.currentTarget)}>{name}</button>
{/snippet}
{#snippet who(peer: string, l: Mark)}
	{@render disc(peer, l)}{@render named(peer, l.name)}
{/snippet}
<!-- Someone in the list: their disc, ringed by how much of what's left of the film they have; orange while they're behind. -->
{#snippet ringed(p: PeerRow)}
	{@const ahead = filmOn && p.film === filmOn ? session.ahead(p) : undefined}
	<span class="ringed" class:late={p.lag >= 3 && !p.joining}>
		<svg class="ring" viewBox="-10 -10 20 20" aria-hidden="true">
			<circle class="track" r="8.5" />
			{#if ahead}<circle r="8.5" pathLength="100" stroke-dasharray="{ahead * 100} 100" transform="rotate(-90)" />{/if}
		</svg>
		{@render disc(p._id, p)}
	</span>
{/snippet}

<section class="chat" class:overlay aria-label={t('cowatch.chat.label')} bind:this={section} style:padding-bottom={shrink ? `${shrink}px` : undefined}>
	<div class="heads">
		<button class="people" type="button" aria-expanded={people !== 'hidden'} onclick={() => (people = PEOPLE[(PEOPLE.indexOf(people) + 1) % PEOPLE.length])}>
			{t('cowatch.chat.here', { count: peers.length })} <span aria-hidden="true">{people === 'hidden' ? '▾' : '▴'}</span>
		</button>
		<button class="people" type="button" aria-expanded={showTelemetry} onclick={() => (showTelemetry = !showTelemetry)}>
			{t('cowatch.telemetry.open')} <span aria-hidden="true">{showTelemetry ? '▴' : '▾'}</span>
		</button>
		{#if map}
			<button class="people" type="button" aria-expanded={mapView.open} onclick={() => (mapView.reveal = mapView.open = !mapView.open)}>
				{t('cowatch.telemetry.map')} <span aria-hidden="true">{mapView.open ? '▴' : '▾'}</span>
			</button>
		{/if}
		<button class="people" type="button" aria-pressed={lowMotion} onclick={() => (lowMotion = !lowMotion)}>{t('cowatch.chat.lowMotion')}</button>
	</div>
	{#if people === 'compact'}
		<ul class="roster compact" aria-label={t('cowatch.chat.roster')}>
			{#each peers as p (p._id)}
				<li title={`${p.name}\n${peerStatus(p, session.film, now, session.progress(p), session.seed(p))}`}>{@render ringed(p)}</li>
			{/each}
		</ul>
	{:else if people === 'shown'}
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
				<li class:behind={p.lag >= 3 && !p.joining} data-seed={filmOn && p.film === filmOn && session.seed(p) ? 'true' : undefined}>
					{@render ringed(p)}{@render named(p._id, p.name)}{#if p._id === session.me}<span class="t">{t('cowatch.chat.you')}</span>{/if}
					<span class="where">{peerStatus(p, session.film, now, session.progress(p), session.seed(p))}</span>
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
	{#snippet line(m: Msg)}
		{#if 'act' in m}
			<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
				{#if m.act === 'play'}<path d="M8 5.5 18 12 8 18.5Z" />
				{:else if m.act === 'pause'}<path d="M7 5.5h3.5v13H7ZM13.5 5.5H17v13h-3.5Z" />
				{:else if m.act === 'seek'}<path d="M4.5 6.5 11 12l-6.5 5.5ZM12.5 6.5 19 12l-6.5 5.5Z" />
				{:else}<path class="line" d="M4.5 16.5a7.5 7.5 0 1 1 15 0M12 16.5l3.5-4.5" />{/if}
			</svg>
			{#if looks.get(m.peer)}{@const look = looks.get(m.peer)!}{@render who(m.peer, look)}{/if}
			{#if m.act === 'speed'}<span class="t">{rateFormat.format(m.rate)}×</span>
			{:else}<span class="t" class:other={m.earlier} title={m.earlier ? t('cowatch.chat.earlierFilm') : t('cowatch.chat.filmPosition')}>{filmTime(m.pos)}</span>{/if}
		{:else}
			{#if m.t !== undefined}<span class="t" class:other={m.film !== filmOn} title={m.film !== filmOn ? t('cowatch.chat.earlierFilm') : t('cowatch.chat.filmPosition')}>{filmTime(m.t)}</span>{/if}
			{#if looks.get(m.peer)}{@const look = looks.get(m.peer)!}{@render who(m.peer, look)}{/if} {m.text}
		{/if}
	{/snippet}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex: scrollable with the keyboard -->
	<div class="chatlog" class:push={!lowMotion} bind:this={log} bind:clientHeight={height} role="log" aria-label={t('cowatch.chat.messages')} tabindex="0" {onscroll}>
		{#each msgs as m (m._id)}
			<p class="msg" class:act={'act' in m} data-id={m._id} {@attach fade(m.at)}>{@render line(m)}</p>
		{/each}
		{#if lowMotion && msgs.length}
			<!-- The view's height, less what's written since the latest wrap, so the bottom is the view laid out as cycle.ts
				says; in it, the copy of what was on screen before, placed as it was. -->
			<div class="rest" bind:this={rest} style:height="{Math.max(0, height - cycle.cursor)}px" aria-hidden="true" inert>
				{#if cycle.placed.length && cycle.cursor < height}<i class="cursor" bind:this={cursorEl}></i>{/if}
				<div class="shot" style:top="{-cycle.cursor}px" style:height="{height}px">
					{#each shot as p (p.id)}
						{@const m = byId.get(p.id)?.m}
						{#if m}<p class="msg" class:act={'act' in m} data-shot={p.id} style:top="{p.y}px" style:clip-path={p.clip ? `inset(${p.clip}px 0 0 0)` : undefined} {@attach fade(m.at)}>{@render line(m)}</p>{/if}
					{/each}
				</div>
			</div>
		{/if}
		{#if !msgs.length}<p class="empty">{t('cowatch.chat.empty')}</p>{/if}
	</div>
	{#if session.notice}<p class="notice" role="status">{session.notice}</p>{/if}
	<form onsubmit={send} class:floating={float > 0} style:transform={float ? `translateY(${-float}px)` : undefined}>
		<!-- A one-line textarea, not an input: mobile browsers put their autofill bar (keys, cards) over the keyboard for
			inputs whatever autocomplete says, and leave textareas alone. Enter still sends. -->
		<textarea bind:value={text} rows="1" maxlength="500" placeholder={t('cowatch.chat.placeholder')} aria-label={t('cowatch.chat.message')}
			autocomplete="off" enterkeyhint="send" oninput={() => (text = text.replace(/\n/g, ' '))} onkeydown={(e) => {
				if (e.key === 'Escape') { e.preventDefault(); (e.currentTarget as HTMLElement).blur(); }
				else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
			}}></textarea>
	</form>
</section>
<PersonCard bind:this={card} />

<style>
	.chat { flex: 1; min-width: 0; display: flex; flex-direction: column; font: 13.5px/1.45 var(--sans); color: #eeebe9; }
	.chatlog { position: relative; flex: 1; min-height: 0; overflow-y: auto; padding: 0 12px; overscroll-behavior: contain; overflow-anchor: none; }
	.msg { margin: 0; padding: 5px 0; overflow-wrap: anywhere; }
	.chatlog.push { display: flex; flex-direction: column; }
	.chatlog.push > :first-child { margin-block-start: auto; } /* few enough to fit: at the bottom */
	.rest { position: relative; }
	.shot { position: absolute; inset-inline: 0; overflow: hidden; pointer-events: none; }
	.shot .msg { position: absolute; inset-inline: 0; }
	/* What a controller did: smaller and dimmer than what anyone said, an icon of it indented past
	   where a message has its time, so the discs of acts line up and stand apart from those of messages. */
	.msg.act { display: flex; align-items: center; gap: 0; font-size: 12px; color: #9c918c; }
	.act .name { font-weight: 600; color: #d4cdc9; }
	.act .t { margin: 0; }
	.act .icon { font: 11px var(--sans); width: 12px; height: 12px; margin-inline: calc(4ch + 24px) 10px; fill: currentColor; flex: none; } /* indented well past where a message has its time */
	.act .icon .line { fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; }
	.name { font: inherit; font-weight: 600; margin-inline-end: 6px; padding: 0; border: 0; background: none; color: inherit; cursor: pointer; }
	.name:hover { text-decoration: underline; }
	.t { font: 11px var(--sans); font-variant-numeric: tabular-nums; color: #9c918c; margin-inline-end: 6px; }
	.t.other { opacity: .5; }
	.who { display: inline-grid; place-items: center; padding: 2px; margin: -2px 4px -2px -2px; border: 0; border-radius: 50%; background: none; color: inherit; cursor: pointer; vertical-align: -0.15em; }
	.who:hover { background: #ffffff18; }
	.cursor { position: absolute; inset-inline: 0; top: 0; height: 3px; background: #ffffff1f; }
	.empty { color: #9c918c; margin: 12px 0; }
	.heads { display: flex; gap: 2px; margin: 6px 8px 0; }
	.people { align-self: flex-start; margin: 0; padding: 2px 6px; font: 11px var(--sans); color: #9c918c; background: none; border: 0; border-radius: 4px; cursor: pointer; }
	.people:hover, .people[aria-pressed=true] { color: #eeebe9; background: #ffffff10; }
	/* No scrollbar either way: one would make the list taller, or push the play buttons in from the edge. */
	.roster { list-style: none; margin: 0; padding: 2px 12px 8px; max-height: 50%; overflow: hidden auto; scrollbar-width: none; flex: 0 0 auto; font-size: 12.5px; border-bottom: 3px solid #ffffff10; }
	.roster::-webkit-scrollbar, .roster .where::-webkit-scrollbar { display: none; }
	/* A row never overflows: disc, a name cut short if long, what they're doing in all the room left (scrolled sideways
	   within it when it doesn't fit), and the play button at the end edge. */
	.roster li { display: flex; align-items: center; min-height: 24px; min-width: 0; }
	.roster li:not(.hint) > :not(.where, .all, .name) { flex: none; }
	.roster .name { flex: 0 1 auto; min-width: 0; max-width: 40%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding-block: 4px; margin-block: -4px; }
	.roster .t { white-space: nowrap; }
	.roster.compact { display: flex; flex-wrap: wrap; gap: 2px; }
	.ringed { position: relative; display: inline-grid; place-items: center; margin-inline-end: 4px; }
	.ringed .who { margin: 0; }
	.ring { position: absolute; width: 22px; height: 22px; fill: none; stroke-width: 1.5; stroke: #eeebe9; pointer-events: none; }
	.ring .track { stroke: #ffffff26; }
	.late .ring { stroke: #f0b26a; }
	.roster .all { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
	.roster .where { flex: 1 1 0; min-width: 0; overflow: auto hidden; scrollbar-width: none; text-align: end; padding-block: 4px; margin-block: -4px; color: #9c918c; white-space: nowrap; font-variant-numeric: tabular-nums; }
	.roster .behind .where { color: #f0b26a; }
	.ctl { display: grid; place-items: center; width: 28px; height: 28px; margin-inline-start: 8px; padding: 0; border: 0; border-radius: 4px; background: none; color: #eeebe9; cursor: pointer; }
	.ctl svg, .hint svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linejoin: round; }
	.ctl svg { width: 19px; height: 19px; }
	.ctl[aria-pressed=true] svg { fill: currentColor; }
	.ctl:not(:disabled):hover { background: #ffffff18; }
	.ctl:disabled { cursor: default; opacity: .7; }
	.hint { display: flex; gap: 8px; align-items: flex-start; margin: 2px 0 4px; padding: 6px 8px; border-inline-start: 3px solid #f0b26a; background: #ffffff0a; color: #eeebe9; }
	.hint svg { vertical-align: -0.15em; }
	.hint button { margin-inline-start: auto; padding: 0 4px; border: 0; background: none; color: #9c918c; font-size: 15px; line-height: 1; cursor: pointer; }
	.hint button:hover { color: #eeebe9; }
	.notice { margin: 0; padding: 6px 12px; font-size: 12.5px; color: #f0b26a; }
	form { padding: 8px 12px 10px; }
	form.floating { position: relative; z-index: 3; }
	form.floating textarea { background: #1c1917; } /* solid: whatever it floats over doesn't show through */
	textarea { display: block; width: 100%; font: inherit; color: inherit; background: #ffffff0d; border: 0; border-radius: 6px; padding: 8px 10px; resize: none; overflow: hidden; white-space: nowrap; }
	textarea:focus { outline: 2px solid #ffffff40; }
	/* Over the picture: a hard 1 px outline from eight unblurred shadows, keeping letters crisp, and a soft shadow behind
	   it that gives them weight from across a room. Every fill is light, so the outline is the only dark thing; the text
	   is a size up from the sidebar's. */
	.overlay { --rim: oklch(.13 0 0); --dim: #ded9d6; --warn: #ffcf94; font-size: 15px;
		text-shadow: 1px 0 var(--rim), -1px 0 var(--rim), 0 1px var(--rim), 0 -1px var(--rim), 1px 1px var(--rim), -1px -1px var(--rim), 1px -1px var(--rim), -1px 1px var(--rim), 0 0 4px oklch(0 0 0 / .75), 0 0 9px oklch(0 0 0 / .4); }
	.overlay .roster, .overlay .notice { font-size: 14px; }
	.overlay .t, .overlay .people, .overlay :global(.telemetry) { font-size: 12.5px; }
	.overlay :global(.telemetry b) { font-size: 13.5px; }
	.overlay .t, .overlay .people, .overlay .empty, .overlay .roster .where, .overlay .hint button, .overlay :global(.telemetry .dim) { color: var(--dim); }
	.overlay .t.other { opacity: .75; }
	.overlay .msg.act { font-size: 13.5px; color: var(--dim); }
	.overlay .act .name { color: inherit; }
	.overlay .act .icon { font-size: 12.5px; }
	.overlay .act .icon { filter: drop-shadow(1px 0 var(--rim)) drop-shadow(-1px 0 var(--rim)) drop-shadow(0 1px var(--rim)) drop-shadow(0 -1px var(--rim)); }
	.overlay .notice, .overlay .roster .behind .where, .overlay :global(.telemetry .turn) { color: var(--warn); }
	.overlay .late .ring { stroke: var(--warn); }
	.overlay button { text-shadow: inherit; } /* the browser gives buttons none */
	.overlay .ctl svg { filter: drop-shadow(1px 0 var(--rim)) drop-shadow(-1px 0 var(--rim)) drop-shadow(0 1px var(--rim)) drop-shadow(0 -1px var(--rim)) drop-shadow(0 0 4px oklch(0 0 0 / .75)); }
	.overlay .people:hover { color: #fff; }
	.overlay textarea::placeholder { color: var(--dim); }
	.overlay .roster { border-bottom: 0; }
	.overlay .hint { background: #00000080; }
	.overlay textarea { background: #00000059; }
	.chatlog:focus-visible { outline: 2px solid #ffffff40; outline-offset: -2px; }
	/* On a phone the text is a size down, over the picture too. */
	@media (max-width: 700px), (pointer: coarse) and (max-height: 500px) {
		.chat { font-size: 12.5px; }
		.roster, .notice { font-size: 11.5px; }
		.overlay { font-size: 13px; }
		.overlay .roster, .overlay .notice, .overlay .msg.act { font-size: 12px; }
		.overlay .t, .overlay .people, .overlay :global(.telemetry) { font-size: 11px; }
		.overlay :global(.telemetry b) { font-size: 12px; }
	}
</style>
