// The last things that happened in this tab, for problem reports: uncaught errors, errors pages showed (note), and
// a few landmarks (navigation, a job's status). Kept in memory only, and sent only with a report.
import { redactText } from './redact';

export type LogEntry = { t: number; kind: 'error' | 'rejection' | 'note' | 'nav'; text: string; n: number };

const SIZE = 50, TEXT = 500, STACK_LINES = 5;
const buffer: LogEntry[] = [];
const started = typeof performance === 'undefined' ? Date.now() : performance.timeOrigin;
const origin = () => (typeof location === 'undefined' ? '' : location.origin);

export function record(kind: LogEntry['kind'], text: string) {
	text = redactText(text, origin()).slice(0, TEXT);
	const last = buffer[buffer.length - 1];
	if (last && last.kind === kind && last.text === text) return void last.n++;
	buffer.push({ t: Math.round(Date.now() - started), kind, text, n: 1 });
	if (buffer.length > SIZE) buffer.shift();
}

/** What an error says: a server error's code (convex/errors.ts userError), else its name, message and where. */
export function describe(e: unknown): string {
	const data = (e as { data?: unknown } | null)?.data;
	if (data && typeof data === 'object' && typeof (data as { code?: unknown }).code === 'string')
		return `${(data as { code: string }).code} ${JSON.stringify((data as { params?: unknown }).params ?? {})}`;
	if (e instanceof Error) {
		const stack = e.stack?.split('\n').slice(1, 1 + STACK_LINES).map((l) => l.trim()).join(' | ');
		return `${e.name}: ${e.message}${stack ? ` @ ${stack}` : ''}`;
	}
	return typeof e === 'string' ? e : JSON.stringify(e) ?? String(e);
}

const aborted = (e: unknown) => (e as { name?: string } | null)?.name === 'AbortError';

/** An error a page caught and showed (or a landmark), as `where: what`. */
export function note(where: string, what: unknown) {
	if (!aborted(what)) record('note', `${where}: ${describe(what)}`);
}

export const entries = (): LogEntry[] => buffer.map((e) => ({ ...e }));

/** Records uncaught errors and rejections until the returned cleanup runs. */
export function install(target: Window = window) {
	const onError = (e: ErrorEvent) => record('error', e.error ? describe(e.error) : `${e.message} @ ${e.filename}:${e.lineno}:${e.colno}`);
	const onRejection = (e: PromiseRejectionEvent) => { if (!aborted(e.reason)) record('rejection', describe(e.reason)); };
	target.addEventListener('error', onError);
	target.addEventListener('unhandledrejection', onRejection);
	return () => { target.removeEventListener('error', onError); target.removeEventListener('unhandledrejection', onRejection); };
}

/** For tests. */
export const clear = () => void (buffer.length = 0);
