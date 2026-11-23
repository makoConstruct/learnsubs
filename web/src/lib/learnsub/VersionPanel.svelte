<script lang="ts">
	import type { FunctionReturnType } from 'convex/server';
	import type { api } from '../../../convex/_generated/api';
	import type { Id } from '../../../convex/_generated/dataModel';
	import LevelMark from './LevelMark.svelte';
	import PointingHand from '../PointingHand.svelte';
	import { versionLabel } from './version-label';
	import { bestVersion, keepBestVersion } from '../picked.svelte';
	import { languageName } from '../languages';
	import { t } from '../i18n/index.svelte';

	/** A family's versions offered in the player's place when a matched film has more than one and none is known to open:
	 * one button per version, in the order of preference (`versions`, best first, filled), and the preference to open the
	 * best from now on, which opens it now too. The page's own heading names it (`labelledby`): the film's title and its
	 * file are said just above. */
	let { labelledby, versions, onchoose }: {
		labelledby: string;
		versions: FunctionReturnType<typeof api.entries.layers>['sources'];
		onchoose: (id: Id<'sources'>) => void;
	} = $props();
</script>

<section aria-labelledby={labelledby}>
	<div class="versions">
		{#each versions as version, i (version._id)}
			<button type="button" class="version" class:best={i === 0} onclick={() => onchoose(version._id)}>
				<LevelMark level={version.level} />
				<span class="label">{versionLabel(version)}</span>
				{#if version.translations.length}<span class="translations">{version.translations.map((x) => t('translation.label', { kind: x.kind, language: languageName(x.language, x.region) })).join(', ')}</span>{/if}
				<PointingHand />
			</button>
		{/each}
	</div>
	<label><input type="checkbox" bind:checked={bestVersion.on} onchange={() => { keepBestVersion(); if (bestVersion.on && versions.length) onchoose(versions[0]._id); }} /> {t('watch.source.alwaysBest')}</label>
</section>

<style>
	.versions { display: grid; gap: 10px; margin-bottom: 18px; }
	/* The mark sits on the label's first line, the translations under the label, the hand at the end: where each row leads. */
	/* The mark's unfilled bars in a grey between the row's text and its background (LevelMark's --level-unfilled): on
	   --soft, and on the filled row, --rule is too near one or the other to tell apart. */
	.version { --level-unfilled: color-mix(in srgb, var(--ink) 35%, var(--bg)); display: grid; grid-template-columns: auto 1fr auto; align-items: baseline; width: 100%; padding: 16px 20px;
		font: 500 17px/1.3 var(--sans); text-align: start; color: var(--ink); background: var(--soft); border: 0; cursor: pointer; }
	.version:hover { background: var(--rule); }
	.version.best { color: var(--bg); background: var(--ink); --level-unfilled: color-mix(in srgb, var(--bg) 35%, var(--ink)); }
	.label { grid-column: 2; min-width: 0; }
	.translations { grid-column: 2; min-width: 0; margin-top: 4px; font-weight: 400; font-size: 15px; color: var(--dim); }
	.version.best .translations { color: color-mix(in srgb, var(--bg) 75%, var(--ink)); }
	.version :global(.arr) { grid-column: 3; grid-row: 1 / span 2; align-self: center; margin-inline-start: 16px; }
</style>
