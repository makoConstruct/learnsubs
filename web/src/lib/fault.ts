/** A fault whoever is using the site can't act on: a stable code, in no language, for diagnostics and problem reports.
 * Nobody translates these. What the viewer reads is a sentence the site already has for where it happened (errors.ts
 * errorText: the general one, with the code after it; watching together, the failed stage's own paragraph). */
export class Fault extends Error {
	constructor(readonly code: string) { super(code); this.name = 'Fault'; }
}
