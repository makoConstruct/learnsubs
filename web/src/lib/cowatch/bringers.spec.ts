import { describe, expect, it } from 'vitest';
import type { PeerRow } from './session.svelte';
import { bringerKey } from './bringers';

const peer = (id: string, control: boolean, relay?: true) => ({ _id: id as PeerRow['_id'], control, ...(relay && { relay }) });

describe('bringerKey', () => {
	it('is empty when nobody brings a relay', () => {
		expect(bringerKey([])).toBe('');
		expect(bringerKey([peer('a', true), peer('b', false)])).toBe('');
	});
	it('counts only controllers that bring one', () => {
		expect(bringerKey([peer('a', true, true), peer('b', false, true), peer('c', true)])).toBe('a');
	});
	it("doesn't depend on the peers' order", () => {
		expect(bringerKey([peer('b', true, true), peer('a', true, true)])).toBe(bringerKey([peer('a', true, true), peer('b', true, true)]));
	});
	it('changes when a controller starts or stops bringing, or a bringer leaves', () => {
		const before = bringerKey([peer('a', true, true), peer('b', true)]);
		expect(bringerKey([peer('a', true, true), peer('b', true, true)])).not.toBe(before);
		expect(bringerKey([peer('a', true), peer('b', true)])).not.toBe(before);
		expect(bringerKey([peer('b', true)])).not.toBe(before);
	});
});
