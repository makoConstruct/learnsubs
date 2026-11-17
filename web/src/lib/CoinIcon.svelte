<!-- A coin: a button that spends money (Price.svelte). Drawn in the text's colour, so it reads on a filled button too. -->
<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
	<circle cx="8" cy="8" r="6.6" />
	<path d="M10.2 5.9C9.9 5 9 4.6 8 4.6c-1.3 0-2.2.7-2.2 1.6 0 2.1 4.5 1.3 4.5 3.6 0 1-.9 1.6-2.3 1.6-1.1 0-2-.5-2.3-1.4M8 3.4v9.2" />
</svg>

<style>
	svg { display: block; width: 1em; height: 1em; flex-shrink: 0; }
	circle, path { fill: none; stroke: currentColor; stroke-width: 1.2; stroke-linecap: round; }
</style>
