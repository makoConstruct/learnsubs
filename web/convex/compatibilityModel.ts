import { v } from 'convex/values';

const stream = v.object({ start: v.number(), end: v.number() });
export const mediaProfile = v.object({ version: v.literal(1), video: stream,
	audio: v.object({ start: v.number(), end: v.number(), track: v.number(), language: v.string() }) });
export const audioReference = v.object({ version: v.literal(1), windows: v.array(v.object({ start: v.number(), duration: v.number(), hashes: v.array(v.number()) })) });
export const privateMediaFields = { profile: mediaProfile, reference: audioReference, wrappedKey: v.string(), context: v.string() };
