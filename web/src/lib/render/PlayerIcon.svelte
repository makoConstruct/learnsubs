<script lang="ts">
	let { name }: { name: 'play' | 'pause' | 'volume' | 'muted' | 'back' | 'repeat' | 'expand' | 'collapse' | 'chevron' | 'chat' | 'side' | 'subtitles' | 'flag' | 'tight' | 'advanced' | 'hold' } = $props();
	const paths = {
		play: 'M8 5.5 18 12 8 18.5Z',
		pause: 'M8 5v14M16 5v14',
		volume: 'M11 5 6 9H3v6h3l5 4ZM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14',
		muted: 'M11 5 6 9H3v6h3l5 4ZM16 9l6 6m0-6-6 6',
		back: 'M5 5v14M19 5.5 9 12l10 6.5Z',
		repeat: 'm16 3 4 4-4 4M4 11V9a2 2 0 0 1 2-2h14M8 21l-4-4 4-4m12 0v2a2 2 0 0 1-2 2H4',
		expand: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',
		collapse: 'M3 8h5V3m8 0v5h5M8 21v-5H3m13 5v-5h5',
		chevron: 'm7 10 5 5 5-5',
		chat: 'M4 5h16v11H10l-6 4Z',
		subtitles: 'M3 5h18v14H3ZM6 12h4m3 0h5M6 15h7m3 0h2',
		side: 'M3 5h18v14H3ZM15 5v14',
		flag: 'M5 21V4m0 0h11l-2 4 2 4H5',
		tight: 'M3 9h18v6H3ZM12 2v4m-2-2 2 2 2-2M12 22v-4m-2 2 2-2 2 2',
		advanced: 'M7 16 12 4l5 12M9 11.5h6M5 20h14',
		hold: 'M3 9h10M3 13h7M15 5v14M15 12h6M21 9v6'
	};
</script>

<svg viewBox="0 0 24 24" fill={name === 'play' ? 'currentColor' : 'none'} stroke="currentColor" stroke-width={name === 'pause' ? 3 : 1.8} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
	<path d={paths[name]} />
</svg>

<style>
	svg { display: block; width: 21px; height: 21px; flex-shrink: 0; }
</style>
