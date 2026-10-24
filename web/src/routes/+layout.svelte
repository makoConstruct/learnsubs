<script lang="ts">
	import '../app.css';
	import { untrack } from 'svelte';
	import { setupAuth, setupConvex } from 'convex-svelte';
	import { PUBLIC_CONVEX_URL } from '$app/env/public';
	import { page } from '$app/state';
	import type { LayoutProps } from './$types';
	import { loadLocale, t, tAround } from '#lib/i18n/index.svelte.ts';
	import { nativeLanguage } from '#lib/native-language.svelte.ts';
	import { accountAuth } from '#lib/auth.svelte.ts';

	let { children }: LayoutProps = $props();
	setupConvex(PUBLIC_CONVEX_URL);
	setupAuth(accountAuth(PUBLIC_CONVEX_URL));
	// Only the viewer's language is tracked: loading reads and writes the catalogue.
	$effect(() => { const code = nativeLanguage.code; untrack(() => void loadLocale(code)); });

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
			<a class="brand" href="/"><span>{t('nav.brand.1')}</span> <span>{t('nav.brand.2')}</span></a>
			<nav class="site-nav" aria-label={t('nav.site')}>
				<a href="/listings" aria-current={here('/listings')}>{t('nav.listings')}</a>
				<a href="/watch" aria-current={here('/watch')}>{t('nav.player')}</a>
				<a href="/you" aria-current={here('/you')}>{t('nav.you')}</a>
				<a class="btn small" href="/get" aria-current={here('/get')}>{t('nav.get')} <span class="arr">→</span></a>
			</nav>
		</div>
	</div>
</header>

<main class="wrap">
	{@render children()}
</main>

{#if page.url.pathname !== '/listings'}<footer class="site-foot"><div class="wrap">{tAround('footer.from', 'link')[0]}<a href="https://dreamshrine.org">dreamshrine</a>{tAround('footer.from', 'link')[1]}</div></footer>{/if}
