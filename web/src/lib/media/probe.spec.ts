import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, openAsBlob, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { probeMedia, videoDuration } from './probe';
import { audioTracks } from '../extract/audio';

let dir: string;
beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), 'learnsubs-probe-'));
	execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:rate=10:duration=5',
		'-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=4',
		'-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-c:a', 'aac',
		'-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn', join(dir, 'tracks.mp4')]);
	// The Last Dance's audio: two tracks tagged only Chinese, told apart by their titles, 粤语 "Cantonese" and 国语 "Mandarin".
	execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:rate=10:duration=3',
		'-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=2',
		'-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:a', '-c:v', 'libx264', '-c:a', 'aac',
		'-metadata:s:a:0', 'language=chi', '-metadata:s:a:0', 'title=粤语', '-metadata:s:a:1', 'language=chi', '-metadata:s:a:1', 'title=国语',
		'-metadata:s:a:2', 'language=chi', join(dir, 'chinese.mkv')]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('probes the selected audio stream independently from video and other audio', async () => {
	const file = await openAsBlob(join(dir, 'tracks.mp4'));
	const tracks = await audioTracks(file);
	expect(tracks[0].seconds).toBeCloseTo(2, 1);
	expect(tracks[1].seconds).toBeCloseTo(4, 1);
	const p = await probeMedia(file, tracks[1].number);
	expect(await videoDuration(file)).toBeCloseTo(5, 1);
	expect(p.video.end).toBeCloseTo(5, 1);
	expect(p.audio.end).toBeCloseTo(4, 1);
	expect(p.audio.language).toBe('ja');
	await expect(probeMedia(file, 999)).rejects.toThrow();
});

it('reports a track tagged only Chinese by its title: Cantonese, Mandarin, or plain Chinese when untitled', async () => {
	const file = await openAsBlob(join(dir, 'chinese.mkv'));
	const tracks = await audioTracks(file);
	const languages = [];
	for (const t of tracks) languages.push((await probeMedia(file, t.number)).audio.language);
	expect(languages).toEqual(['yue', 'cmn', 'zh']);
});
