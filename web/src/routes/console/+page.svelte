<script lang="ts">
	// Vite replaces MODE at build time, so outside `--mode admin` the import is dead code and the console isn't built.
	const Console = import.meta.env.MODE === 'admin' ? import('#lib/console/Console.svelte').then((m) => m.default) : undefined;
</script>

{#if Console}{#await Console then C}<C />{/await}{/if}
