import { loadLocale } from '#lib/i18n/index.svelte.ts';
import { nativeLanguage, readerScript } from '#lib/native-language.svelte.ts';
import { latinScript } from '#lib/picked.svelte.ts';

// A single-page app: Convex is the backend, so nothing is rendered on a server.
export const ssr = false;

// The site's words in the viewer's language from the first paint (the layout follows later changes).
export const load = async () => { await loadLocale(nativeLanguage.code, { second: latinScript(), script: readerScript() }); };
