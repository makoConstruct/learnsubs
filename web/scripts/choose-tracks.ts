// The Get page's track defaults for the learnsub debugger (learnsubs/debug/inputs.py): reads {audio, text, native,
// learning, lang?, originals?} as JSON on stdin and prints chooseTracks' TrackDecisions, with the site's spoken languages.
//   node --import tsx scripts/choose-tracks.ts < tracks.json
import { SPOKEN } from '../src/lib/languages';
import { chooseTracks, type AudioChoice, type TrackChoice } from '../src/lib/render/track-choice';

type Input = {
	audio: AudioChoice[]; text: TrackChoice[]; native: string; learning: string | null; lang?: string | null;
	originals?: string[];
};
const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
const { audio, text, native, learning, lang, originals }: Input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const decisions = chooseTracks({ audio, text, spoken: SPOKEN, native, learning, ...(lang !== undefined ? { lang } : {}),
	...(originals ? { originals } : {}) });
process.stdout.write(JSON.stringify(decisions) + '\n');
