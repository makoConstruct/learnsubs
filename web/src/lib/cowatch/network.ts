import type { ConvexClient } from 'convex/browser';
import type { Id } from '../../../convex/_generated/dataModel';
import type { CardSelf } from './cards';
import type { Film, PeerRow, Room } from './session.svelte';
import type { Index } from './head';
import type { Telemetry } from './telemetry';
import type { Diagnostic, Failure, Mapping, Reach, Signal } from './webrtc';

// A session (session.svelte.ts) gets each film it puts on through one of two networks, as its room's mode says: the
// tree's (tree/network.ts, "Watch together") or the mesh's (mesh-network.svelte.ts, "Watch together (P2P mesh)").
// The session keeps everything else: room, chat, clock, control, film loading and the player.

/** The current film's transport, as the session shows it: none (no film, or this peer is its source), connecting,
 * connected, unreachable. */
export type LinkState = 'none' | 'connecting' | 'connected' | 'unreachable';
type Bytes = Uint8Array<ArrayBuffer>;

/** What the session needs of a film's swarm, in either mode. Resource 0 is the meta, 1 the video (META, VIDEO). */
export interface FilmSwarm {
	readonly film: string;
	readonly welcome: { sizes: [number, number]; video: { type: string; name: string } } | null;
	readonly diagnostics: Map<string, Diagnostic>;
	ondiagnostic: (d: Diagnostic, remote: string) => void;
	/** Who this peer is to the cards it writes and takes (cards.ts); none written while null. */
	self: CardSelf | null;
	/** The peers it is linked to, as its links show them (telemetry.ts); `measure`: measure their paths again. */
	telemetry(measure?: boolean): Telemetry;
	/** Pieces of a resource. */
	count(r: number): number;
	/** A piece; `extraCritical`: something waits for it. */
	piece(r: number, i: number, extraCritical?: boolean): Promise<Bytes>;
	/** Bytes from `start` up to `end` (inclusive) or the end of their piece: the video's reads (stream.ts). */
	read(r: number, start: number, end: number): Promise<Bytes>;
	onSignal(from: string, s: Signal): Promise<void>;
	/** Where the video is, in seconds, whether it buffers to start, and whether it is starved (waits for data while it
	 * should play); and the film's duration. */
	playhead(seconds: number, buffering: boolean, starved: boolean): void;
	duration(seconds: number): void;
	/** The film's index from its meta, or null (head.ts). */
	index(index: Index | null): void;
	/** Whether this peer has the film's `span` seconds from `from`. */
	covers(from: number, span: number): boolean;
	/** The piece the video needs at `from`, as this peer has it: for the log of a stuck video. */
	pieceAt(from: number): unknown;
	/** Seconds until this peer could play from `pos` to the end without running out: 0 once it can, Infinity never
	 * (without disk), null while it can't tell. */
	wait(pos: number, duration: number, speed: number): number | null;
}

/** The session, as a film's network sees it. */
export interface Host {
	readonly client: ConvexClient;
	readonly room: Room | null;
	readonly film: Film | null;
	readonly me: Id<'cowatchPeers'> | null;
	/** This peer's row in the room. */
	readonly mine: PeerRow | undefined;
	readonly isSource: boolean;
	/** This peer's NAT mapping and the address families it reaches the internet in, from its STUN probe. */
	readonly mapping: Mapping;
	readonly reach: Reach | undefined;
	link: LinkState;
	connectionFailure: Failure | null;
	auth(): { peer: Id<'cowatchPeers'>; secret: string };
	/** The film can come (or is here whole): show it connected, and load its details and stream. */
	connected(): void;
}

/** The session as a swarm's cards see it, read live: its peer, whether the room has a peer, and its probe. */
export function cardSelf(host: Host): CardSelf {
	return {
		me: host.me!,
		member: (id) => !!host.room?.peers.some((p) => p._id === id),
		about: () => ({ mapping: host.mapping, ...(host.reach && { ip: host.reach }) })
	};
}

/** How one film reaches this peer and what this peer tells the room about it: made when the film is put on (or this
 * peer comes to it), closed when it goes. */
export interface Network {
	readonly swarm: FilmSwarm;
	/** The room changed, with this film still on. */
	update(): void;
	/** After each heartbeat. */
	beat(): void;
	/** Try connecting again after being unreachable: this network's part of Session.retry. */
	retry(): Promise<void>;
	/** Nobody here has the whole film for others to get it from. */
	readonly sourceAway: boolean;
	/** How much of the film peer `p` has, from 0 to 1, as far as this peer knows. */
	progress(p: PeerRow): number | undefined;
	/** How much of what's left of the film from its playhead peer `p` has, from 0 to 1, as far as this peer knows. */
	ahead(p: PeerRow): number | undefined;
	/** Whether others can get the whole film from peer `p`: a full seed. */
	seed(p: PeerRow): boolean;
	/** The peer `p` gets the film from, where the room knows it (a tree's parent). */
	parent(p: PeerRow): string | undefined;
	close(): void;
}

/** What a film's source sends: the meta, and the file. */
export type Source = { meta: Bytes; file: File };
/** How a network sends a signal to peer `to` through Convex. */
export type SignalFn = (to: string, s: Signal) => Promise<unknown>;
