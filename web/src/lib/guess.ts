/** "The.Wind.Rises.2013.1080p.BluRay.mkv" → {title: "The Wind Rises", year: 2013} */
export function guessTitle(name: string) {
	const base = name.replace(/\.[A-Za-z0-9]+$/, '').replace(/[._]+/g, ' ');
	const m = base.match(/^(.*?)[\s([]*((?:19|20)\d\d)\b/);
	const title = (m ? m[1] : base.replace(/\b(1080p|720p|2160p|bluray|web-?dl|x26[45]|hevc)\b.*$/i, '')).trim();
	return { title: title || name, year: m ? +m[2] : undefined };
}
