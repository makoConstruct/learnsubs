<script lang="ts">
	// The fonts come from this site, not Google Fonts, which home connections in mainland China often can't reach.
	import '@fontsource/ibm-plex-sans/400.css';
	import '@fontsource/ibm-plex-sans/500.css';
	import '@fontsource/ibm-plex-sans/600.css';
	import '@fontsource/noto-sans-jp/400.css';
	import '@fontsource/noto-sans-jp/500.css';
	import '../app.css';
	import { untrack } from 'svelte';
	import { setupAuth, setupConvex } from 'convex-svelte';
	import { PUBLIC_CONVEX_URL } from '$app/env/public';
	import { navigating, page, updated } from '$app/state';
	import { dev } from '$app/env';
	import type { Component } from 'svelte';
	import { afterNavigate, beforeNavigate } from '$app/navigation';
	import type { LayoutProps } from './$types';
	import { loadLocale, t, tAround } from '#lib/i18n/index.svelte.ts';
	import { nativeLanguage, readerScript } from '#lib/native-language.svelte.ts';
	import { latinScript } from '#lib/picked.svelte.ts';
	import { accountAuth } from '#lib/auth.svelte.ts';
	import ReportDialog from '#lib/report/ReportDialog.svelte';
	import { openReport } from '#lib/report/context.svelte.ts';
	import { install, record } from '#lib/report/log.ts';
	import { reloadOnStaleBuild } from '#lib/stale-build.ts';
	import { safePage } from '#lib/report/redact.ts';
	import { headTitle } from '#lib/head-title.svelte.ts';
	import OtherTitles from '#lib/library/OtherTitles.svelte';
	import HeadPattern from '#lib/HeadPattern.svelte';

	let { children }: LayoutProps = $props();
	// No "leave site?" prompt: cowatch always has a heartbeat or signal in flight, and none of it needs keeping.
	setupConvex(PUBLIC_CONVEX_URL, { unsavedChangesWarning: false });
	setupAuth(accountAuth(PUBLIC_CONVEX_URL));
	// Only the viewer's language and the scripts they read it in are tracked: loading reads and writes the catalogue.
	$effect(() => { const code = nativeLanguage.code, second = latinScript(), script = readerScript(); untrack(() => void loadLocale(code, { second, script })); });
	// Problem reports (src/lib/report/): this tab's recent errors and pages, for a report to include.
	$effect(() => install());
	// After a deploy, code this tab hasn't loaded yet is gone from the site: load the page anew (the one being opened, if
	// any) for the new build. And once SvelteKit has seen a newer build (it checks when the tab regains focus), a link
	// loads its page anew rather than with this tab's old code.
	$effect(() => reloadOnStaleBuild(() => { const to = navigating.to?.url; if (to) location.assign(to.href); else location.reload(); }));
	beforeNavigate(({ willUnload, to }) => { if (updated.current && !willUnload && to?.url) location.assign(to.url.href); });
	afterNavigate(({ to }) => { if (to) record('nav', safePage(to.url)); });
	// A new page (not back/forward, nor to an anchor) starts below the reach, which is only there to pull down into.
	afterNavigate(({ type, to }) => { if (type !== 'popstate' && !to?.url.hash && scrollY < reach.offsetHeight) scrollTo(0, reach.offsetHeight); });
	// The tweak panel (ctrl+alt+t), on the dev server only: a production build leaves it out.
	let Tweaks: Component | undefined = $state();
	$effect(() => { if (dev) void import('#lib/Tweaks.svelte').then((m) => (Tweaks = m.default)); });
	const reporting = $derived(page.url.pathname !== '/console');

	// Header: tall logotype at the top of the page, compact once scrolled. The spacer keeps the tall height
	// (measured only when settled and tall), so compacting never shifts the page. The compact height, once settled, is
	// --head-compact on the root, the page's scroll padding (app.css); a 'head-compact' event on window says it changed.
	// --head-bar is its height now, which a phone's header beside a player grows to (app.css).
	// On a phone the pattern goes on above the header (the reach, app.css): a page opens scrolled past it, and pulling
	// down at the top brings the header down to where a thumb gets to it.
	let head: HTMLElement, bar: HTMLElement, reach: HTMLElement;
	// While it compacts or grows it's left unmeasured until the transition ends: a property on the root changing every
	// frame restyles the whole page, which on a phone halves the animation's frame rate.
	let compact = $state(false), headH = $state(190), reachH = 0;
	const moving = () => bar.getAnimations({ subtree: true }).some((a) => a instanceof CSSTransition);
	const measure = () => {
		reachH = reach.offsetHeight;
		if (moving()) return;
		document.documentElement.style.setProperty('--head-bar', `${bar.offsetHeight}px`);
		if (!compact) { headH = bar.offsetHeight; return; }
		const h = `${bar.offsetHeight}px`, root = document.documentElement.style;
		if (root.getPropertyValue('--head-compact') === h) return;
		root.setProperty('--head-compact', h);
		dispatchEvent(new Event('head-compact'));
	};
	$effect(() => {
		const onScroll = () => { compact = scrollY > reachH + 24; };
		const ro = new ResizeObserver(measure);
		ro.observe(bar);
		ro.observe(reach);
		measure();
		addEventListener('scroll', onScroll, { passive: true });
		onScroll();
		return () => { ro.disconnect(); removeEventListener('scroll', onScroll); };
	});
	const here = (p: string) => (page.url.pathname === p ? 'page' : undefined);
</script>

<div class="head-reach" bind:this={reach} aria-hidden="true" style="--head-h:{headH}px"><HeadPattern from="bottom" /></div>
<header class="site-head" class:compact bind:this={head} style="--head-h:{headH}px">
	<div class="bar" bind:this={bar} ontransitionend={measure}>
		<HeadPattern />
		<div class="wrap">
			<a class="brand" href="/"><span>{t('nav.brand.1')}</span> <span>{t('nav.brand.2')}</span></a>
			{#if headTitle.shown}{@const { text, media } = headTitle.shown}<span class="head-title"><bdi>{text}</bdi>{#if media}<OtherTitles metadata={media} shown={text} />{/if}</span>{/if}
			<nav class="site-nav" aria-label={t('nav.site')}>
				<a href="/listings" aria-current={here('/listings')}>{t('nav.listings')}</a>
				<a href="/watch" aria-current={here('/watch')}>{t('nav.player')}</a>
				<a href="/you" aria-current={here('/you')}>{t('nav.you')}</a>
				<a class="btn small" href="/get" aria-current={here('/get')}>{t('nav.get')}</a>
			</nav>
		</div>
	</div>
</header>

<main class="wrap">
	{@render children()}
</main>

{#if page.url.pathname !== '/listings'}<footer class="site-foot"><div class="wrap"><span>{tAround('footer.from', 'link')[0]}<a href="https://dreamshrine.org">dreamshrine</a>{tAround('footer.from', 'link')[1]}{#if reporting}{' · '}<button class="linkbtn" type="button" onclick={() => openReport()}>{t('report.link')}</button>{/if}{' · '}<a href="https://github.com/makoConstruct/learnsubs">{t('footer.code')}</a></span>{#if page.url.pathname === '/'}<span><a href="/ai">{t('footer.ai')}</a>{' · '}<a href="/terms">{t('footer.terms')}</a></span>{/if}</div></footer>{/if}
{#if reporting}<ReportDialog />{/if}
{#if Tweaks}<Tweaks />{/if}
