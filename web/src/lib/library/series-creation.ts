/** The series is already chosen; filenames supply numbering, never a replacement identity. */
import { SPOKEN, isSpoken, languageList, normalizeLanguage } from '../languages';
export interface SeriesForCreation {
 seasons: { seasonNumber: number; episodes: { entries: { minutes: number }[] }[] }[];
}
interface FileEvidence {
 filename: string; durationSeconds?: number;
 audio: { language: string; seconds: number }[];
}
function episodeNumbers(filename: string): { seasonNumber?: number; episodeNumber?: number } {
 const name = filename.replace(/\.[a-z0-9]+$/i, '').replace(/[._]/g, ' ').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
 // Multi-episode files require an explicit choice; never silently take the first number.
 if (/\bs\d+e\d+(?:[-+]?e\d+|-\d+)|\b\d+x\d+(?:[-+]?x\d+|-\d+)/i.test(name)) return {};
 const markers = name.match(/\b(?:s\d+\s*e|\d+x|episode\s*|ep\s*|e)\d+/gi) ?? [];
 if (markers.length > 1 || /\b(?:s\d+\s*e|\d+x|episode\s*|ep\s*|e)\d+\s*[-+]\s*\d+/i.test(name)) return {};
 const structured = /(?:^|\s)s(\d{1,2})\s*e(\d{1,3})(?:v\d+)?(?=[\s-]|$)/i.exec(name)
  ?? /(?:^|\s)(\d{1,2})x(\d{1,3})(?:v\d+)?(?=[\s-]|$)/i.exec(name);
 if (structured) return { seasonNumber: Number(structured[1]), episodeNumber: Number(structured[2]) };
 const episode = /(?:^|\s)(?:episode\s*|ep\s*|e)(\d{1,3})(?:v\d+)?(?=[\s-]|$)/i.exec(name)
  ?? /\s-\s*(\d{1,3})(?:v\d+)?(?=\s|$)/i.exec(name)
  ?? /^\s*(\d{1,3})\s*$/.exec(name);
 return episode ? { episodeNumber: Number(episode[1]) } : {};
}
export function prepareSeriesFile(series: SeriesForCreation, file: FileEvidence) {
 const parsed = episodeNumbers(file.filename);
 const regular = [...new Set(series.seasons.map(s => s.seasonNumber).filter(n => n > 0))];
 const seasonNumber = parsed.seasonNumber ?? (regular.length === 1 ? regular[0] : undefined);
 const warnings: string[] = [];
 let blocking: string | undefined;
 if (!file.durationSeconds || !Number.isFinite(file.durationSeconds) || file.durationSeconds <= 0) blocking = 'This file does not contain readable video. Choose another file.';
 else if (!file.audio.some(t => Number.isFinite(t.seconds) && t.seconds > 0)) blocking = 'This browser cannot read an audio track in this file. Choose another file.';
 else {
  const referenceSeasons = series.seasons.filter(s => seasonNumber === 0 ? s.seasonNumber === 0 : seasonNumber === undefined ? s.seasonNumber > 0 : s.seasonNumber === seasonNumber);
  const runtimes = referenceSeasons.flatMap(s => s.episodes.flatMap(e => e.entries.map(e => e.minutes * 60))).filter(n => Number.isFinite(n) && n > 0);
  if (runtimes.length && !runtimes.some(n => Math.abs(n - file.durationSeconds!) <= Math.max(300, n * .25))) warnings.push('The video runtime differs substantially from the available episodes in this season. Check that this is the intended episode.');
  if (!file.audio.some(t => isSpoken(normalizeLanguage(t.language)))) warnings.push(`No audio track says it is in ${languageList(SPOKEN, 'disjunction')}. Check the spoken language and audio selection.`);
 }
 return { seasonNumber, episodeNumber: parsed.episodeNumber, warnings, blocking };
}
