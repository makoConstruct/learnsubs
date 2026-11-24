import { expect, it } from 'vitest';
import { prepareSeriesFile } from './series-creation';
const series = { languages: ['ja'], seasons: [{ seasonNumber: 1, episodes: [{ entries: [{ minutes: 24 }] }] }] };
const media = { durationSeconds: 1380, audio: [{ language: 'jpn', seconds: 1380 }] };
it.each([
 ['S01E05-Covert Operations [DF40B67D].mkv', 1, 5],
 ['Unrelated.Title.S02E03.1080p.mkv', 2, 3],
 ['[Group] Unrelated title - 02v2 [1080p].mkv', 1, 2],
 ['Episode 7.mkv', 1, 7],
 ['02.mkv', 1, 2],
 ['Show 2x03.mkv', 2, 3],
 ['S00E01 Special.mkv', 0, 1],
 ['Show 2024 1080p.mkv', 1, undefined],
 ['Show S01E01E02.mkv', 1, undefined],
 ['Show S01E01 S01E02.mkv', 1, undefined],
 ['Show S01E01 - E02.mkv', 1, undefined],
 ['Show Episode 1-2.mkv', 1, undefined],
 // An episode named again, in words or in its own title, is still one episode.
 ['THE.GHOST.IN.THE.SHELL.S01E02.EPISODE.02.SUPER.SPARTAN.ii.JUNK.JUNGLE.i.1080p.AMZN.WEB-DL.DUAL.DDP2.0.H.265.MSubs-ToonsHub.mkv', 1, 2],
 ['Show S02E05 Episode 5.mkv', 2, 5],
 ['Show 2x05 - E05.mkv', 2, 5],
 ['Show S01E05 Episode 06.mkv', 1, undefined],
 ['Show S01E02 S02E02.mkv', 1, undefined]
])('uses %s only for numbering within the chosen library series', (filename, seasonNumber, episodeNumber) => {
 expect(prepareSeriesFile(series, { ...media, filename })).toMatchObject({ seasonNumber, episodeNumber });
});
it('does not guess a season from a multi-season archive or treat specials as the sole regular season', () => {
 const more = { ...series, seasons: [...series.seasons, { seasonNumber: 2, episodes: [] }] };
 expect(prepareSeriesFile(more, { ...media, filename: 'Show - 02.mkv' }).seasonNumber).toBeUndefined();
 expect(prepareSeriesFile({ ...series, seasons: [{ seasonNumber: 0, episodes: [] }] }, { ...media, filename: '02.mkv' }).seasonNumber).toBeUndefined();
});
it('uses actual video and audio data before permitting series preselection', () => {
 expect(prepareSeriesFile(series, { ...media, filename: 'S01E02.mkv' })).toMatchObject({ warnings: [], blocking: undefined });
 expect(prepareSeriesFile(series, { ...media, filename: 'S01E02.mkv', durationSeconds: undefined }).blocking).toBeTruthy();
 expect(prepareSeriesFile(series, { ...media, filename: 'S01E02.mkv', audio: [] }).blocking).toBeTruthy();
 expect(prepareSeriesFile(series, { ...media, filename: 'S01E02.mkv', durationSeconds: 7200 }).warnings).not.toEqual([]);
 expect(prepareSeriesFile(series, { ...media, filename: 'S01E02.mkv', audio: [{ language: 'und', seconds: 1380 }] }).warnings).not.toEqual([]);
});
it('checks special runtimes against specials rather than ordinary episodes', () => {
 expect(prepareSeriesFile(series, { ...media, filename: 'S00E01.mkv', durationSeconds: 5400 }).warnings).toEqual([]);
});
it('names the spoken languages in its audio warning as the languages a film\'s speech is in: Mandarin, not Chinese', () => {
 const [warning] = prepareSeriesFile(series, { ...media, filename: 'S01E02.mkv', audio: [{ language: 'und', seconds: 1380 }] }).warnings;
 expect(warning).toContain('Mandarin');
 expect(warning).not.toMatch(/Chinese/);
});
