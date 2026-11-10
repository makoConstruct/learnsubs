import { ConvexError } from 'convex/values';

/** An error for whoever is using the site, by code: the browser shows the message `error.<code>` from its catalogue
 * (src/lib/i18n/messages), in their language, with `params` filled in (src/lib/errors.ts errorText). */
export const userError = (code: string, params: Record<string, string | number> = {}) => new ConvexError({ code, params });

/** An error whoever is using the site can't act on: a request the site's own pages never make, or something wrong on
 * this side. It has a code and no message: nobody translates it. The browser shows its general sentence with the code
 * after it, and problem reports carry the code (src/lib/errors.ts errorText; src/lib/i18n/catalogue.spec.ts holds that
 * no fault has a message and every userError has one). */
export const fault = (code: string) => new ConvexError({ code, params: {} });
