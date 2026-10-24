import { error } from '@sveltejs/kit';

// The console exists only under `npm run console` (vite --mode admin); on the site /console is any unknown page.
export const load = () => { if (import.meta.env.MODE !== 'admin') error(404, 'Not Found'); };
