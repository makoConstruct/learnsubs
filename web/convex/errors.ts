import { ConvexError } from 'convex/values';

/** An error for whoever is using the site, by code: the browser shows the message `error.<code>` from its catalogue
 * (src/lib/i18n/messages), in their language, with `params` filled in (src/lib/errors.ts errorText). */
export const userError = (code: string, params: Record<string, string | number> = {}) => new ConvexError({ code, params });
