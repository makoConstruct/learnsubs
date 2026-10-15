<script lang="ts">
	// The learner readings switches (picked.svelte.ts `readings`): furigana over the kanji, and a romaji line.
	import { keepReadings, readings } from './picked.svelte.ts';

	let { missing = false }: { missing?: boolean } = $props();
</script>

<label><input type="checkbox" bind:checked={readings.furigana} onchange={keepReadings} /> Furigana</label>
<label><input type="checkbox" bind:checked={readings.romaji} onchange={keepReadings} /> Romaji</label>
{#if missing && (readings.furigana || readings.romaji)}
	<span class="dim small">This learnsub was made before readings were kept, so it has none.</span>
{/if}
