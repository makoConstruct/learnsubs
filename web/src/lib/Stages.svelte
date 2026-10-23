<script lang="ts">
	// A job's stages as numbered rows with a bar each (Registry style): the running one in --acc.
	import { fmtN } from './format';
	import { t } from './i18n/index.svelte';

	export interface StageRow {
		id: string;
		name: string;
		where: 'browser' | 'archive';
		done: number;
		total: number;
		unit: string;
		step?: string;
		unitKey?: string;
		state: 'todo' | 'active' | 'done';
	}
	let { stages }: { stages: StageRow[] } = $props();

	// The words come from the catalogue by stage id: the stored English name and unit are not shown. A row made in the
	// browser can name the step it is on (`step`) and the unit of its count (`unit`, '' for none) instead.
	const UNIT: Record<string, string> = { extract: 'mb', transcribe: 'minutes', gloss: 'lines', align: 'words', pair: 'cues', influence: 'wordPairs' };
	const unitOf = (s: StageRow) => s.unitKey ?? (s.id === 'extract' && s.unit === 'files extracted' ? 'filesExtracted' : (UNIT[s.id] ?? ''));
	const frac = (s: StageRow) => (s.state === 'done' ? 1 : s.total ? Math.min(1, s.done / s.total) : 0);
</script>

<div class="stages">
	{#each stages as s, i (s.id)}
		<div class="sb" data-state={s.state}>
			<span class="sb-n">{String(i + 1).padStart(2, '0')}</span>
			<span class="sb-name">{s.step ? t(`make.step.${s.step}`) : t(`make.stage.${s.id}`)}</span>
			<span class="sb-where">{s.where === 'browser' ? t('make.where.browser') : t('make.where.archive')}</span>
			<span class="sb-bar"><i style="--p:{frac(s)}"></i></span>
			<span class="sb-pct">{Math.floor(frac(s) * 100)}%</span>
			<span class="sb-desc">{t(`make.stageDesc.${s.id}`)}</span>
			<span class="sb-count">
				{#if s.state === 'done' && !s.total}{t('make.stageNotNeeded')}{:else if s.total}{fmtN(s.done)} / {fmtN(s.total)} {unitOf(s) ? t(`make.unit.${unitOf(s)}`, { n: s.total }) : ''}{/if}
			</span>
		</div>
	{/each}
</div>
