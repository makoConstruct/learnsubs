import { R2 } from '@convex-dev/r2';
import { components } from './_generated/api';
import { localFiles, localFilesUrl } from './localFiles';

// Reads R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_TOKEN from the deployment's env.
const local = localFilesUrl(process.env);
export const r2 = local ? localFiles(local) : new R2(components.r2);
