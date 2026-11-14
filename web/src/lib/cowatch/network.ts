import type { CardSelf } from './cards';
import type { Key } from './room/wire';
import type { Film, PeerRow, Room } from './session.svelte';
import type { Index } from './head';
import type { Range } from './meta';
import type { Telemetry } from './telemetry';
import type { How } from './dialler';
import type { Diagnostic, Failure, Mapping, Reach, Signal } from './webrtc';

// A session (session.svelte.ts) gets each film it puts on through a network (mesh-network.svelte.ts).
// The session keeps everything else: room, chat, clock, control, film loading and the player.

/** The current film's transport, as the session shows it: none (no film, or this peer is its source), connecting,
 * connected, unreachable. */
export type LinkState = 'none' | 'connecting' | 'connected' | 'unreachable';
type Bytes = Uint8Array<ArrayBuffer>;

/** What the session needs of a film's swarm. Resource 0 is the meta, 1 the video (META, VIDEO). */
export interface FilmSwarm {
	readonly film: string;
	readonly welcome: { sizes: [number, number]; video: { type: string } } | null;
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
	/** Bytes from `start` up to `end` (inclusive) or the end of their piece: the video's reads (stream.ts). `first`: the
	 * first read of a request. */
	read(r: number, start: number, end: number, first: boolean, given?: AbortSignal): Promise<Bytes>;
	onSignal(from: string, s: Signal, seq?: number, convex?: boolean): Promise<void>;
	/** Its neighbours now, by peer. */
	readonly neighbours: ReadonlyMap<string, unknown>;
	/** A signed room signal to a neighbour over its film link (room/links.ts mendOver); false if it has none. */
	carry(to: string, data: string): boolean;
	/** Where the video is, in seconds, whether it buffers to start, and whether it is starved (waits for data while it
	 * should play); and the film's duration. */
	playhead(seconds: number, buffering: boolean, starved: boolean): void;
	duration(seconds: number): void;
	/** The film's index from its meta, or null (head.ts), and where a Matroska film's Cues are, or null. */
	index(index: Index | null, cues: Range | null): void;
	/** Whether the video may make its first seek: it holds what that reads besides where it lands, a Matroska film's Cues. */
	holdsCues(): boolean;
	/** Whether this peer has the film's `span` seconds from `from`. */
	covers(from: number, span: number): boolean;
	/** Whether this peer has the film's bytes around the keyframe at or before `seconds` already, and bytes [start, end)
	 * if it has them all, else null: for a picture of the film where it isn't playing (render/scrub-preview.ts), which
	 * asks nobody for anything. */
	holdsAt(seconds: number): boolean;
	held(start: number, end: number): Promise<Bytes | null>;
	/** The piece the video needs at `from`, as this peer has it: for the log of a stuck video. */
	pieceAt(from: number): unknown;
	/** Seconds until this peer could play from `pos` to the end without running out: 0 once it can, Infinity never
	 * (without disk), null while it can't tell. */
	wait(pos: number, duration: number, speed: number): number | null;
}

/** The session, as a film's network sees it. */
export interface Host {
	readonly room: Room | null;
	readonly film: Film | null;
	readonly me: Key | null;
	/** This peer's row in the room. */
	readonly mine: PeerRow | undefined;
	readonly isSource: boolean;
	/** This peer's NAT mapping and the address families it reaches the internet in, from its STUN probe. */
	readonly mapping: Mapping;
	readonly reach: Reach | undefined;
	link: LinkState;
	connectionFailure: Failure | null;
	/** What this peer's status says of it: the film it's on, and whether it can reach anyone there. */
	describe(change: { film?: string; unreachable?: boolean }): void;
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
	close(): void;
}

/** What a film's source sends: the meta, and the file. */
export type Source = { meta: Bytes; file: File };
/** How a network sends a film's signal to peer `to`: over the room's links if there's a way; else, for a peer's way
 * into the film (`how.join`) only, through Convex; it rejects when it has no way it may use (session.svelte.ts). */
export type SignalFn = (to: string, s: Signal, how: How) => Promise<unknown>;
