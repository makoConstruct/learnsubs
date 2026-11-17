<script lang="ts">
	// Draws the blocks on screen at `time`, in render.py's 1280x720 script units. `unit` is the CSS length of one
	// script pixel: by default 1/720 of the container's height, so the layer must be a size container.
	import { inlineText, belowText, visible, type Block } from './plan';
	import { RUBY_PAD_EM, rubySegments } from './furigana';
	import { langWordGap, trText } from './ass';
	import { langTag, scriptFont, textDir } from '../languages';
	import type { Theme, Word } from './learnsub';

	let {
		blocks,
		time,
		theme,
		unit = 'calc(100cqh / 720)',
		lang = '',
		trLang = '',
		srcScript = null,
		trScript = null,
		position = 'bottom',
		reach = $bindable(0)
	}: {
		blocks: Block[]; time: number; theme: Theme; unit?: string; lang?: string; trLang?: string;
		/** Each side's script where it isn't its language's own (han-script.ts): traditional Chinese. */
		srcScript?: string | null; trScript?: string | null; position?: 'top' | 'bottom';
		/** How far into the layer from its edge (its top, or its bottom) its shown lines reach, in px (0 with none), for what
		 * is drawn beside them (Signs.svelte's card). */
		reach?: number;
	} = $props();

	// ASS font sizes cover ascender + descender; CSS sizes cover the em box. 1/1.448 for Noto Sans CJK.
	const ASS_EM = 0.69;

	const rgb = (hex: string) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
	let idle = $derived(rgb(theme.idle_color)), active = $derived(rgb(theme.active_color)), oc = $derived(rgb(theme.outline_color));
	let shown = $derived(visible(blocks, time));

	let layerBox: HTMLElement;
	function measure() {
		const edge = layerBox.getBoundingClientRect(), lines = [...layerBox.children].map((b) => b.getBoundingClientRect());
		reach = Math.max(0, ...lines.map((b) => (position === 'top' ? b.bottom - edge.top : edge.bottom - b.top)));
	}
	// Measured when a block comes or goes (`shown` is new each frame; which blocks it holds isn't), when the blocks are
	// re-planned (the sizes or the theme changed), and when the layer is resized.
	const shownIds = $derived(shown.map((b) => b.unit.id).join(' '));
	$effect(() => {
		void blocks;
		void shownIds;
		measure();
	});
	$effect(() => {
		const sized = new ResizeObserver(measure);
		sized.observe(layerBox);
		return () => sized.disconnect();
	});
	let wordGap = $derived(
		theme.src_word_gap ?? (lang ? langWordGap(lang) : blocks.some((b) => /[぀-ヿ一-鿿]/.test(b.unit.src_words[0]?.surface ?? '')) ? ' ' : ' ')
	);
	/** Each side's lines in its own language, script and direction, in the CJK font family's variant for it. */
	type Side = { lang?: string; dir?: 'ltr' | 'rtl'; font: string };
	const side = (code: string, script: string | null): Side =>
		({ lang: langTag(code, script) || undefined, dir: code ? textDir(code) : undefined, font: scriptFont(theme.font, code, script) });
	let srcSide = $derived(side(lang, srcScript)), trSide = $derived(side(trLang, trScript));

	/** Styles for the outline layer and the fill layer of one word at activation a (render.py's Look). */
	function look(a: number, plain: boolean) {
		const th = theme, top = plain ? th.tr_only_opacity : th.active_opacity;
		const rs = th.above_size / th.src_size; // readings are outlined in proportion
		const op = th.idle_opacity + (top - th.idle_opacity) * a;
		const col = `rgb(${idle.map((c, k) => c + (active[k] - c) * a).join(' ')} / ${op})`;
		const px = (x: number) => `calc(${x.toFixed(3)} * var(--u))`;
		return {
			outline: `-webkit-text-stroke:${px(2 * (th.outline + th.thicken * a))} rgb(${oc.join(' ')} / ${op});` +
				`text-shadow:${px(th.shadow)} ${px(th.shadow)} 0 rgb(0 0 0 / ${0.5 * op})`,
			fill: `color:${col};-webkit-text-stroke:${px(2 * th.thicken * a)} ${col}`,
			rubyOutline: `-webkit-text-stroke-width:${px(2 * rs * (th.outline + th.thicken * a))}`,
			rubyFill: `-webkit-text-stroke-width:${px(2 * rs * th.thicken * a)}`
		};
	}
