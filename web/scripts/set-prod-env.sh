#!/bin/sh
# Sets the prod Convex deployment's env vars that come from ../env or are made once here, and checks them:
#   SITE_URL                          the site, where sign-in links and Stripe's Checkout come back to
#   JWT_PRIVATE_KEY, JWKS             Convex Auth's key pair, made only when prod has none (a new pair signs everyone out)
#   STRIPE_KEY, STRIPE_PRODUCT_ID     card payments (convex/stripe.ts), from ../env
#   STRIPE_WEBHOOK_SECRET             made with Stripe's webhook endpoint for the deployment, only when prod has none
# From learnsubs/web, in any shell, logged in to Convex (npx convex login): sh scripts/set-prod-env.sh
# It reads the Stripe values from ../env, sets them with your own login (../env's CONVEX_DEPLOY_KEY can deploy but not
# write env, so it's dropped), refuses an empty value, and is safe
# to run again: what's made once is left alone, and what comes from ../env is set as it is there. Nothing secret is
# printed or kept.
set -eu
cd "$(dirname "$0")/.."
[ -f ../env ] || { echo "No ../env." >&2; exit 1; }
set -a; . ../env; set +a
unset CONVEX_DEPLOY_KEY
SITE=https://learnsubs.dreamshrine.org HOOK=https://usable-guineapig-437.convex.site/stripe

convex() { sub=$1; shift; npx --no-install convex env "$sub" --prod "$@"; }
has() { [ -n "$(convex get "$1" 2>/dev/null || true)" ]; }
put() { # name value: set, refusing an empty value; Convex's own error is shown when it refuses
	[ -n "$2" ] || { echo "$1 would be empty: is it in ../env?" >&2; exit 1; }
	convex set "$1" -- "$2" >/dev/null || { echo "Couldn't set $1 (Convex's error is above)." >&2; exit 1; }
	echo "set $1"
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

put SITE_URL "$SITE"

if has JWT_PRIVATE_KEY && has JWKS; then echo "kept JWT_PRIVATE_KEY, JWKS"; else
	node -e '
const { generateKeyPairSync } = require("crypto");
const { writeFileSync } = require("fs");
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
writeFileSync(process.argv[1] + "/private", privateKey.export({ type: "pkcs8", format: "pem" }).trimEnd().replace(/\n/g, " "));
writeFileSync(process.argv[1] + "/jwks", JSON.stringify({ keys: [{ use: "sig", ...publicKey.export({ format: "jwk" }) }] }));
' "$tmp"
	put JWT_PRIVATE_KEY "$(cat "$tmp/private")"
	put JWKS "$(cat "$tmp/jwks")"
fi

put STRIPE_KEY "${STRIPE_KEY:-}"
put STRIPE_PRODUCT_ID "${STRIPE_PRODUCT_ID:-}"

# Stripe shows an endpoint's secret only when it's made: one whose secret prod lacks is replaced.
HOOK=$HOOK HAVE=$(has STRIPE_WEBHOOK_SECRET && echo yes || true) node -e '
const { writeFileSync } = require("fs");
const api = async (path, method = "GET", body) => {
	const res = await fetch(`https://api.stripe.com/v1/${path}`, { method, body,
		headers: { authorization: `Bearer ${process.env.STRIPE_KEY}`, ...(body && { "content-type": "application/x-www-form-urlencoded" }) } });
	const json = await res.json();
	if (!res.ok) throw new Error(`Stripe, ${method} ${path}: ${json.error?.message}`);
	return json;
};
(async () => {
	const ours = (await api("webhook_endpoints?limit=100")).data.filter((e) => e.url === process.env.HOOK);
	if (ours.length && process.env.HAVE) return console.log("kept STRIPE_WEBHOOK_SECRET (its endpoint is there)");
	for (const e of ours) await api(`webhook_endpoints/${e.id}`, "DELETE");
	const made = await api("webhook_endpoints", "POST", new URLSearchParams({ url: process.env.HOOK, "enabled_events[]": "payment_intent.succeeded" }));
	writeFileSync(process.argv[1] + "/hook", made.secret);
})().catch((e) => { console.error(e.message); process.exit(1); });
' "$tmp"
[ ! -s "$tmp/hook" ] || put STRIPE_WEBHOOK_SECRET "$(cat "$tmp/hook")"

echo "Prod env is set."
