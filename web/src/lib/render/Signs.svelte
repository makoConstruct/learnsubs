<script lang="ts">
	// A language's signs (text in the picture) at `time`: in the bar above the film when there is one and the group up
	// fits it, else in a card at the picture's top left, starting `top` px below the picture's top (under the top
	// translation's lines when both are shown) and ending above the dialogue, which reaches `bottom` px up from the
	// picture's bottom. Drawn in Player.svelte's .viewport, a size container, around the picture,
	// whose box is worked out from the film's aspect ratio (--ar) as .picture's is. `lang` and `script` are the signs'
	// (the translation's), drawn in `font`'s variant for them as the dialogue is (Subtitles.svelte).
	import { flushSync, untrack } from 'svelte';
	import type { Cue } from '../learnsub/v3';
	import { DEFAULT_THEME } from './learnsub';
	import { langTag, scriptFont } from '../languages';
	import { columnsOf, groupAt, signGroups } from './signs';

	let { signs, time, top = 0, bottom = 0, lang = '', script = null, font = DEFAULT_THEME.font }: {
		signs: Cue[]; time: number /* s, as Player's */; top?: number; bottom?: number; lang?: string; script?: string | null;
		font?: string;
	} = $props();

	const groups = $derived(signGroups(signs));
	// A lookup by time alone, so a seek either way shows the group up there.
	const group = $derived(groupAt(groups, time * 1000));
	// The dialogue's reach the card keeps above: the most it has reached while this group is up, so the card only ever
	// gives way to the dialogue, and doesn't grow back as lines come and go under it.
	let below = $state(0), belowFor: typeof group = null;
	$effect(() => {
		const g = group, b = bottom;
		untrack(() => {
			if (g !== belowFor) [belowFor, below] = [g, b];
			else if (b > below) below = b;
		});
	});

	/** The card's columns and its text's scale, tried in this order until the group fits the picture: more columns
	 * first (the card widening up to the picture's width), then smaller text, down to SCALES' last, past which it's cut. */
	const MAX_COLUMNS = 4, SCALES = [1, 0.9, 0.8, 0.7, 0.6];
	let card = $state({ columns: 1, scale: 1 });
	const columns = $derived(group ? columnsOf(group.texts, card.columns) : []);

	let box: HTMLElement, bar: HTMLElement, cols: HTMLElement, cardBox = $state<HTMLElement>();
	let inBar = $state(true);
	const fits = (el: HTMLElement) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth;
	/** Shows the group in the bar if it fits: the bar has room for a line, and for the columns' height and width (the bar
	 * is always laid out, hidden while the card shows, so it can be measured). Else in the card, laid out and measured
	 * in each of its ways until one fits. Run outside effects (flushSync). */
	function fit() {
		if (!group || !bar) return; // none up, or gone before this ran
		const s = getComputedStyle(bar);
		const room = bar.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom);
		inBar = room >= parseFloat(getComputedStyle(cols).lineHeight) && cols.offsetHeight <= room && cols.scrollWidth <= cols.clientWidth;
		if (inBar) return;
		const most = Math.min(MAX_COLUMNS, group.texts.length);
		for (const scale of SCALES) for (let n = 1; n <= most; n++) {
			card = { columns: n, scale };
			flushSync();
			if (!cardBox || fits(cardBox)) return;
		}
	}
	// A new group, or the dialogue's lines (the top translation's, or those the card stays above) growing or going, after
	// the DOM has it.
	$effect(() => {
		void group; void top; void below;
		queueMicrotask(fit);
	});
	// Leaving fullscreen or turning Tight display on takes the bar away from a group already up. The box observed is the
	// viewport's, whatever the card's size.
	$effect(() => {
		const sized = new ResizeObserver(fit);
		sized.observe(box);
		return () => sized.disconnect();
	});
	/** A column's least width: its text unbroken up to 12em, so short signs aren't broken mid-phrase. Wide (CJK)
	 * characters count as two. */
	const least = (text: string) => {
		const longest = Math.max(...text.split('\n').map((row) => [...row].reduce((n, c) => n + (c.codePointAt(0)! >= 0x2e80 ? 2 : 1), 0)));
		return `min(${longest}ch, 12em)`;
	};
