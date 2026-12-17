/** A film we host ourselves, for a visitor to watch at once (/samples): an archive entry played from our copy, opened with
 * the key it was sealed with. The keys are public on purpose: these films are in the public domain. */
export type Sample = {
	slug: string;
	/** the archive entry, made from the file `key` and `video` come from */
	entry: number;
	/** its title as the entry has it, and its year: shown until the entry has come, or if it can't */
	title: string;
	year: number;
	/** that file's key (fingerprint.ts fileKey): the entry's family key */
	key: string;
	/** our copy, served by the site's Worker from R2 (src/worker.ts): the same film, remuxed or re-encoded to play in a
	 * browser, on the same timeline, its audio the entry's track */
	video: string;
	still: string;
	/** where the film starts (a /watch ?t=), past what nobody would wait through */
	start?: string;
	/** what it's spoken in, and the languages the entry has translations in */
	lang: string;
	translations: readonly string[];
	/** its catalogue key */
	synopsis: string;
};

export const SAMPLES: readonly Sample[] = [
	{
		slug: 'charade', entry: 58, title: 'Charade', year: 1963, key: '15e518d05c5712cb5d3387ed7cf238f43dc05dc5747509155902823837b83f00',
		video: '/media/samples/charade.mp4', still: '/samples/charade.jpg', start: '3m21s', lang: 'en', translations: ['zh', 'ru'],
		synopsis: 'site.samples.charade.synopsis'
	},
	{
		slug: 'spring-in-a-small-town', entry: 59, title: '小城之春', year: 1948, key: '7a21c9c1c1cf631e2a017706b71f1bc29ab141100599d9dd6dea42bf1c745375',
		video: '/media/samples/spring-in-a-small-town.mp4', still: '/samples/spring-in-a-small-town.jpg', lang: 'zh', translations: ['en'],
		synopsis: 'site.samples.spring.synopsis'
	},
	{
		slug: 'tange-sazen', entry: 9, title: '丹下左膳余話 百萬両の壺', year: 1935, key: 'c3c13484e8d6c77b256a6ee8e213b747c867b16076fe8100971344e4702ae6e0',
		video: '/media/samples/tange-sazen.mp4', still: '/samples/tange-sazen.jpg', lang: 'ja', translations: ['en'],
		synopsis: 'site.samples.tange.synopsis'
	}
];

export const sampleBySlug = (slug: string | null) => SAMPLES.find((s) => s.slug === slug) ?? null;

/** The /watch link that plays a sample, from where it starts. */
export const sampleHref = (s: Sample) => `/watch?sample=${s.slug}${s.start ? `&t=${s.start}` : ''}`;

/** Whether a sample suits the viewer: in the language they're learning and translated into theirs; with none set, any not
 * in their own language that is translated into it. */
export const suits = (s: Sample, native: string, learning: string | null) =>
	s.translations.includes(native) && (learning ? s.lang === learning : s.lang !== native);
