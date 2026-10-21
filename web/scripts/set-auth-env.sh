#!/bin/sh
# Sets Convex Auth's env vars on the prod deployment: a fresh RS256 key pair (JWT_PRIVATE_KEY, JWKS) and SITE_URL.
# Run from learnsubs/web with prod credentials, as for any `npx convex env set --prod`: sh scripts/set-auth-env.sh
# Nothing secret is printed or kept. Run it once; running it again replaces the keys and signs everyone out.
set -eu
keys=$(mktemp -d)
trap 'rm -rf "$keys"' EXIT
node -e '
const { generateKeyPairSync } = require("crypto");
const { writeFileSync } = require("fs");
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
writeFileSync(process.argv[1] + "/private", privateKey.export({ type: "pkcs8", format: "pem" }).trimEnd().replace(/\n/g, " "));
writeFileSync(process.argv[1] + "/jwks", JSON.stringify({ keys: [{ use: "sig", ...publicKey.export({ format: "jwk" }) }] }));
' "$keys"
npx convex env set --prod JWT_PRIVATE_KEY -- "$(cat "$keys/private")"
npx convex env set --prod JWKS -- "$(cat "$keys/jwks")"
npx convex env set --prod SITE_URL https://learnsubs.dreamshrine.org
echo "Convex Auth env set on prod."
