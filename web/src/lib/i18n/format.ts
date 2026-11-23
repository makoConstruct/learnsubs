/** Messages in a subset of ICU MessageFormat, which the catalogues (messages/*.json) are written and translated in:
 * `{name}` an argument, as given (a number too: track numbers stay 9999); `{n, number}` a number in the locale's digits; `{n, plural, =0 {…} one {# file} other {…}}`
 * the form for the locale's plural rules (`#` is the number); `{x, select, a {…} other {…}}`. `other` is required in
 * plurals and selects. There is no quoting: messages don't contain `{`, `}` or `#` as text. */

type Node = string | { arg: string; type?: 'number' } | { arg: string; type: 'plural' | 'select'; options: Record<string, Node[]> };

const cache = new Map<string, Node[]>();

function parse(message: string): Node[] {
	const hit = cache.get(message);
	if (hit) return hit;
	let i = 0;
	const fail = (what: string): never => { throw new Error(`Bad message (${what} at ${i}): ${message}`); };
	const space = () => { while (/\s/.test(message[i] ?? '')) i++; };
	const word = () => {
		space();
		const m = /^[^\s,{}]+/.exec(message.slice(i));
		if (!m) fail('a name');
		i += m![0].length;
		space();
		return m![0];
	};
	const nodes = (inPlural: boolean, nested: boolean): Node[] => {
		const out: Node[] = [];
		let text = '';
		while (i < message.length) {
			const c = message[i];
			if (c === '}') { if (!nested) fail('an unmatched }'); break; }
			if (c === '{') {
				if (text) { out.push(text); text = ''; }
				i++;
				out.push(argument());
				continue;
			}
			if (c === '#' && inPlural) {
				if (text) { out.push(text); text = ''; }
				out.push({ arg: '#' });
				i++;
				continue;
			}
			text += c;
			i++;
		}
		if (nested && message[i] !== '}') fail('a missing }');
		if (text) out.push(text);
		return out;
	};
	const argument = (): Node => {
		const arg = word();
		if (message[i] === '}') { i++; return { arg }; }
		if (message[i] !== ',') fail('a , or }');
		i++;
		const type = word();
		if (type === 'number') {
			if (message[i] !== '}') fail('a }');
			i++;
			return { arg, type };
		}
		if (type !== 'plural' && type !== 'select') fail(`an argument type (${type})`);
		if (message[i] !== ',') fail('a ,');
		i++;
		const options: Record<string, Node[]> = {};
		space();
		while (message[i] !== '}') {
			if (i >= message.length) fail('a missing }');
			const key = word();
			if (message[i] !== '{') fail('a {');
			i++;
			options[key] = nodes(type === 'plural', true);
			i++;
			space();
		}
		i++;
		if (!options.other) fail('an `other` option');
		return { arg, type: type as 'plural' | 'select', options };
	};
	const result = nodes(false, false);
	cache.set(message, result);
	return result;
}

export type Params = Record<string, string | number>;

function render(nodes: Node[], params: Params, locale: string | readonly string[], count?: number): string {
	let out = '';
	for (const n of nodes) {
		if (typeof n === 'string') { out += n; continue; }
		if (n.arg === '#') { out += count === undefined ? '#' : new Intl.NumberFormat(locale).format(count); continue; }
		const value = params[n.arg];
		if (n.type === undefined) out += value === undefined ? `{${n.arg}}` : String(value); // as given: identifiers stay ungrouped
		else if (n.type === 'number') out += new Intl.NumberFormat(locale).format(Number(value));
		else if (n.type === 'plural') {
			const x = Number(value);
			const form = n.options[`=${x}`] ?? n.options[new Intl.PluralRules(locale).select(x)] ?? n.options.other;
			out += render(form, params, locale, x);
		} else if ('options' in n) out += render(n.options[String(value)] ?? n.options.other, params, locale, count);
	}
	return out;
}

/** `message` with `params` filled in, plural forms and numbers in `locale`'s ways: a locale, or a list of them, best first
 * (as Intl takes them). Throws if it is malformed. */
export function format(message: string, params: Params = {}, locale: string | readonly string[] = 'en') {
	return render(parse(message), params, locale);
}

/** The arguments `message` takes. A translation has to take the same ones. */
export function placeholders(message: string) {
	const names = new Set<string>();
	const walk = (nodes: Node[]) => {
		for (const n of nodes) {
			if (typeof n === 'string' || n.arg === '#') continue;
			names.add(n.arg);
			if ('options' in n) Object.values(n.options).forEach(walk);
		}
	};
	walk(parse(message));
	return names;
}
