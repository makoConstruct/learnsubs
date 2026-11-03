import { PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { R2 } from '@convex-dev/r2';
import { components } from './_generated/api';
import { localFiles, localFilesUrl } from './localFiles';

// Reads R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_TOKEN from the deployment's env.
const local = localFilesUrl(process.env);
/** R2, whose upload URLs can be signed for one size: the signature covers Content-Length, so another size is refused. */
class SizedR2 extends R2 {
	async generateUploadUrl(customKey?: string, bytes?: number) {
		if (bytes === undefined) return super.generateUploadUrl(customKey);
		const key = customKey || crypto.randomUUID();
		const url = await getSignedUrl(this.client, new PutObjectCommand({ Bucket: this.config.bucket, Key: key, ContentLength: bytes }),
			{ signableHeaders: new Set(['content-length']) });
		return { key, url };
	}
}

export const r2 = local ? localFiles(local) as SizedR2 : new SizedR2(components.r2);
