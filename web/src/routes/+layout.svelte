<script lang="ts">
	import '../app.css';
	import { setupConvex } from 'convex-svelte';
	import { PUBLIC_CONVEX_URL } from '$app/env/public';
	import { page } from '$app/state';
	import type { LayoutProps } from './$types';
	import { loadLocale } from '#lib/i18n/index.svelte.ts';
	import { nativeLanguage } from '#lib/native-language.svelte.ts';

	let { children }: LayoutProps = $props();
	setupConvex(PUBLIC_CONVEX_URL);
	$effect(() => { void loadLocale(nativeLanguage.code); });

	// Header: tall logotype at the top of the page, compact once scrolled. The spacer keeps the tall height
	// (measured only when settled and tall), so compacting never shifts the page.
	let head: HTMLElement, bar: HTMLElement;
	let compact = $state(false), animating = false, headH = $state(190);
	const measure = () => { if (!animating && !compact) headH = bar.offsetHeight; };
	$effect(() => {
		const onScroll = () => {
			const c = scrollY > 24;
			if (c !== compact) { animating = !matchMedia('(prefers-reduced-motion: reduce)').matches; compact = c; }
		};
		const ro = new ResizeObserver(measure);
		ro.observe(bar);
		addEventListener('scroll', onScroll, { passive: true });
		onScroll();
		return () => { ro.disconnect(); removeEventListener('scroll', onScroll); };
	});
	const here = (p: string) => (page.url.pathname === p ? 'page' : undefined);
</script>

<header class="site-head" class:compact bind:this={head} style="--head-h:{headH}px">
	<div class="bar" bind:this={bar} ontransitionend={() => { animating = false; measure(); }}>
		<div class="wrap">
			<a class="brand" href="/"><span>The Learnsubs</span> <span>Archive</span></a>
			<nav class="site-nav" aria-label="Site">
				<a href="/listings" aria-current={here('/listings')}>Listings</a>
				<a href="/watch" aria-current={here('/watch')}>Player</a>
				<a href="/you" aria-current={here('/you')}>You</a>
				<a class="btn small" href="/get" aria-current={here('/get')}>Get a learnsub <span class="arr">→</span></a>
			</nav>
		</div>
	</div>
</header>

<main class="wrap">
	{@render children()}
</main>

{#if page.url.pathname !== '/listings'}<footer class="site-foot"><div class="wrap">from <a href="https://dreamshrine.org">dreamshrine</a></div></footer>{/if}
