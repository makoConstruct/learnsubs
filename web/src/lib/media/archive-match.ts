import type { ConvexClient } from 'convex/browser';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { fileKey } from '../fingerprint';
import { guessTitle, guessTitleText } from '../guess';
import { NO_LANGUAGE_CODES } from '../languages';
import { embeddedAudio } from '../render/embedded-audio';
import { audioLanguage, languagesAgree, mismatch, type AudioWindow, type Compatibility, type MediaProfile } from './compatibility';
import { audioTrackLanguage, defaultAudio, isSecondaryTrack } from '../render/track-choice';
import { fingerprintAudio } from './fingerprint-audio';
import { keyId } from './key-envelope';
import { mediaTitles, probeMedia, videoDuration } from './probe';

/** A learnsub in the archive this file opens. */
export type ArchiveMatch = { entryId: Id<'entries'>; no: number };
export type MatchContext = { client: ConvexClient; file: File; fp: string; key: string; keyId: string;
	signal: AbortSignal; onProgress: (percent: number) => void };
export type Strategy = (ctx: MatchContext) => Promise<ArchiveMatch | null>;
export const MAX_AUDIO_CHECKS = 3, MAX_WORKS = 5;

/** An entry to compare this file's audio with, on the entry's windows, reading this track. `profile`: its anchor's. */
export type AudioCheck = { entryId: Id<'entries'>; no: number; lang: string; profile?: MediaProfile; windows: AudioWindow[]; track: number };
export type AudioCheckContext = Pick<MatchContext, 'client' | 'file' | 'fp' | 'key' | 'signal' | 'onProgress'>;

/** The first of `checks` whose reference audio this file's matches, decoding at most MAX_AUDIO_CHECKS: a track whose tag or
 * timeline already rules an entry out is passed over without decoding. One's failure (an unreadable
 * track, an assessment refused) leaves the others to try. `onAsking`: the server has the question, and records a match
 * before it answers; `onOutcome`: what each found. Rejects with the signal's reason once it aborts. */
export async function checkAudio({ client, file, fp, key, signal, onProgress }: AudioCheckContext, checks: readonly AudioCheck[],
	on: { onAsking?: () => void; onOutcome?: (outcome: Compatibility | Error) => void } = {}): Promise<ArchiveMatch | null> {
	const most = Math.min(checks.length, MAX_AUDIO_CHECKS);
	let decoded = 0;
	for (const c of checks) {
		if (decoded === most) break;
		signal.throwIfAborted();
		try {
			const profile = await probeMedia(file, c.track);
			const differs = (c.profile && mismatch(c.profile, profile)) || (languagesAgree(profile.audio.language, c.lang) ? null : 'languages');
			if (differs) { on.onOutcome?.({ status: 'incompatible', reason: differs }); continue; }
			const i = decoded++;
			const reference = await fingerprintAudio(file, profile, c.windows, p => onProgress(Math.round(((i + p) / most) * 100)), signal);
			signal.throwIfAborted();
			on.onAsking?.();
			const outcome = await client.action(api.compatibility.assess, { entryId: c.entryId, fp, size: file.size, key, profile, reference });
			signal.throwIfAborted();
			on.onOutcome?.(outcome);
			if (outcome.status === 'compatible') return { entryId: c.entryId, no: outcome.entryNo ?? c.no };
		} catch (error) {
			signal.throwIfAborted();
			on.onOutcome?.(error as Error);
		}
	}
	return null;
}

/** This file, or a compatible copy already checked with this file's key. */
export const exactCopy: Strategy = async ({ client, fp, keyId }) => {
	const [row] = await client.query(api.entries.byFile, { fp, keyId });
	return row ? { entryId: row.entry._id, no: row.entry.no } : null;
};

/** Entries of the works the file's titles name, closest runtime first, whose reference audio this file's matches. */
export const sameTitleSameAudio: Strategy = async ({ client, file, fp, key, signal, onProgress }) => {
	if (!(await client.query(api.compatibility.status, {})).automaticReuse) return null;
	const named = guessTitle(file.name);
	const guesses = [...named.found ? [named] : [], ...(await mediaTitles(file)).map(t => guessTitleText(t))];
	const seen = new Set<string>(), found: { id: Id<'works'>; seasonNumber?: number; episodeNumber?: number }[] = [];
	for (const guess of guesses) {
		if (!guess.title || seen.has(guess.title)) continue;
		seen.add(guess.title);
		const { seasonNumber, episodeNumber } = guess;
		if (seasonNumber !== undefined && episodeNumber !== undefined) {
			const series = await client.query(api.identity.suggest, { title: guess.title, kind: 'series' });
			found.push(...series.map(w => ({ id: w.id, seasonNumber, episodeNumber })));
		} else {
			const movies = await client.query(api.identity.suggest, { title: guess.title, kind: 'movie' });
			const works = movies.length ? movies : await client.query(api.identity.suggest, { title: guess.title, kind: 'other' });
			found.push(...works.map(w => ({ id: w.id })));
		}
	}
	const unique = found.filter((w, i) => found.findIndex(o => o.id === w.id) === i).slice(0, MAX_WORKS);
	const works = await Promise.all(unique.map(w => w.seasonNumber === undefined ? w.id
		: client.query(api.identity.playable, { rootId: w.id, seasonNumber: w.seasonNumber, episodeNumber: w.episodeNumber })));
	const all = (await Promise.all(works.flatMap(workId => workId ? [client.query(api.compatibility.candidates, { workId })] : []))).flat()
		.filter(c => c.windows?.length);
	const duration = await videoDuration(file);
	const runtime = (c: (typeof all)[number]) => Math.abs(c.profile!.video.end - c.profile!.video.start - duration!);
	if (duration !== undefined) all.sort((a, b) => runtime(a) - runtime(b));
	const tracks = all.length ? await embeddedAudio(file) : [];
	// No language is chosen here, so only a track tagged with the entry's language is tried, read by its title where its tag
	// says only Chinese (audioTrackLanguage), and never an untagged track or a commentary.
	const tagged = (t: { language: string }) => !['', ...NO_LANGUAGE_CODES].includes(audioLanguage(t.language));
	const checks = all.flatMap(c => {
		const track = defaultAudio(tracks.filter(t => tagged(t) && audioTrackLanguage(t) === c.lang && !isSecondaryTrack(t)), c.lang);
		return track === null ? [] : [{ entryId: c.entryId, no: c.no, lang: c.lang, profile: c.profile, windows: c.windows!, track }];
	});
	return checkAudio({ client, file, fp, key, signal, onProgress }, checks);
};

export const STRATEGIES: readonly Strategy[] = [exactCopy, sameTitleSameAudio];

/** The first match the strategies find, in order; rejects with the signal's reason once it aborts. */
export async function findArchiveMatch(client: ConvexClient, file: File, fp: string,
	o: { signal: AbortSignal; onProgress: (percent: number) => void }, strategies = STRATEGIES): Promise<ArchiveMatch | null> {
	const key = await fileKey(file), ctx = { client, file, fp, key, keyId: await keyId(key), ...o };
	for (const strategy of strategies) {
		o.signal.throwIfAborted();
		const match = await strategy(ctx);
		o.signal.throwIfAborted();
		if (match) return match;
	}
	return null;
}
