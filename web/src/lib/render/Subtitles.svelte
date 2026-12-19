<script lang="ts" module>
	// ASS font sizes cover ascender + descender; CSS sizes cover the em box. 1/1.448 for Noto Sans CJK.
	export const ASS_EM = 0.69;
</script>

<script lang="ts">
	// Draws the blocks on screen at `time`, in render.py's 1280x720 script units. `unit` is the CSS length of one
	// script pixel: by default 1/720 of the container's height, so the layer must be a size container.
	import { GLOSS_MAX_EM, inlineText, belowText, visible, type Block } from './plan';
	import { RUBY_PAD_EM, rubySegments } from './furigana';
	import { langWordGap, trText } from './ass';
	import { langTag, scriptFont, textDir } from '../languages';
	import type { Theme, Word } from './learnsub';
	import { P3_QUERY, parseP3, srgbToP3 } from './wide-gamut';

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
		study = false,
		stilled = false,
		wide = undefined,
		reach = $bindable(0)
	}: {
		blocks: Block[]; time: number; theme: Theme; unit?: string; lang?: string; trLang?: string;
		/** Each side's script where it isn't its language's own (han-script.ts): traditional Chinese. */
		srcScript?: string | null; trScript?: string | null; position?: 'top' | 'bottom';
		/** The study look: each set's words in its colour (theme pause_colors) where a block draws its links, and the src
		 * words' glosses under them where it was planned with room for them (theme show_gloss). */
		study?: boolean;
		/** With `study`: no word is active, so every word is at rest in its colour. */
		stilled?: boolean;
		/** With `study`: the sets' colours in Display P3 (theme pause_colors_p3) rather than sRGB (pause_colors). By
		 * default, where this browser and the screen its window is on show P3. */
		wide?: boolean;
		/** How far into the layer from its edge (its top, or its bottom) its shown lines reach, in px (0 with none), for what
		 * is drawn beside them (Signs.svelte's card). */
		reach?: number;
	} = $props();


	const rgb = (hex: string) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
	let idle = $derived(rgb(theme.idle_color)), active = $derived(rgb(theme.active_color)), oc = $derived(rgb(theme.outline_color));
	let activeP3 = $derived(srgbToP3(active));
	let shown = $derived(visible(blocks, time));
	// Whether the screen shows Display P3, following the window to another screen.
	let showsP3 = $state(false);
	$effect(() => {
		const q = matchMedia(P3_QUERY), seen = () => (showsP3 = q.matches);
		seen();
		q.addEventListener('change', seen);
		return () => q.removeEventListener('change', seen);
	});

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

	/** Styles for the outline layer and the fill layer of one word at activation a (render.py's Look), going from `base`
	 * at rest to the active colour; with `p3`, `base` is Display P3 channels (0–1) and the word is drawn in P3. */
	function look(a: number, plain: boolean, base = idle, p3 = false) {
		const th = theme, top = plain ? th.tr_only_opacity : th.active_opacity;
		const rs = th.above_size / th.src_size; // readings are outlined in proportion
		const op = th.idle_opacity + (top - th.idle_opacity) * a;
		const to = p3 ? activeP3 : active, mix = base.map((c, k) => c + (to[k] - c) * a);
		const col = p3 ? `color(display-p3 ${mix.map((c) => +c.toFixed(4)).join(' ')} / ${op})` : `rgb(${mix.join(' ')} / ${op})`;
		const px = (x: number) => `calc(${x.toFixed(3)} * var(--u))`;
		return {
			outline: `-webkit-text-stroke:${px(2 * (th.outline + th.thicken * a))} rgb(${oc.join(' ')} / ${op});` +
				`text-shadow:${px(th.shadow)} ${px(th.shadow)} 0 rgb(${oc.join(' ')} / ${0.5 * op})`,
			fill: `color:${col};-webkit-text-stroke:${px(2 * th.thicken * a)} ${col}`,
			rubyOutline: `-webkit-text-stroke-width:${px(2 * rs * (th.outline + th.thicken * a))}`,
			rubyFill: `-webkit-text-stroke-width:${px(2 * rs * th.thicken * a)}`
		};
	}
	type Look = ReturnType<typeof look>;
	let p3 = $derived(wide ?? showsP3);
	let pause = $derived(study ? (p3 ? theme.pause_colors_p3.map(parseP3) : theme.pause_colors.map(rgb)) : []);
	/** The look of a block's src word k, or with `tr` its translated word k. With `study`, where the block draws its links,
	 * a word goes from its set's colour, and is at rest while `stilled`. */
	function wordLook(b: Block, k: number, tr = false): Look {
		const a = (tr ? b.trAct : b.srcAct)[k](time), plain = tr && !b.sharp;
		if (!study || !b.sharp) return look(a, plain);
		const set = (tr ? b.trSet : b.srcSet)[k];
		return set < 0 ? look(stilled ? 0 : a, plain) : look(stilled ? 0 : a, plain, pause[set % pause.length], p3);
	}
	/** The look of a block's idiom word k (Block `idiom`): lit as a translated word is, by its own links, and with `study`
	 * from the colour of the spoken word it links to. */
	function idiomLook(b: Block, k: number): Look {
		const i = b.idiom!, a = i.act[k](time), plain = !i.sharp, set = i.set[k];
		if (!study || !i.sharp) return look(a, plain);
		return set < 0 ? look(stilled ? 0 : a, plain) : look(stilled ? 0 : a, plain, pause[set % pause.length], p3);
	}
	/** A gloss's styles: always in the translation's font, which the spoken line's own would otherwise override, each of
	 * its lines a row of the readings' height (plan.ts counts them so), at rest in the idle colour and outlined as a
	 * reading is. */
	let glossLook = $derived.by(() => {
		const l = look(0, false), font = `font-family:'${trSide.font}',sans-serif;`;
		const box = `${font}line-height:calc(${theme.above_size * theme.line_height} * var(--u));max-width:${GLOSS_MAX_EM}em;`;
		return { outline: `${box}${l.outline};${l.rubyOutline}`, fill: `${box}${l.fill};${l.rubyFill}` };
	});
