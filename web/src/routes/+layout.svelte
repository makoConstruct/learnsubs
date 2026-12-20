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
	// On a phone the header's bar reaches down the screen (app.css): a new page (not back/forward, nor to an anchor)
	// starts scrolled past its empty part, which is only there to pull down into.
	let bar: HTMLElement, wrap: HTMLElement;
	afterNavigate(({ type, to }) => {
		if (type === 'popstate' || to?.url.hash) return;
		const past = wrap.offsetTop - parseFloat(getComputedStyle(bar).paddingTop);
		if (scrollY < past) scrollTo(0, past);
	});
	// Focus rings follow the hand last used (app.css, html[data-pointer]). Browsers count any key pressed with something
	// focused as keyboard use, and the Alt or Super that switches windows reaches the page first, so a button only
	// clicked came back ringed. A click or tap puts the rings away until a key that moves or presses things: a lone
	// modifier or a shortcut chord doesn't count, Shift+Tab does.
	$effect(() => {
		const root = document.documentElement;
		const pointer = () => root.setAttribute('data-pointer', '');
		const key = (e: KeyboardEvent) => {
			if (e.ctrlKey || e.metaKey || e.altKey || ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'Super', 'Hyper', 'CapsLock', 'Fn'].includes(e.key)) return;
			root.removeAttribute('data-pointer');
		};
		addEventListener('pointerdown', pointer, true);
		addEventListener('keydown', key, true);
		return () => { removeEventListener('pointerdown', pointer, true); removeEventListener('keydown', key, true); root.removeAttribute('data-pointer'); };
	});
	// The tweak panel (ctrl+alt+t), on the dev server only: a production build leaves it out.
	let Tweaks: Component | undefined = $state();
	$effect(() => { if (dev) void import('#lib/Tweaks.svelte').then((m) => (Tweaks = m.default)); });
	const reporting = $derived(page.url.pathname !== '/console');
	const here = (p: string) => (page.url.pathname === p ? 'page' : undefined);
</script>

<header class="site-head" class:full={page.url.pathname === '/'}>
	<div class="bar" bind:this={bar}>
		<HeadPattern />
		<div class="wrap" bind:this={wrap}>
			<a class="brand" href="/"><span>{t('nav.brand.1')}</span> <span>{t('nav.brand.2')}</span></a>
			{#if headTitle.shown}{@const { text, media, href } = headTitle.shown}<span class="head-title">{#if href}<a {href}><bdi>{text}</bdi></a>{:else}<bdi>{text}</bdi>{/if}{#if media}<OtherTitles metadata={media} shown={text} />{/if}</span>{/if}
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

{#if page.url.pathname !== '/listings'}<footer class="site-foot"><div class="wrap"><span>{tAround('footer.from', 'link')[0]}<a href="https://dreamshrine.org">dreamshrine</a>{tAround('footer.from', 'link')[1]}{#if reporting}{' · '}<button class="linkbtn" type="button" onclick={() => openReport()}>{t('report.link')}</button>{/if}{' · '}<a href="https://github.com/makoConstruct/learnsubs">{t('footer.code')}</a></span>{#if page.url.pathname === '/'}<span><a href="/ai">{t('footer.ai')}</a>{' · '}<a href="/terms">{t('footer.terms')}</a>{' · '}<a href="/credits">{t('footer.credits')}</a></span>{/if}</div></footer>{/if}
{#if reporting}<ReportDialog />{/if}
{#if Tweaks}<Tweaks />{/if}
