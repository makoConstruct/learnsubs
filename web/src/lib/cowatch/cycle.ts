/** The chat's cycling layout. New messages are written from the top down, over the oldest, so messages already on
 * screen never move: like a teletype that wraps back to the top when it reaches the bottom. */
export type Placed = { id: string; y: number; h: number; clip?: number }; // clip: how much of its top is covered
export type Cycle = { placed: Placed[]; cursor: number };

/** Write a message of height `h` at the cursor, wrapping to the top if it doesn't fit, covering what it overlaps and
 * the `gap` below it (under the cursor). What's covered entirely goes; what reaches below that is cut off above it. */
export function place({ placed, cursor }: Cycle, id: string, h: number, height: number, gap = 0): Cycle {
	const y = cursor > 0 && cursor + h > height ? 0 : cursor;
	const end = y + h + gap;
	const kept = placed.flatMap((p) =>
		p.y + p.h <= y || p.y >= end ? [p] : p.y + p.h <= end ? [] : [{ ...p, clip: Math.max(p.clip ?? 0, end - p.y) }]);
	return { placed: [...kept, { id, y, h }], cursor: y + h };
}

/** The layout of an ordinary chat log scrolled to the bottom (newest last), as a cycle. If everything fits it sits at
 * the top, with the cursor after it; otherwise it fills the view from the bottom up and the next message wraps. */
export function fromTail(items: { id: string; h: number }[], height: number): Cycle {
	const total = items.reduce((s, it) => s + it.h, 0);
	if (total <= height) {
		let y = 0;
		return { placed: items.map((it) => ({ id: it.id, y: (y += it.h) - it.h, h: it.h })), cursor: total };
	}
	const placed: Placed[] = [];
	let y = height;
	for (let i = items.length - 1; i >= 0 && y > 0; i--) {
		y -= items[i].h;
		placed.unshift({ id: items[i].id, y, h: items[i].h });
	}
	return { placed, cursor: height };
}

/** The same cycle in a view of a new height, if what's on screen can stay where it is: it must all still fit, at the
 * heights it was placed at. Otherwise undefined, and the view should be laid out afresh. */
export function refit(c: Cycle, heights: Map<string, number>, height: number): Cycle | undefined {
	if (c.placed.every((p) => heights.get(p.id) === p.h && p.y + p.h <= height)) return c;
}
