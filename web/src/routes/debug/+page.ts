import { error } from '@sveltejs/kit';

// The learnsub debugger exists only under `npm run debug` (vite --mode admin, beside the debugger's Python server);
// on the site /debug is any unknown page. Vite replaces MODE at build time, so outside admin mode the import is dead
// code and the debugger isn't built.
export const load = async () => {
	if (import.meta.env.MODE === 'admin') return { Debug: (await import('#lib/debug/Debug.svelte')).default };
	error(404, 'Not Found');
};
