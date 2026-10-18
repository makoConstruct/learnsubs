// Shared with cowatching: decoder restoration is not a user's room-control action.
const recovering = new WeakMap<HTMLMediaElement, object>();

export const isMediaRecovering = (video: HTMLMediaElement): boolean => recovering.has(video);

export function beginMediaRecovery(video: HTMLMediaElement): () => void {
	const owner = {};
	recovering.set(video, owner);
	return () => { if (recovering.get(video) === owner) recovering.delete(video); };
}
