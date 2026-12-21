import type { Handle } from '@sveltejs/kit/hooks';
import site from './lib/i18n/messages/en/site.json';

// Link previews read the page shell (app.html), which crawlers get without running the app: its description is the
// front page's first paragraph, in English, at build time (the static fallback page is rendered through this hook).
const description = site['site.home.intro1'].replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const handle: Handle = ({ event, resolve }) =>
	resolve(event, { transformPageChunk: ({ html }) => html.replaceAll('%learnsubs.description%', description) });