</script>

<div class="signs" bind:this={box} lang={langTag(lang, script) || undefined}
	style="font-family:'{scriptFont(font, lang, script)}','Noto Sans','Noto Sans CJK JP',var(--sans)">
	<div class="bar" bind:this={bar} style:visibility={inBar ? null : 'hidden'}>
		<div class="cols" dir="auto" bind:this={cols}>
			{#each group?.texts ?? [] as text, k (k)}<div class="col" dir="auto" style:min-width={least(text)}>{text}</div>{/each}
		</div>
	</div>
	{#if group && !inBar}
		<div class="card" class:wide={card.columns > 1} dir="auto" bind:this={cardBox} style:--top="{top}px" style:--below={below ? `calc(${below}px + 18 * var(--su))` : '0px'} style:--columns={card.columns} style:--fit={card.scale}>
			{#each columns as rows, c (c)}
				<div class="column">{#each rows as text, k (k)}<div class="sign" dir="auto">{text}</div>{/each}</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	.signs {
		/* the picture's box in the viewport, as Player.svelte's .picture; the sign unit is 1/720 of the picture's height */
		--pw: min(100cqw, calc(100cqh * var(--ar)));
		--ph: min(100cqh, calc(100cqw / var(--ar)));
		--bar: calc((100cqh - var(--ph)) / 2);
		--su: calc(var(--ph) / 720);
		--warm: #f1e3b0;
		position: absolute;
		inset: 0;
		pointer-events: none;
		overflow: hidden;
		font-size: calc(20.7 * var(--su)); /* 30 in the subtitles' script size (ASS_EM 0.69); the dialogue's is 40 */
		line-height: 1.25;
		color: var(--warm);
		white-space: pre-line;
		text-align: start;
	}
	/* the signs' font, not the site's :lang() fonts (app.css) */
	.signs :global(*) {
		font-family: inherit;
	}
	.bar {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		height: var(--bar);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0.3em 6%;
	}
	.cols {
		display: flex;
		align-items: center;
		max-width: 100%;
	}
	.col {
		flex: 0 1 auto;
		padding: 0 0.9em;
	}
	.col + .col {
		border-inline-start: 1px solid rgb(255 255 255 / 0.16);
	}
	.card {
		position: absolute;
		left: calc((100cqw - var(--pw)) / 2 + 18 * var(--su));
		top: calc(var(--bar) + var(--top) + 18 * var(--su));
		max-width: calc(var(--pw) / 3);
		max-height: calc(var(--ph) - var(--top) - 18 * var(--su) - var(--below));
		overflow: hidden;
		display: flex;
		align-items: flex-start;
		font-size: calc(var(--fit) * 1em);
		background: rgb(12 14 18 / 0.62);
		border-left: 3px solid var(--warm);
		border-radius: 4px;
		padding: 0.5em 0.8em;
		backdrop-filter: blur(2px);
	}
	/* in columns, as wide as they need up to the picture's width less the card's margins */
	.card.wide {
		width: min(var(--columns) * var(--pw) / 3, var(--pw) - 36 * var(--su));
		max-width: none;
	}
	.column {
		flex: 1 1 auto;
		min-width: 0;
	}
	.wide .column {
		flex-basis: 0;
	}
	.column + .column {
		border-inline-start: 1px solid rgb(255 255 255 / 0.12);
		margin-inline-start: 0.8em;
		padding-inline-start: 0.8em;
	}
	.sign {
		margin: 0.15em 0;
	}
	.sign + .sign {
		border-top: 1px solid rgb(255 255 255 / 0.12);
		padding-top: 0.3em;
	}
</style>
