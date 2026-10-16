<script lang="ts">
	import { useQuery } from 'convex-svelte';
	import { api } from '../../convex/_generated/api';
	import Demo from '#lib/render/Demo.svelte';
	import { fmtN } from '#lib/format.ts';

	const totals = useQuery(api.entries.totals, {});
</script>

<div class="screen">
	<div class="cap">EVANGELION 3.33 · CLIP B</div>
	<Demo />
</div>

<div class="mast row">
	<p class="intro">A "learnsub" is a special type of animated subtitle where, when a word is spoken in the audio, the corresponding words in the subtitle pulse, to make their relationship clear.</p>
	<p class="intro">We think learnsubs might be extremely helpful for learning languages. It's possible that they reduce ambituity enough for automatic learning to take place.</p>
	<p class="aside">But we don't really know. It only became possible to test this technique in late 2026, as before then it would have been too laborious/expensive to produce enough learnsubs to supply a full learning course.</p>
	<p class="intro">They also enhance appreciation of foreign-language actor performances by making it clear exactly which words are being enunciated.</p>
</div>

<div class="mast row">
	<div class="actions" style="margin-top:24px">
		<a class="btn" href="/get">Get a learnsub <span class="arr">→</span></a>
		<a class="btn alt" href="/listings">Browse the listings</a>
	</div>
	<!-- <dl class="facts section">
		<dt>Entries</dt><dd>{totals.data ? fmtN(totals.data.count) : '…'}</dd>
		<dt>Words timed</dt><dd>{totals.data ? fmtN(totals.data.words) : '…'}</dd>
		<dt>Languages</dt><dd>ja | fr → en</dd>
		<dt>Cost per hour of footage</dt><dd>Currently free</dd>
	</dl> -->
</div>

<div class="intro">
	<p>Making a learnsub costs the archive some computing: a GPU to time the words, and a structured decision model is asked, word pair by word pair, which English words come from which spoken ones. By our current estimate, it costs well under a dollar a film.</p>
	<p>Once one person has paid that cost once, nobody else has to. The code and the evaluation data are open.</p>
</div>
<h2>We don't host videos or subtitles</h2>
<p>The archive actually doesn't host subtitles or scripts. We host <strong>timings and weights</strong> which refer to words by position, rather than by content (we do not host the content).</p>
<p>That's the reason why every entry is registered against a specific edition of the media, and why you need to bring your own copy of the native and foreign sub. You aren't actually downloading learnsubs from us, you're given timings and weights that we produced, and your computer can then instantly regenerate the learnsubs in-browser by comparing it to the data that you already possess.</p>
