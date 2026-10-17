# learnsubs

## Shipping to prod

GitHub CI (`.github/workflows/deploy.yml`) deploys prod on every push to `main`, for each target whose sources changed:

- `web`: tests, then Convex functions (prod `usable-guineapig-437`) and the Worker at learnsubs.dreamshrine.org
- `pipeline`: the Modal app `learnsubs-pipeline` (`learnsubs/serve.py` ships the whole `learnsubs` package)

The user pushes, Claude doesn't: never push to main or run `./deploy`. When a change to `web/` or `learnsubs/` is finished and
tested, say so and tell the user it's ready to commit and push. `./deploy --status` lists targets with changes not yet on
`origin/main`. A Stop hook (`.claude/hooks/prod-stale.sh`) runs that check at the end of each turn and makes Claude mention it.
`./deploy web|pipeline|all` deploys the working tree by hand (credentials from `./env`), for when CI can't. A failed CI deploy
can be rerun from the Actions tab ("Run workflow" forces a target). The file lists in `./deploy`'s `sources()` and the
workflow's paths filters must match. Changes to Convex env vars, the Modal secret, or the GitHub repo secrets aren't covered:
tell the user which `npx convex env set --prod` / `modal secret` / `gh secret set` commands to run.
