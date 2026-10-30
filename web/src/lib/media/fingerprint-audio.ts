import type { AudioReference, AudioWindow, MediaProfile } from './compatibility';
import { t } from '../i18n/index.svelte';

/** Decode and fingerprint in a disposable worker; neither PCM nor the file goes to the network. `profile`: probeMedia's,
 * for its audio track. */
export function fingerprintAudio(file: Blob, profile: MediaProfile, windows?: AudioWindow[], onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<AudioReference> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) { reject(new DOMException('Fingerprinting cancelled.', 'AbortError')); return; }
		const worker = new Worker(new URL('./fingerprint.worker.ts', import.meta.url), { type: 'module' });
		const finish = () => { signal?.removeEventListener('abort', abort); worker.terminate(); };
		const abort = () => { finish(); reject(new DOMException('Fingerprinting cancelled.', 'AbortError')); };
		signal?.addEventListener('abort', abort, { once: true });
		worker.onerror = event => { finish(); reject(new Error(event.message || t('watch.error.fingerprintUnavailable'))); };
		worker.onmessage = ({ data }: MessageEvent<{ progress?: number; result?: AudioReference; error?: string }>) => {
			if (data.progress !== undefined) onProgress?.(data.progress);
			if (data.result) { finish(); resolve(data.result); }
			else if (data.error) { finish(); reject(new Error(data.error)); }
		};
		worker.postMessage({ file, profile, windows });
	});
}
