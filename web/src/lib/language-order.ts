/** The order of the site's long language lists (design part 5): the viewer's own languages first, then a separator
 * (`<hr>` inside the `<select>`), then the rest, so that no list loses a language and a viewer needn't scroll through
 * 78 names to find theirs. */

/** `all` split into the viewer's own and the rest: `first` the items whose `code` is in `own`, in `own`'s order (items
 * of one code in `all`'s order), each once; `rest` the others in `all`'s order. A first group that would be empty or
 * hold every item is no group: `{ first: [], rest: [...all] }`, and the list shows no separator. An own code `all`
 * doesn't have is passed over. */
export function ownFirst<T>(all: readonly T[], own: readonly string[], code: (item: T) => string): { first: T[]; rest: T[] } {
	const first = [...new Set(own)].flatMap((c) => all.filter((item) => code(item) === c));
	if (!first.length || first.length === all.length) return { first: [], rest: [...all] };
	return { first, rest: all.filter((item) => !first.includes(item)) };
}

/** ownFirst with the own codes taken in the order each first appears in `all` rather than in `own`'s: the first group
 * is grouped by code, each code's items in `all`'s order ('zh', 'en', 'zh-TW' by language with own ['en', 'zh'] gives zh,
 * zh-TW, en). For a list ordered by name, whose own group says only which come first (the Get form's spoken list). */
export const ownFirstInOrder = <T>(all: readonly T[], own: readonly string[], code: (item: T) => string) =>
	ownFirst(all, all.map(code).filter((c) => own.includes(c)), code);
