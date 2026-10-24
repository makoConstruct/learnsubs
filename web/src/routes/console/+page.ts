import { error } from '@sveltejs/kit';

// The console exists only under `npm run console` (vite --mode admin); on the site /console is any unknown page.
// Vite replaces MODE at build time, so outside admin mode the import is dead code and the console isn't built.
export const load = async () => {
	if (import.meta.env.MODE === 'admin') return { Console: (await import('#lib/console/Console.svelte')).default };
	error(404, 'Not Found');
};
