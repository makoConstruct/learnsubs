import { R2 } from '@convex-dev/r2';
import { components } from './_generated/api';

// Reads R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_TOKEN from the deployment's env.
export const r2 = new R2(components.r2);
