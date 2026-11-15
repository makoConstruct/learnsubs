// The Get page's track defaults for the learnsub debugger (learnsubs/debug/inputs.py): reads {audio, text, native,
// learning, lang?} as JSON on stdin and prints chooseTracks' TrackDecisions, with the site's spoken languages.
//   node --import tsx scripts/choose-tracks.ts < tracks.json
import { registerHooks } from 'node:module';
import type { AudioChoice, TrackChoice } from '../src/lib/render/track-choice';

// track-choice.ts imports the site's i18n for its labels, which only Vite can load; the choice itself doesn't use it.
registerHooks({
	resolve: (specifier, context, next) => /\/i18n\/index\.svelte$/.test(specifier)
		? { url: 'data:text/javascript,export const t = (key) => key;', shortCircuit: true }
		: next(specifier, context),
});
const { chooseTracks } = await import('../src/lib/render/track-choice');
const { SPOKEN } = await import('../src/lib/languages');

type Input = { audio: AudioChoice[]; text: TrackChoice[]; native: string; learning: string | null; lang?: string | null };
const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
const { audio, text, native, learning, lang }: Input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const decisions = chooseTracks({ audio, text, spoken: SPOKEN, native, learning, ...(lang !== undefined ? { lang } : {}) });
process.stdout.write(JSON.stringify(decisions) + '\n');
