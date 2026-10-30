# Identity design

An identity can be local (verified with a local securely randomly generated secret key, identified with a public key) or custodial (recoverable with email or something else). Local accounts can merge into custodial accounts. For fields the user has set, the custodial account wins. You may be able to represent unset fields as null and procedurally regenerate them on page load.

So identities need to consistently be represented in a way that respects that. After merging, references to the old identity need to be easily reveal that they equate to the custodial or other merged identities.

Local identities should keep a bool that indicates whether the identity has ever been used for anything. If not, if it's merged into an email, it's forgotten.

## As built (2026-10-30)

- A local identity exists only in its browser: a P-256 key pair and its `used` flag (`web/src/lib/local-identity.ts`,
  `local-identity` in localStorage), and how it looks (`cowatch-identity`, where the cowatch name was always kept:
  `web/src/lib/cowatch/look.ts` keptLook). Unset look fields are absent and made up on load from the public key.
- It has no Convex row and never signs in. A reference to a person (`cowatchRooms.starter`, `cowatchPeers.user`,
  `cowatchTrusted`) holds an account's users id or a local identity's public key. A call that records one (cowatch
  create, join, rejoin, grant) carries the key's signature of the session's token at server time (10 minutes either
  side); signing it marks the identity used, in the browser.
- Custodial = an account (email), a users row. Its look is on the row (`name`, `hue`, `angle`), made up from its id
  where unset.
- Merge (`web/convex/people.ts` `merge`), after an email sign-in: the browser sends its kept look, which fills only the
  account's unset fields; if the identity was used, also a signature by its key naming the account. Unused, it's
  forgotten: nothing is written for it. The browser then drops the key pair and keeps the look, for whoever it is next.
- References: a used identity's merge rewrites every reference to its key as the account's id (`rekey`: rooms it
  started, its peers, the control it gave or was given), dropping trust rows that become repeats or the account's own.
  No mapping from keys to accounts is kept, so cowatch checks compare references directly.