</script>

{#snippet word(w: Word, l: string, rl: string, text: (w: Word) => string, ruby: boolean)}<span style={l}
		>{#if ruby}{#each rubySegments(w) as s, m (m)}{#if s.ruby}<ruby>{s.text}<rt style={rl}>{s.ruby}</rt></ruby>{:else}{s.text}{/if}{/each}{:else}{text(w)}{/if}</span
	>{/snippet}

{#snippet line(words: Word[], idx: number[], paint: (k: number) => Look, size: number, sep: string, at: Side, text = (w: Word) => w.surface.trim(), ruby = false, gloss = false)}
	{@const looks = idx.map(paint)}
	{@const lh = (size + (ruby ? theme.above_size : 0)) * theme.line_height}
	<div class="ln" lang={at.lang} dir={at.dir} style="{at.font === theme.font ? '' : `font-family:'${at.font}',sans-serif;`}font-size:calc({size * ASS_EM} * var(--u));line-height:calc({lh} * var(--u));--rt:calc({theme.above_size * ASS_EM} * var(--u))">
		{#each ['outline', 'fill'] as const as layer (layer)}
			{@const rl = layer === 'outline' ? 'rubyOutline' : 'rubyFill'}
			<span class="layer {layer}">
				{#each idx as k, n (k)}{n ? sep : ''}{#if gloss && words[k].gloss}<span class="gw"
							>{@render word(words[k], looks[n][layer], looks[n][rl], text, ruby)}<span class="gl" lang={trSide.lang} dir={trSide.dir} style={glossLook[layer]}>{words[k].gloss}</span></span
						>{:else}{@render word(words[k], looks[n][layer], looks[n][rl], text, ruby)}{/if}{/each}
			</span>
		{/each}
	</div>
{/snippet}

<div class="subs-layer" bind:this={layerBox} data-position={position} style="--u:{unit};--rp:{RUBY_PAD_EM}em;font-family:'{theme.font}','Noto Sans JP','Noto Sans CJK JP',sans-serif">
	{#each shown as b (b.unit.id)}
		<div class="blk" style="{position}:calc({b.margin} * var(--u))">
			{#each b.srcLines as idx, n (n)}
				{@render line(b.unit.src_words, idx, (k) => wordLook(b, k), theme.src_size, wordGap, srcSide, b.inline ? inlineText : undefined, b.ruby, study && b.gloss)}
			{/each}
			{#each b.belowLines as idx, n (n)}
				{@render line(b.unit.src_words, idx, (k) => wordLook(b, k), theme.src_size, ' ', { dir: 'ltr', font: theme.font }, belowText)}
			{/each}
			{#if b.srcLines.length + b.belowLines.length && b.trLines.length}<div style="height:calc({theme.src_gap} * var(--u))"></div>{/if}
			{#each b.trLines as idx, n (n)}
				{@render line(b.unit.tr_words, idx, (k) => wordLook(b, k, true), theme.tr_size, b.trJoiner, trSide, trText(b))}
			{/each}
			{#if b.idiom && b.unit.idiom}
				<div style="height:calc({theme.src_gap} * var(--u))"></div>
				{#each b.idiom.lines as idx, n (n)}
					{@render line(b.unit.idiom.words, idx, (k) => idiomLook(b, k), theme.above_size, b.trJoiner, trSide)}
				{/each}
			{/if}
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
	/* a word with its gloss under it: a column as wide as the wider of them, on the line's baseline by the word's (a column
	   flexbox takes its first item's), so the line's words spread just enough for their glosses */
	.gw {
		display: inline-flex;
		flex-direction: column;
		align-items: center;
	}
	/* at the readings' size and padding; a gloss wider than its most (plan.ts GLOSS_MAX_EM) wraps */
	.gl {
		font-size: var(--rt);
		padding-inline: var(--rp);
		white-space: normal;
		overflow-wrap: anywhere;
		text-wrap: balance;
	}
</style>
