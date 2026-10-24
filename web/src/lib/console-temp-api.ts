// TEMPORARY (local-admin-console task 1): the console's functions are internal now, so the browser can't call them; this
// keeps the old console UI type-checking until task 3 replaces it with the local proxy. Delete then.
import type { FunctionReference } from 'convex/server';
import { internal } from '../../convex/_generated/api';

type AsPublic<T> = { [K in keyof T]: T[K] extends FunctionReference<infer Ty, 'internal', infer A, infer R> ? FunctionReference<Ty, 'public', A, R> : AsPublic<T[K]> };
export const api = internal as unknown as AsPublic<typeof internal>;
