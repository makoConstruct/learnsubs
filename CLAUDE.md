# learnsubs

## Shipping to prod

The user deploys, Claude doesn't: never run `./deploy`. When a change to `web/` or `learnsubs/` is finished and tested,
say so and tell the user to run `./deploy`. It deploys every target whose sources changed since its last deploy and checks that the site serves the new build:

- `web`: tests, then Convex functions (prod `usable-guineapig-437`) and the Worker at learnsubs.dreamshrine.org
- `pipeline`: the Modal app `learnsubs-pipeline` (`learnsubs/serve.py` ships the whole `learnsubs` package)

`./deploy --status` lists what's stale. A Stop hook (`.claude/hooks/prod-stale.sh`) runs that check at the end of each
turn and makes Claude mention it. Credentials come from `./env`. Changes to Convex env vars or the Modal secret aren't covered: tell the user which
`npx convex env set --prod` / `modal secret` commands to run.
