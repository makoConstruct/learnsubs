/** Embedded metadata wins; names fill missing language tags and distinguish full dialogue from partial tracks. */
export type TrackChoice = Readonly<{
	number: number; language: string; name: string; isDefault: boolean; supported: boolean;
	isForced?: boolean; commentary?: boolean; description?: boolean; original?: boolean;
}>;

const words = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function trackLanguage(track: Pick<TrackChoice, 'language' | 'name'>): string {
	const tag = track.language.toLowerCase().replace(/_/g, '-').split('-')[0];
	if (['ja', 'jpn'].includes(tag)) return 'ja';
	if (['en', 'eng'].includes(tag)) return 'en';
	if (['fr', 'fra', 'fre'].includes(tag)) return 'fr';
	if (tag && !['und', 'mul', 'zxx'].includes(tag)) return tag;
	const name = words(track.name);
	if (/\b(japanese|jpn|ja)\b|日本語/.test(name)) return 'ja';
	if (/\b(english|eng|en)\b|英語/.test(name)) return 'en';
	return 'und';
}

function best(tracks: readonly TrackChoice[], score: (t: TrackChoice) => number): number | null {
	const candidates = tracks.filter((t) => t.supported);
	return candidates.reduce<TrackChoice | null>((a, b) => !a || score(b) > score(a) ? b : a, null)?.number ?? null;
}

export function defaultAudio(tracks: readonly TrackChoice[], language = 'ja'): number | null {
	const preferred = trackLanguage({ language, name: '' });
	return best(tracks, (t) => {
		const name = words(t.name);
		const secondary = t.commentary || t.description || /\b(commentary|descriptive|audio description|described audio)\b/.test(name);
		return (trackLanguage(t) === preferred ? 100 : 0) - (secondary ? 200 : 0) + (t.isDefault ? 5 : 0) + (t.original ? 3 : 0);
	});
}

export function defaultSubtitles(tracks: readonly TrackChoice[]): number | null {
	return best(tracks.filter((t) => trackLanguage(t) === 'en'), (t) => {
		const name = words(t.name);
		const full = /\b(full|dialogue|dialog)\b/.test(name) && !/\b(no|non) dialogue\b/.test(name);
		const partial = t.isForced || (!full && (/\b(signs?|songs?|forced)\b/.test(name) || /\bs\s*[&+/]\s*s\b/i.test(t.name)));
		return (full ? 20 : 0) - (partial ? 100 : 0) + (t.isDefault ? 3 : 0) - (/\b(sdh|cc|hearing impaired)\b/.test(name) ? 1 : 0);
	});
}

/** Partial translations are never a source transcript, regardless of the language tag. */
export function isPartialSubtitle(track: Pick<TrackChoice, 'name' | 'isForced' | 'commentary' | 'description'>): boolean {
	const name = words(track.name ?? '');
	return !!(track.isForced || track.commentary || track.description ||
		/\b(signs?|songs?|forced|karaoke|lyrics?|typesetting|partial|foreign|op|ed|opening|ending|commentary|description)\b|\bs s\b|\b(?:no|non) dialogue\b/.test(name));
}

/** Conservative source defaults: plain language labels only, and no guessing between candidates. */
export function defaultNativeSubtitles(tracks: readonly TrackChoice[], language: 'ja' | 'fr'): number | null {
	const labels = language === 'ja' ? ['', 'ja', 'jpn', 'japanese', '日本語'] : ['', 'fr', 'fra', 'fre', 'french', 'français', 'francais'];
	const candidates = tracks.filter(t => t.supported && !isPartialSubtitle(t) && trackLanguage(t) === language && labels.includes(words(t.name ?? '')));
	return candidates.length === 1 ? candidates[0].number : null;
}

export function trackLabel(track: TrackChoice): string {
	const language = trackLanguage(track);
	return `${language === 'ja' ? 'Japanese' : language === 'en' ? 'English' : language === 'und' ? 'Unknown language' : language} · ${track.name || `Track ${track.number}`}${track.isForced ? ' · forced' : ''}`;
}
