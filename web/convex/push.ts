import { internalAction } from './_generated/server';
import { internal } from './_generated/api';
import { v } from 'convex/values';
import { sendPush } from './webpush';

/** Web Push to every subscribed console browser. Subscriptions the push service says are gone are dropped. */
export const send = internalAction({
	args: { title: v.string(), body: v.string(), url: v.optional(v.string()), tag: v.optional(v.string()) },
	handler: async (ctx, msg) => {
		const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = process.env;
		if (!publicKey || !privateKey) return console.warn('VAPID keys are not set; no push sent');
		const vapid = { publicKey, privateKey, subject: subject ?? 'https://learnsubs.dreamshrine.org' };
		const subs = await ctx.runQuery(internal.settings._subs, {});
		await Promise.all(
			subs.map(async (s) => {
				const status = await sendPush(s, JSON.stringify(msg), vapid).catch((e) => (console.error('push failed', e), 0));
				if (status === 404 || status === 410) await ctx.runMutation(internal.settings._dropSub, { endpoint: s.endpoint });
				else if (status >= 300) console.error('push refused', status);
			})
		);
	}
});
