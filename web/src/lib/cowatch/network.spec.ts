import { describe, expect, it } from 'vitest';
import { cardSelf, type Host } from './network';
import type { Mapping, Reach } from './webrtc';

describe('cardSelf', () => {
	it('reads the room and the probe live, called unbound as the swarms call it', () => {
		const host = { me: 'a', room: { peers: [{ _id: 'a' }] } as { peers: { _id: string }[] } | null, mapping: 'unknown' as Mapping, reach: undefined as Reach | undefined };
		const { me, member, about } = cardSelf(host as unknown as Host);
		expect(me).toBe('a');
		expect(member('b')).toBe(false);
		expect(about()).toEqual({ mapping: 'unknown' });
		host.room = { peers: [{ _id: 'a' }, { _id: 'b' }] };
		host.mapping = 'stable';
		host.reach = 'v4+v6';
		expect(member('b')).toBe(true);
		expect(about()).toEqual({ mapping: 'stable', ip: 'v4+v6' });
		host.room = null;
		expect(member('a')).toBe(false);
	});
});
