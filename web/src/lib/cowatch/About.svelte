<!-- Where watching together stands, for anyone about to use it or in a session.
     Hidden while jmz works on reliability; set `shown` back to true if it stalls again. -->
<script lang="ts">
	const shown = false;
</script>

{#if shown}
<details class="about small">
	<summary>About this feature</summary>
	<p>It works, and it’s pretty freaking cool, but it doesn’t work reliably enough that we think it’ll catch on. Streaming transfers weren’t quick enough to keep up with playback in 1080p. We also ran into what looked like NAT traversal roadblocks, and those are quite common. The workaround is to provide a relay, but that would have to be a paid feature. So we’re not ready to fully polish this.</p>
</details>
{/if}

<style>
	.about { margin: 14px 0; }
	.about summary { cursor: pointer; }
	.about p { margin-top: 8px; }
</style>
