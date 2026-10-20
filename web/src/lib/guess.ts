// Filename hints only: the visitor still confirms the provider's film or episode.
const technical = /\b(?:\d{3,4}[pi]|bluray|blu-ray|b[dr]rip|web[- ]?(?:dl|rip)|[xh][ .-]?26[45]|hevc|av1|aac|flac|dts|10[- ]?bit)\b/i;

export function guessTitle(name: string) {
	const base = name.replace(/\.[A-Za-z0-9]+$/, '');
	const guess = guessTitleText(base);
	return { ...guess, title: guess.title || base || name, found: !!guess.title && !placeholder.test(guess.title) };
}
// Camera, recorder and download names say nothing about the work.
const placeholder = /^(?:[a-z]{0,5}\s*\d{6,}[\d\s]*|video|clip|output|untitled|download|new video|recording)$/i;

/** The title in a filename without its extension, or in a container's title tag; empty when none is left. */
export function guessTitleText(base: string) {
	let title = base
		// Keep decimal titles such as Evangelion 1.11; other dots are separators.
		.replace(/_|(?<!\d)\.|\.(?!\d{1,2}(?!\d))/g, ' ')
		// Remove complete technical blocks before cutting bare release suffixes.
		.replace(/\[[^\]]*\]|\([^)]*\)/g, (block) => technical.test(block) || /^\[[a-f0-9]{8}\]$/i.test(block) ? ' ' : block)
		.trim();
	const suffix = title.search(technical);
	if (suffix >= 0) title = title.slice(0, suffix);
	// Strip release groups only when another title follows. Bracketed titles
	// followed by episode/year information (e.g. [REC] 2007) must survive.
	for (;;) {
		const group = title.match(/^\[[^\]]+\]\s*(.+)$/);
		if (!group) break;
		const rest = group[1].trim();
		const onlyYear = /^(?:(?:19|20)\d{2}|\((?:19|20)\d{2}\)|\[(?:19|20)\d{2}\])$/.test(rest);
		if (!rest || onlyYear || /^(?:-\s*\d|s\d{1,2}\s*e\d|\d{1,2}x\d)/i.test(rest)) break;
		title = rest;
	}
	// Explicit episode markers also delimit episode names, which are not part of
	// the series search. Do not infer episodes from ordinary trailing title numbers.
	const episode = title.match(/\s+(?:s(\d{1,2})\s*e(\d{1,3})|(\d{1,2})x(\d{1,3})|-\s*(\d{1,3}))(?:v\d+)?(?=\s|$)/i);
	const kind: 'movie' | 'series' = episode ? 'series' : 'movie';
	const seasonHint = episode?.[1] ?? episode?.[3], episodeHint = episode?.[2] ?? episode?.[4] ?? episode?.[5];
	const seasonNumber = seasonHint === undefined ? undefined : Number(seasonHint);
	const episodeNumber = episodeHint === undefined ? undefined : Number(episodeHint);
	if (episode) title = title.slice(0, episode.index);
	let year: number | undefined;
	for (const match of title.matchAll(/(?:\s+|\s*[([])((?:19|20)\d{2})(?=[)\]]?(?:\s|$))/g)) {
		// A leading numeric title is not a year, nor is a distant future number.
		if (title.slice(0, match.index).trim() && +match[1] <= new Date().getFullYear() + 1) {
			year = +match[1]; title = title.slice(0, match.index); break;
		}
	}
	title = title.replace(/[\s.[(\-]+$/, '').replace(/\s+/g, ' ').trim();
	return { title, year, kind, seasonNumber, episodeNumber };
}