</script>

{#snippet line(words: Word[], idx: number[], act: (k: number) => number, plain: boolean, size: number, sep: string, at: Side, text = (w: Word) => w.surface.trim(), ruby = false)}
	{@const looks = idx.map((k) => look(act(k), plain))}
	{@const lh = (size + (ruby ? theme.above_size : 0)) * theme.line_height}
	<div class="ln" lang={at.lang} dir={at.dir} style="{at.font === theme.font ? '' : `font-family:'${at.font}',sans-serif;`}font-size:calc({size * ASS_EM} * var(--u));line-height:calc({lh} * var(--u));--rt:calc({theme.above_size * ASS_EM} * var(--u))">
		{#each ['outline', 'fill'] as const as layer (layer)}
			{@const rl = layer === 'outline' ? 'rubyOutline' : 'rubyFill'}
			<span class="layer {layer}">
				{#each idx as k, n (k)}{n ? sep : ''}<span style={looks[n][layer]}
						>{#if ruby}{#each rubySegments(words[k]) as s, m (m)}{#if s.ruby}<ruby>{s.text}<rt style={looks[n][rl]}>{s.ruby}</rt></ruby>{:else}{s.text}{/if}{/each}{:else}{text(words[k])}{/if}</span
					>{/each}
			</span>
		{/each}
	</div>
{/snippet}

<div class="subs-layer" bind:this={layerBox} data-position={position} style="--u:{unit};--rp:{RUBY_PAD_EM}em;font-family:'{theme.font}','Noto Sans JP','Noto Sans CJK JP',sans-serif">
	{#each shown as b (b.unit.id)}
		<div class="blk" style="{position}:calc({b.margin} * var(--u))">
			{#each b.srcLines as idx, n (n)}
				{@render line(b.unit.src_words, idx, (k) => b.srcAct[k](time), false, theme.src_size, wordGap, srcSide, b.inline ? inlineText : undefined, b.ruby)}
			{/each}
			{#each b.belowLines as idx, n (n)}
				{@render line(b.unit.src_words, idx, (k) => b.srcAct[k](time), false, theme.src_size, ' ', { dir: 'ltr', font: theme.font }, belowText)}
			{/each}
			{#if b.srcLines.length + b.belowLines.length && b.trLines.length}<div style="height:calc({theme.src_gap} * var(--u))"></div>{/if}
			{#each b.trLines as idx, n (n)}
				{@render line(b.unit.tr_words, idx, (k) => b.trAct[k](time), !b.sharp, theme.tr_size, b.trJoiner, trSide, trText(b))}
			{/each}
		</div>
	{/each}
</div>

<style>
	.subs-layer {
		position: absolute;
		inset: 0;
		pointer-events: none;
		overflow: hidden;
	}
	.blk {
		position: absolute;
		left: calc(40 * var(--u));
		right: calc(40 * var(--u));
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
	}
	/* the outline layer and the fill layer share one grid cell, so the fill covers the inner half of the stroke */
	.ln {
		display: grid;
		white-space: pre;
		font-weight: 400;
	}
	.layer {
		grid-area: 1 / 1;
	}
	/* the line's font, not the site's :lang() fonts (app.css) */
	.ln,
	.ln :global(*) {
		font-family: inherit;
	}
	.outline {
		color: transparent;
	}
	/* a run's characters stay together under a reading wider than they are, and the readings of neighbouring runs don't touch
	   (furigana.ts rubyOverhang, which plan.ts and ass.ts follow) */
	ruby {
		ruby-align: center;
	}
	rt {
		font-size: var(--rt);
		line-height: 1;
		padding-inline: var(--rp);
	}
</style>
