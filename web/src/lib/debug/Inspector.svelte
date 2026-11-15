<script lang="ts">
	import { resolve, type Item, type StageFile } from './bundle';
	import { clock } from './view';

	// The selected item: its reference (<track id>/<item id>), what its times are, the chain of items it came from
	// (each selectable), and its JSON. With nothing selected, the selected stage's tracks and data.
	let { stages, ref, stage, onselect }: { stages: StageFile[]; ref: string | null; stage?: StageFile; onselect: (ref: string) => void } = $props();

	const item = $derived(ref ? resolve(stages, ref) : undefined);
	type Node = { ref: string; item?: Item; from: Node[] };
	// The items it came from, theirs, and so on (each once).
	const chain = $derived.by(() => {
		const seen = new Set<string>(ref ? [ref] : []);
		const walk = (refs: string[], depth: number): Node[] => refs.map((r) => {
			const found = resolve(stages, r), again = seen.has(r);
			seen.add(r);
			return { ref: r, item: found, from: found && !again && depth < 12 ? walk(found.from, depth + 1) : [] };
		});
		return item ? walk(item.from, 0) : [];
	});
	const span = (i: Item) => i.t0 === i.t1 ? clock(i.t0, 1) : `${clock(i.t0, 1)} – ${clock(i.t1, 1)} (${((i.t1 - i.t0) / 1000).toFixed(3)} s)`;
</script>

{#snippet links(nodes: Node[])}
	<ul>
		{#each nodes as n (n.ref)}
			<li>
				<button type="button" class="ref" onclick={() => onselect(n.ref)}><code>{n.ref}</code></button>
				{#if n.item}<span class="dim">{span(n.item)}</span> {n.item.text}{:else}<span class="dim">not in the bundle</span>{/if}
				{#if n.from.length}{@render links(n.from)}{/if}
			</li>
		{/each}
	</ul>
{/snippet}

<div class="inspector">
	{#if ref}
		<h3><code>{ref}</code> {#if item}<span class="dim">{span(item)}</span>{/if}</h3>
		{#if !item}
			<p class="dim">not in this bundle</p>
		{:else}
			{#if item.attrs.timed === false}
				<!-- A source word alignment didn't place has its line's times; a translation word is spread over its placed line. -->
				<p class="note">{ref.slice(0, ref.lastIndexOf('/')).endsWith('.src.words') ? "Not aligned: these are its line's times." : 'Its times are spread evenly over its placed line, not measured.'}</p>
			{/if}
			{#if item.attrs.timeline === 'file'}<p class="note">Its times are its file's own, before any sync.</p>{/if}
			{#if item.attrs.cut_ms !== undefined}
				<!-- A transcript line cut for the supplied translation: its join to that translation's line. -->
				{#if item.attrs.unlinked}<p class="note">Unlinked: the translation's line it was cut for wasn't found among its lines.</p>
				{:else if item.attrs.inferred}<p class="note">Inferred: its join to the translation's line was found by a text that isn't the only one, or only matches loosely.</p>{/if}
			{:else if item.attrs.unlinked}<p class="note">Unlinked: no line it was made from was found.</p>{/if}
			{#if chain.length}<div class="chain"><span class="dim">from</span>{@render links(chain)}</div>{/if}
			<pre>{JSON.stringify(item, null, 1)}</pre>
		{/if}
	{:else if stage}
		<h3>{[stage.stage, stage.variant, stage.translation].filter(Boolean).join('.')}</h3>
		<ul class="tracks">
			{#each stage.tracks as t (t.id)}<li><code>{t.id}</code> <span class="dim">{t.kind}, {t.kind === 'level' ? `${t.values?.length ?? 0} values every ${t.step_ms} ms` : `${t.items?.length ?? 0} items`}</span></li>{/each}
			{#if stage.matchings.length}<li><span class="dim">{stage.matchings.length} matchings</span></li>{/if}
		</ul>
		{#if Object.keys(stage.data).length}<pre>{JSON.stringify(stage.data, null, 1)}</pre>{/if}
	{:else}
		<p class="dim">Click an item on the timeline, or a stage.</p>
	{/if}
</div>

<style>
	.inspector { padding: 6px 12px; overflow: auto; min-height: 0; }
	h3 { font-size: 13px; margin: 0 0 4px; font-weight: 600; text-transform: none; letter-spacing: normal; }
	.dim { color: var(--dim); font-weight: normal; }
	.note { margin: 0 0 4px; color: var(--tl-warn); }
	.chain ul { margin: 0; padding-left: 16px; }
	.chain > ul { padding-left: 4px; }
	.chain li { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.ref { font: inherit; background: none; border: 0; padding: 0; cursor: pointer; color: inherit; text-decoration: underline; text-decoration-color: var(--rule); }
	.ref:hover { text-decoration-color: var(--ink); }
	.tracks { margin: 0 0 6px; padding-left: 18px; }
	pre { font-size: 12px; margin: 4px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
