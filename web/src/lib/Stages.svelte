<script lang="ts">
	// A job's stages as numbered rows with a bar each (Registry style): the running one in --acc.
	import { fmtN } from './format';

	export interface StageRow {
		id: string;
		name: string;
		where: 'browser' | 'archive';
		done: number;
		total: number;
		unit: string;
		state: 'todo' | 'active' | 'done';
	}
	let { stages }: { stages: StageRow[] } = $props();

	const DESC: Record<string, string> = {
		extract: 'The spoken-language audio and the subtitle tracks are read from your file and extracted for processing.',
		transcribe: "Speech recognition writes down what's said, when the film has no subtitles in its language.",
		gloss: 'A very direct translation of each spoken line into your language.',
		align: 'Speech-recognition timestamps are retained. Supplied native subtitles are timed against the audio.',
		pair: 'Spoken and translated lines that overlap in time are grouped.',
		influence: 'For each word pair: does this translated word come from this spoken word?'
	};
	const frac = (s: StageRow) => (s.state === 'done' ? 1 : s.total ? Math.min(1, s.done / s.total) : 0);
</script>

<div class="stages">
	{#each stages as s, i (s.id)}
		<div class="sb" data-state={s.state}>
			<span class="sb-n">{String(i + 1).padStart(2, '0')}</span>
			<span class="sb-name">{s.name}</span>
			<span class="sb-where">{s.where === 'browser' ? 'Your browser' : 'Archive'}</span>
			<span class="sb-bar"><i style="--p:{frac(s)}"></i></span>
			<span class="sb-pct">{Math.floor(frac(s) * 100)}%</span>
			<span class="sb-desc">{DESC[s.id] ?? ''}</span>
			<span class="sb-count">
				{#if s.state === 'done' && !s.total}not needed{:else if s.total}{fmtN(s.done)} / {fmtN(s.total)} {s.unit}{/if}
			</span>
		</div>
	{/each}
</div>
