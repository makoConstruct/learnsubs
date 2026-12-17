<script lang="ts">
	// Dev server only (mounted by +layout.svelte when `dev`): a knob for every CSS variable set on :root, opened with
	// ctrl+alt+t. Changes go on <html>'s inline style, so they beat app.css; they're kept in this browser across reloads,
	// and each one rewrites web/tweaks.json (vite.config.ts) with what changed, from and to, for copying back into app.css.
	// A variable the dark theme sets is tweaked per theme (only the showing theme's changes are applied); any other is
	// shared by both. A change that app.css has caught up with is dropped. A variable first seen within the past hour (by
	// this browser: on the panel's first run every variable counts as old) is highlighted and listed first, newest on top.
	import { devFlags } from './dev-flags.svelte';
	type Knob =
		| { kind: 'color' }
		| { kind: 'number'; unit: string; full: number; min: number; step: number }
		| { kind: 'text' };

	const STORE = 'learnsubs.tweaks';
	const root = document.documentElement;
	const load = <T,>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? '') as T; } catch { return fallback; } };
	const save = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window */ } };

	let open = $state(load(`${STORE}.open`, false));
	let side = $state<'left' | 'right'>(load(`${STORE}.side`, 'right'));
	$effect(() => save(`${STORE}.side`, side));
	let filter = $state('');
	let search = $state<HTMLInputElement>();
	type Change = { from: string; to: string };
	type Bucket = 'light' | 'dark' | 'shared';
	// stored before per-theme changes as a flat { name: value }, all made in the light theme
	function stored(): Record<Bucket, Record<string, Change>> {
		const s = load<Record<string, unknown>>(STORE, {});
		if (Object.values(s).every((v) => typeof v !== 'string')) return Object.assign({ light: {}, dark: {}, shared: {} }, s as Partial<Record<Bucket, Record<string, Change>>>);
		const light: Record<string, Change> = {};
		for (const [n, to] of Object.entries(s)) if (typeof to === 'string') light[n] = { from: '', to };
		return { light, dark: {}, shared: {} };
	}
	let changes = $state(stored());
	let saved = $state<'saved' | 'failed' | ''>('');

	// Every custom property declared in a rule on :root, in source order (media rules included), and those a dark rule sets.
	let themed = $state.raw(new Set<string>());
	function variables() {
		const names = new Set<string>();
		themed = new Set();
		const walk = (rules: CSSRuleList) => {
			for (const rule of rules) {
				if (rule instanceof CSSStyleRule && rule.selectorText.includes(':root'))
					for (const name of rule.style) if (name.startsWith('--')) {
						names.add(name);
						if (/data-theme=["']dark|:not\(\[data-theme=["']light/.test(rule.selectorText)) themed.add(name);
					}
				if ('cssRules' in rule && !(rule instanceof CSSStyleRule)) walk((rule as CSSGroupingRule).cssRules);
			}
		};
		for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch { /* another origin's sheet */ } }
		return [...names];
	}
	// rescanned when the panel opens and when the theme changes, so variables added since the page loaded show up
	let names = $state(variables());

	// The value app.css gives now, in the theme showing, without this panel's override.
	function base(name: string) {
		const mine = root.style.getPropertyValue(name);
		if (mine) root.style.removeProperty(name);
		const value = getComputedStyle(root).getPropertyValue(name).trim();
		if (mine) root.style.setProperty(name, mine);
		return value;
	}
	const theme = (): 'light' | 'dark' => (root.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) as 'light' | 'dark';
	let scheme = $state(theme());
	const bucket = (name: string): Bucket => (themed.has(name) ? scheme : 'shared');
	let bases: Record<string, string> = $state({});
	// when each variable was first seen
	const HOUR = 3_600_000;
	let seen = load<Record<string, number> | null>(`${STORE}.seen`, null);
	let recent: Record<string, number> = $state.raw({});
	function notice(list: string[]) {
		const now = Date.now(), first = !seen;
		seen ??= {};
		let added = false;
		for (const n of list) if (!(n in seen)) { seen[n] = first ? 0 : now; added = true; }
		if (added) save(`${STORE}.seen`, seen);
		recent = Object.fromEntries(list.filter((n) => now - seen![n] < HOUR).map((n) => [n, seen![n]]));
	}
	function rebase() {
		names = variables();
		notice(names);
		scheme = theme();
		bases = Object.fromEntries(names.map((n) => [n, base(n)]));
		// a change kept under a theme for a variable both themes share (as the flat store kept every change) moves to shared
		for (const t of ['light', 'dark'] as const)
			for (const [n, c] of Object.entries(changes[t])) if (names.includes(n) && !themed.has(n)) { changes.shared[n] ??= c; delete changes[t][n]; }
		// and a shared change to a variable a theme now sets goes to the light theme's (where the shared ones were made)
		for (const [n, c] of Object.entries(changes.shared)) if (themed.has(n)) { changes.light[n] ??= c; delete changes.shared[n]; }
		for (const b of ['shared', scheme] as const)
			for (const [n, c] of Object.entries(changes[b])) if (c.to === bases[n]) delete changes[b][n];
	}
	// Forcing a theme sets data-theme on <html>, which app.css honours over the system's; auto takes it off again. Applied
	// before the first rebase, so the theme the panel reads is the one showing.
	const FORCES = ['auto', 'light', 'dark'] as const;
	let force = $state<(typeof FORCES)[number]>(load(`${STORE}.theme`, 'auto'));
	const applyForce = () => { if (force === 'auto') delete root.dataset.theme; else root.dataset.theme = force; };
	applyForce();
	rebase();
	// the changes showing: the shared ones and the showing theme's
	const overrides = $derived(Object.fromEntries([...Object.entries(changes.shared).filter(([n]) => !themed.has(n)), ...Object.entries(changes[scheme]).filter(([n]) => themed.has(n))].map(([n, c]) => [n, c.to])));

	// Colours are edited as HSL: a hex or hsl() value is read, and an edit is written as hsl().
	type Hsl = { h: number; s: number; l: number };
	function hsl(v: string): Hsl | undefined {
		const m = /^hsla?\(\s*(-?[\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%\s*\)$/i.exec(v);
		if (m) return { h: +m[1], s: +m[2], l: +m[3] };
		const x = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v)?.[1];
		if (!x) return undefined;
		const six = x.length === 3 ? [...x].map((c) => c + c).join('') : x;
		const [r, g, b] = [0, 2, 4].map((i) => parseInt(six.slice(i, i + 2), 16) / 255);
		const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
		const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
		const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
		return { h: h * 60, s: s * 100, l: l * 100 };
	}
	const r1 = (n: number) => Math.round(n * 10) / 10;
	const hslText = ({ h, s, l }: Hsl) => `hsl(${r1(((h % 360) + 360) % 360)} ${r1(s)}% ${r1(l)}%)`;
	const COMPONENTS = [
		{ key: 'h', full: 360, min: -Infinity, max: Infinity, step: 0.5, title: 'hue' },
		{ key: 's', full: 100, min: 0, max: 100, step: 0.1, title: 'saturation' },
		{ key: 'l', full: 100, min: 0, max: 100, step: 0.1, title: 'lightness' },
	] as const;
	let picking = $state<string | null>(null);
	const setHsl = (name: string, c: Hsl) => set(name, hslText(c));

	// The square: saturation across, lightness up; the strip: hue across.
	function drag(e: PointerEvent, at: (x: number, y: number) => void) {
		if (e.button !== 0) return;
		const el = e.currentTarget as HTMLElement;
		el.setPointerCapture(e.pointerId);
		const go = (m: PointerEvent) => {
			const b = el.getBoundingClientRect();
			at(Math.min(1, Math.max(0, (m.clientX - b.left) / b.width)), Math.min(1, Math.max(0, (m.clientY - b.top) / b.height)));
		};
		go(e);
		const up = () => { el.removeEventListener('pointermove', go); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
		el.addEventListener('pointermove', go);
		el.addEventListener('pointerup', up);
		el.addEventListener('pointercancel', up);
	}

	function knob(name: string, value: string): Knob {
		if (hsl(value)) return { kind: 'color' };
		const m = /^(-?\d*\.?\d+)([a-z%]*)$/i.exec(value);
		if (!m) return { kind: 'text' };
		// `full` is one turn of the disc: twice the value app.css gives, so that value sits at half a turn.
		const v = Math.abs(parseFloat(m[1])), unit = m[2], em = unit === 'em' || unit === 'rem';
		if (!unit && name.includes('weight')) return { kind: 'number', unit, full: 1000, min: 1, step: 10 };
		const full = unit === 'px' ? Math.max(v * 2, 20) : em ? Math.max(v * 2, 0.1) : Math.max(v * 2, 1);
		const step = unit === 'px' ? (full > 20 ? 1 : 0.5) : em ? 0.001 : 0.01;
		// a distance that moves something (a gap, a lift, a margin) may go the other way; the rest stop at 0
		return { kind: 'number', unit, full, min: parseFloat(m[1]) < 0 || /gap|lift|offset|shift|margin/.test(name) ? -Infinity : 0, step };
	}
	const num = (v: string) => parseFloat(v) || 0;

	// A knob: press, and the pointer is held (locked where the browser allows, else captured); dragging up turns it up,
	// a turn per 500 px, shift for a twentieth of that. Double-click puts it back.
	const TURN_PX = 500;
	type Dial = { full: number; min: number; max?: number; step: number };
	let held: { raw: number } | undefined;
	function grab(e: PointerEvent, start: number, k: Dial, apply: (v: number) => void) {
		if (e.button !== 0) return;
		const el = e.currentTarget as HTMLElement;
		el.setPointerCapture(e.pointerId);
		try { void (el.requestPointerLock() as unknown as Promise<void> | undefined)?.catch?.(() => {}); } catch { /* captured is enough */ }
		held = { raw: start };
		const move = (m: PointerEvent) => {
			// a jump of more than 100 px in one event is the browser re-centring the locked pointer, not a drag
			if (!held || Math.abs(m.movementY) > 100) return;
			held.raw = Math.min(k.max ?? Infinity, Math.max(k.min, held.raw - (m.movementY * k.full) / TURN_PX * (m.shiftKey ? 0.05 : 1)));
			apply(+(Math.round(held.raw / k.step) * k.step).toFixed(4));
		};
		const up = () => {
			held = undefined;
			if (document.pointerLockElement === el) document.exitPointerLock();
			el.removeEventListener('pointermove', move);
			el.removeEventListener('pointerup', up);
			el.removeEventListener('pointercancel', up);
		};
		el.addEventListener('pointermove', move);
		el.addEventListener('pointerup', up);
		el.addEventListener('pointercancel', up);
	}
	// The disc, no outline: the first turn in dim over a dark track; past a whole turn the disc is full and the next
	// turn is drawn over it in ink, the one after in dim again; below zero, dim, turning the other way.
	const INK = '#e8e8e6', DIM = '#7c7977', TRACK = '#322e2c';
	function pie(value: number, full: number) {
		const f = value / full, neg = f < 0, turns = Math.abs(f);
		// exactly a whole turn (100% lightness) is a full disc, not the start of the next
		const laps = turns > 0 && Number.isInteger(turns) ? turns - 1 : Math.floor(turns), rest = turns - laps;
		const under = neg || !laps ? TRACK : laps % 2 ? DIM : INK;
		const over = neg ? DIM : laps % 2 ? INK : DIM;
		const a = rest * 2 * Math.PI * (neg ? -1 : 1), r = 12;
		const x = 14 + r * Math.sin(a), y = 14 - r * Math.cos(a);
		const wedge = rest >= 0.9995 ? 'M14 2A12 12 0 1 1 13.99 2Z' : rest > 0.0005 ? `M14 14 L14 2 A${r} ${r} 0 ${rest > 0.5 ? 1 : 0} ${neg ? 0 : 1} ${x.toFixed(2)} ${y.toFixed(2)}Z` : '';
		return { under, over, wedge, laps };
	}

	const shown = $derived(names.filter((n) => n.includes(filter.trim())).sort((a, b) => (recent[b] ?? -1) - (recent[a] ?? -1)));
	const changed = $derived(Object.keys(overrides).filter((n) => names.includes(n)));

	const set = (name: string, value: string) => { const b = changes[bucket(name)]; b[name] = { from: b[name]?.from || bases[name], to: value }; };
	const reset = (name: string) => { delete changes[bucket(name)][name]; };
	const resetAll = () => { for (const n of Object.keys(overrides)) reset(n); };

	// Apply, keep, and write tweaks.json (a moment after the last change, so a drag writes once).
	let timer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		const now = overrides, all = $state.snapshot(changes);
		for (const n of names) { if (n in now) root.style.setProperty(n, now[n]); else root.style.removeProperty(n); }
		save(STORE, all);
		clearTimeout(timer);
		timer = setTimeout(async () => {
			// shared: for :root; light and dark: for each theme's rule
			const out = Object.fromEntries((['shared', 'light', 'dark'] as const).map((b) => [b, Object.fromEntries(Object.entries(all[b]).filter(([n]) => names.includes(n)))]));
			try { saved = (await fetch('/__tweaks', { method: 'POST', body: JSON.stringify(out) })).ok ? 'saved' : 'failed'; } catch { saved = 'failed'; }
		}, 300);
	});
	$effect(() => save(`${STORE}.open`, open));
	// opening the panel puts the cursor in the filter
	$effect(() => { if (open) search?.focus(); });
	$effect(() => {
		applyForce();
		save(`${STORE}.theme`, force);
	});
	$effect(() => {
		const key = (e: KeyboardEvent) => { if (e.ctrlKey && e.altKey && e.code === 'KeyT') { e.preventDefault(); open = !open; if (open) rebase(); } };
		const dark = matchMedia('(prefers-color-scheme: dark)');
		const watch = new MutationObserver(rebase);
		const tick = setInterval(() => { if (open) rebase(); }, 60_000); // picks up variables added since, and lets the hour run out
		watch.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
		addEventListener('keydown', key);
		dark.addEventListener('change', rebase);
		return () => { removeEventListener('keydown', key); dark.removeEventListener('change', rebase); watch.disconnect(); clearInterval(tick); };
	});

	const css = () => changed.map((n) => `${n}:${overrides[n]};`).join(' ');
</script>

<!-- A knob: `shown` draws the disc (a hue wraps, so it's drawn within one turn). -->
{#snippet dial(value: number, shown: number, full: number, label: string, down: (e: PointerEvent) => void, id?: string, dbl?: () => void, size = 28)}
	{@const p = pie(shown, full)}
	<button {id} type="button" class="knob" aria-label={label} title="{label}: {r1(value)} · drag up or down · shift: fine{dbl ? ' · double-click: reset' : ''}"
		onpointerdown={down} ondblclick={dbl}>
		<svg viewBox="0 0 28 28" width={size} height={size} aria-hidden="true">
			<circle cx="14" cy="14" r="12" fill={p.under} />
			{#if p.wedge}<path d={p.wedge} fill={p.over} />{/if}
		</svg>
		{#if p.laps}<span class="laps">×{p.laps + 1}</span>{/if}
	</button>
{/snippet}

{#if open}
	<aside class="tweaks" class:left={side === 'left'} aria-label="Tweaks">
		<header>
			<strong>Tweaks</strong>
			<button type="button" onclick={() => (force = FORCES[(FORCES.indexOf(force) + 1) % FORCES.length])}
				title="theme: {force} · click for {FORCES[(FORCES.indexOf(force) + 1) % FORCES.length]}">{force === 'auto' ? `auto (${scheme})` : force}</button>
			<button type="button" onclick={() => (side = side === 'right' ? 'left' : 'right')} title="move the panel to the {side === 'right' ? 'left' : 'right'}" aria-label="move the panel to the {side === 'right' ? 'left' : 'right'}">{side === 'right' ? '←' : '→'}</button>
			<span class="dim">{changed.length} changed{saved === 'failed' ? ' · not saved' : saved === 'saved' && changed.length ? ' · tweaks.json' : ''}</span>
			<button type="button" onclick={() => (open = false)} title="ctrl+alt+t">×</button>
		</header>
		<div class="tools">
			<input type="search" placeholder="filter" bind:value={filter} bind:this={search} />
			<button type="button" disabled={!changed.length} onclick={() => navigator.clipboard.writeText(css())}>copy css</button>
			<button type="button" disabled={!changed.length} onclick={resetAll}>reset all</button>
			<label title="the home page's English clip, whoever is looking (not kept)"><input type="checkbox" bind:checked={devFlags.englishDemo} /> english demo</label>
		</div>
		<ul>
			{#each shown as name (name)}
				{@const from = bases[name]}
				{@const value = overrides[name] ?? from}
				{@const k = knob(name, from)}
				<li class:changed={name in overrides} class:recent={name in recent}>
					<label for="tw{name}" title={[name in recent && `new: first seen ${Math.max(0, Math.round((Date.now() - recent[name]) / 60_000))} min ago`, name in overrides && `was ${from}`].filter(Boolean).join(' · ') || undefined}>{name.slice(2)}</label>
					<div class="ctl">
						{#if k.kind === 'color'}
							{@const c = hsl(value) ?? { h: 0, s: 0, l: 0 }}
							<button id="tw{name}" type="button" class="swatch" style:background={value} aria-label="{name}: pick" aria-expanded={picking === name}
								onclick={() => (picking = picking === name ? null : name)}></button>
							{#each COMPONENTS as k (k.key)}
								{@render dial(c[k.key], k.key === 'h' ? ((c.h % 360) + 360) % 360 : c[k.key], k.full, `${name} ${k.title}`, (e) => grab(e, c[k.key], k, (v) => setHsl(name, { ...c, [k.key]: v })))}
							{/each}
							<input class="val" type="text" {value} onchange={(e) => set(name, e.currentTarget.value)} />
						{:else if k.kind === 'number'}
							{@render dial(num(value), num(value), k.full, name, (e) => grab(e, num(value), k, (v) => set(name, `${v}${k.unit}`)), `tw${name}`, () => reset(name))}
							<input class="val" type="text" {value} onchange={(e) => set(name, e.currentTarget.value)} />
							<span class="spacer"></span>
						{:else}
							<input id="tw{name}" class="wide" type="text" {value} onchange={(e) => set(name, e.currentTarget.value)} />
						{/if}
						<button type="button" class="undo" disabled={!(name in overrides)} onclick={() => reset(name)} title="back to {from}">↺</button>
					</div>
					{#if k.kind === 'color' && picking === name}
						{@const c = hsl(value) ?? { h: 0, s: 0, l: 0 }}
						<div class="picker">
							<div class="square" style:--hue={((c.h % 360) + 360) % 360} role="presentation"
								onpointerdown={(e) => drag(e, (x, y) => setHsl(name, { ...c, s: x * 100, l: (1 - y) * 100 }))}>
								<span class="mark" style:left="{c.s}%" style:top="{100 - c.l}%"></span>
							</div>
							<div class="hue" role="presentation" onpointerdown={(e) => drag(e, (x) => setHsl(name, { ...c, h: x * 360 }))}>
								<span class="mark" style:left="{((((c.h % 360) + 360) % 360) / 360) * 100}%"></span>
							</div>
							<div class="comps">
								{#each COMPONENTS as k (k.key)}
									{@const shown = k.key === 'h' ? ((c.h % 360) + 360) % 360 : c[k.key]}
									<div class="comp">
										{@render dial(c[k.key], shown, k.full, `${name} ${k.title}`, (e) => grab(e, c[k.key], k, (v) => setHsl(name, { ...c, [k.key]: v })), undefined, undefined, 44)}
										<span>{k.key} {r1(shown)}{k.key === 'h' ? '°' : '%'}</span>
									</div>
								{/each}
							</div>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	</aside>
{/if}

<style>
	/* fixed colours and sizes, not the site's variables, so tweaking can't break the panel */
	.tweaks {
		position: fixed; top: 12px; right: 12px; z-index: 10000; width: min(420px, calc(100vw - 24px));
		max-height: calc(100dvh - 24px); display: flex; flex-direction: column; background: #1f1c1b; color: #e8e8e6;
		font: 12px/1.4 var(--sans); border-radius: 8px; box-shadow: 0 6px 30px #0006; letter-spacing: 0;
	}
	header, .tools { display: flex; align-items: center; gap: 8px; padding: 8px 10px; }
	header { padding-bottom: 4px; }
	header .dim { flex: 1; color: #999; }
	.tools input { flex: 1; min-width: 0; }
	ul { list-style: none; margin: 0; padding: 0 10px 10px; overflow: auto; }
	li { display: grid; gap: 4px; padding: 7px 0; }
	li.changed label { color: #e8e8e6; font-weight: 600; }
	/* new: set off by a fill, not a line */
	li.recent { margin: 0 -10px; padding: 7px 10px; background: #2e2722; }
	li.recent label { color: #e3b98a; }
	label { color: #999; }
	.ctl { display: flex; align-items: center; gap: 6px; }
	.tweaks.left { right: auto; left: 12px; }
	.knob { position: relative; margin-right: 10px; padding: 0; background: none; border-radius: 50%; cursor: ns-resize; touch-action: none; line-height: 0; }
	.knob svg { display: block; }
	.knob .laps { position: absolute; right: -12px; bottom: -2px; font-size: 9px; line-height: 1; color: #999; }
	.spacer { flex: 1; }
	.comps { display: flex; justify-content: space-around; padding-top: 2px; }
	.comp { display: grid; justify-items: center; gap: 4px; color: #999; }
	.comp .knob { margin: 0; }
	.swatch { width: 36px; height: 28px; padding: 0; border: 0; border-radius: 4px; flex: none; }
	.val { width: 92px; }
	.ctl .swatch ~ .val { flex: 1; min-width: 0; }
	.picker { display: grid; gap: 10px; padding: 8px 0 4px; }
	/* HSL at one hue: saturation from grey (left) to full (right), mixed towards white above the middle and black below */
	.square {
		position: relative; height: 220px; border-radius: 4px; cursor: crosshair; touch-action: none;
		background: linear-gradient(to bottom, #fff, #fff0 50%, #0000 50%, #000), linear-gradient(to right, hsl(var(--hue) 0% 50%), hsl(var(--hue) 100% 50%));
	}
	.hue {
		position: relative; height: 28px; border-radius: 4px; cursor: ew-resize; touch-action: none;
		background: linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00);
	}
	/* a solid white mark, set off from any colour under it by a soft shadow rather than a ring */
	.mark { position: absolute; width: 12px; height: 12px; margin: -6px 0 0 -6px; background: #fff; border-radius: 50%; box-shadow: 0 0 4px 1px #000a; pointer-events: none; }
	.hue .mark { top: 50%; height: 32px; width: 6px; margin: -16px 0 0 -3px; border-radius: 3px; }
	.wide { flex: 1; min-width: 0; }
	input[type=text], input[type=search] { background: #110f0e; color: inherit; border: 0; border-radius: 4px; padding: 3px 6px; font: inherit; }
		button { background: #322e2c; color: inherit; border: 0; border-radius: 4px; padding: 3px 8px; font: inherit; cursor: pointer; }
	button:disabled { opacity: .35; cursor: default; }
	.undo { padding: 3px 6px; }
</style>
