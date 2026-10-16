/** The chat's cycling layout. New messages are written from the top down, over the oldest, so messages already on
 * screen never move: like a teletype that wraps back to the top when it reaches the bottom. */
export type Placed = { id: string; y: number; h: number };
export type Cycle = { placed: Placed[]; cursor: number };

/** Write a message of height `h` at the cursor, wrapping to the top if it doesn't fit, covering what it overlaps. */
export function place({ placed, cursor }: Cycle, id: string, h: number, height: number): Cycle {
	const y = cursor > 0 && cursor + h > height ? 0 : cursor;
	const kept = placed.filter((p) => p.y + p.h <= y || p.y >= y + h);
	return { placed: [...kept, { id, y, h }], cursor: y + h };
}

/** The layout of an ordinary chat log scrolled to the bottom (newest last), as a cycle whose next message wraps. */
export function fromTail(items: { id: string; h: number }[], height: number): Cycle {
	const placed: Placed[] = [];
	let y = height;
	for (let i = items.length - 1; i >= 0 && y > 0; i--) {
		y -= items[i].h;
		placed.unshift({ id: items[i].id, y, h: items[i].h });
	}
	return { placed, cursor: height };
}
