// The Get page's track defaults for the learnsub debugger (learnsubs/debug/inputs.py): reads {audio, text, native,
// learning, lang?, originals?, stated?, madeIn?, texts?} as JSON on stdin and prints chooseTracks' TrackDecisions, with
// the site's spoken languages. `texts` maps a text track's number to its subtitles' text: each is read as the Get page
// reads a file's tracks (withTextTraits), so a track whose text decides its language (Chinese or Cantonese) is chosen
// by its text; a track not in it is chosen by its tag and name.
//   node --import tsx scripts/choose-tracks.ts < tracks.json
import { SPOKEN } from '../src/lib/languages';
import { chooseTracks, type AudioChoice, type TrackChoice } from '../src/lib/render/track-choice';
import { withTextTraits } from '../src/lib/subs/text-language';

type Input = {
	audio: AudioChoice[]; text: TrackChoice[]; native: string; learning: string | null; lang?: string | null;
	originals?: string[]; stated?: string[]; madeIn?: string[]; texts?: Record<string, string>;
};
const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
const { audio, text, native, learning, lang, originals, stated, madeIn, texts }: Input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const read = withTextTraits(text, new Map(Object.entries(texts ?? {}).map(([number, t]) => [Number(number), t])));
const decisions = chooseTracks({ audio, text: read, spoken: SPOKEN, native, learning, ...(lang !== undefined ? { lang } : {}),
	...(originals ? { originals } : {}), ...(stated ? { stated } : {}), ...(madeIn ? { madeIn } : {}) });
process.stdout.write(JSON.stringify(decisions) + '\n');
