# Economy, round 2: free pools, then paid at cost plus margin

Branch `feat/economy-base`. This replaces round 1 (which was never merged, so prod has no economic data to carry over).
It's still pre-revenue and best-effort: balances and ledger rows may be wiped between rounds (see the top of
`CLAUDE.md`). Deploying it keeps generation free until the pools run out, but the site changes: /get gains an offer
line by the Start button, and /you gains sign-in, a balance, a statement and a history.

## What it does

- **Pay once, then it's free for everyone.** Whoever starts a generation pays for it, at most once. The learnsub is then
  open to everyone, signed in or not. There are no unlocks, no cost sharing and no economy switch.
- **Free pools come first,** counted in generations and set in the console:
  - **Anonymous:** 100 to start with. Everyone draws on it first, signed in or not.
  - **Signed-in:** 400 to start with, and at most 5 per account. It's used only once the anonymous pool is empty, and
    only by signed-in users. The limit is per email, and sign-up isn't verified, so anyone can make more accounts:
    it's the pool's total (400) that bounds the free spend, not the per-account limit.
  - **When both are empty,** a generation is paid. The account needs enough credit, and a signed-out visitor is asked
    to sign in.
  - **A dear job is never free.** One predicted to cost more than $5 (`FREE_MAX_USD` in `web/convex/economy.ts`: the
    estimator's prediction, before margin) takes no free slot and is offered at its price, as is one with more than
    200,000 characters of dialogue on either side. A talky two-hour film with two translations is predicted at about
    $3.30. The pipeline holds a free job to about $5 of word pairs for each translation
    (`FREE_MAX_QUESTIONS` in `learnsubs/job.py`). Until 2026-11-10 only the characters were looked at, and a free job at
    their limit with two translations was predicted at $16.
- **Failed jobs cost nothing.** A free job gives its slot back to its pool. A paid job isn't charged (we absorb that
  provider spend).
- **The price of a paid generation** is its actual provider cost × (1 + margin), capped at the top of the estimate
  shown before it started. The top of the range is a promise to the user; an overrun is ours, and a sign the estimate
  needs fixing. The margin starts at 0%.
  - **Start keeps the promise.** The job is admitted again when it starts, after the video's audio has been
    extracted and uploaded, which can be minutes after the offer was read. /get sends the high it showed (`upTo`, 0
    when the offer was free). If the generation is now paid and its high is above that (a refit, a new margin, the last
    free slot gone), start refuses with "This would now cost more than you were shown…": nothing is charged, the upload
    is cancelled, the offer line shows the new figure, and pressing Start again accepts it. A client's `upTo` can only
    refuse a job, never lower its price.
  - **Adding a gloss on /watch shows its price too.** The offer is decided as addTranslation would (`addition: true`),
    and the button sends the high it shows as `upTo`.
- **Credit comes in by card (Stripe) and console grants.** Money is whole millionths of a dollar. Card payments
  (`web/convex/stripe.ts`):
  - **Add credit** on /you: at least $4, plus Stripe's fee estimated and shown (`cardFee` in `web/src/lib/money.ts`,
    5.5% + $0.20, since this NZ account charges in USD). Without a saved card it's Stripe Checkout, which saves the card.
  - **Auto top-up** (on by default): a job the available credit doesn't cover tops up from the saved card as it starts,
    $10 or what it needs, whichever is more. The offer line says so first.
  - **Monthly limit** ($24 by default, blank for none) counts every card payment, fee included. An auto top-up never
    passes it and isn't made when under $4 of room is left: the offer line asks to top up anyway. A top-up you make
    yourself isn't stopped by it.
  - Each payment is credited once (`card:<PaymentIntent>`): from the charge's answer, from the page Checkout returns to,
    or from the webhook (`/stripe` on the Convex site, event `payment_intent.succeeded`).
  - Env: `STRIPE_KEY` (restricted), `STRIPE_PRODUCT_ID`, `STRIPE_WEBHOOK_SECRET`, and `SITE_URL` for Checkout's return.
    `sh scripts/set-prod-env.sh` (in `web/`) sets them on prod and makes the webhook endpoint (step 1 below). Without
    `STRIPE_KEY` the site shows no card payments at all.
- **On the site:** /get shows one offer line by the Start button (free generations left, sign in, the estimated range
  and your balance, or not enough credit). The balance it shows is what's available: the balance less the tops of
  your paid jobs still running. A signed-out visitor, once the anonymous pool is empty, is told how many generations an
  account would make free. /you has sign-in, the balance, a statement and the learnsubs you've made.
  Accounts are email and password, with no verification or reset yet.

## Where the knobs are

The console runs only on your machine. From `web/`, run `npm run console`; it opens http://127.0.0.1:5173/console.
It isn't part of the deployed site.

- **It needs `../env`,** the repo-root `env` file that `./deploy` already uses, with `CONVEX_DEPLOY_KEY` and
  `PUBLIC_CONVEX_URL` for prod. That file is machine-specific and git-ignored (the `env` entry in `.gitignore`). Never commit it.
- **The deploy key stays in the dev server process.** The server binds 127.0.0.1, its endpoint accepts only same-origin
  JSON on localhost, and Vite is told never to serve `env`.
- **Vitest while it's open:** running vitest can make the site layout log a one-off hot-reload error. The console
  itself stays on its own deployment; reload the page to clear it.
- **Push alerts:** subscribing from the local console works while that browser is running. Subscriptions made earlier
  on the public site still receive alerts; tapping one there opens the home page, since `/console` exists only locally.

**From a phone, or without the console:** the Convex dashboard (dashboard.convex.dev, the prod deployment, Functions)
runs any internal function with arguments. An hour's spend is always capped: at the console's "Spend cap", or at $20
(`DEFAULT_SPEND_CAP_USD` in `web/convex/settings.ts`) where none is set, and reaching it locks everything and sends an
alert. For example, `settings.set` with `{ lockAll: true }` is the kill switch, and
`economy.grant` with `{ email, amount }` grants credit; `amount` is whole µUSD, so `5_000_000` is $5.

In the console (English only), under Economy:

- **Pools:** anonymous left, signed-in left, and the per-account limit. Edit a number and it saves.
- **Margin,** as a percent.
- **Grant credit** by account email.
- **Estimator panel:** the rates, how many jobs they were fitted on, the fit's quality per kind, the range ratios and
  when it was last fitted.
  - **Refit now** runs the fit on demand.
  - The last 50 jobs are listed on screen with predicted against actual cost. Any whose cost plus margin went over the top of its
    range are marked.
  - **Download CSV** gives one row per job, for fitting by hand: up to 200 jobs that recorded their estimate inputs,
    taken from the newest 400.

## How the estimate works

- **Each kind of spend has its own rate** and is predicted from its own driver: transcription from minutes (one rate
  per transcriber), alignment from minutes, and glossing, reading aids and influence from the subtitle characters.
  The predictions are added up.
- **The browser claims** the minutes and the character counts of the dialogue in the subtitles it uploads: the text
  the pipeline keeps, without ASS tags, signs or song lyrics (`analyse.ts`, `job.dialogue_chars`). The pipeline
  checks the claims. Audio or spoken-language subtitles over their claim by more than about 10% fail the job before
  any paid stage. Translation subtitles over theirs are skipped instead, and in a new job that is after the source's
  transcription or alignment has been paid for: the job goes on to its gloss and is charged as any done job is.
  (Subtitles added to a stored source are their job's only translation, so that job fails, before any paid stage.)
  Claiming low gets you nothing: a failed job costs nothing, and skipped subtitles aren't made.
- **The range** shown is from the 10th percentile to the 95th percentile of actual ÷ predicted cost, with the top
  multiplied by a further 1.2.
- **The fit** runs daily at 04:13 UTC on the newest 400 done jobs, keeping those that recorded both their estimate inputs and
  their costs and fitting the latest 200 of them, and only once there are at least 20. Below that, the starting rates written in the code are used.
- **Pipeline change:** the reading-aids LLM spend is now reported as its own kind, `readings`, and `align` is the
  GPU time alone. Before, the two were mixed and the LLM wait was counted twice.

## Two things to do

1. **Set prod's env.** From `web/`, in any shell (fish included):

   ```sh
   sh scripts/set-prod-env.sh
   ```

   - It reads `STRIPE_KEY` and `STRIPE_PRODUCT_ID` from `../env` and sets them, with `SITE_URL`, on prod using your own
     Convex login (`npx convex login`): `../env`'s `CONVEX_DEPLOY_KEY` can deploy but not write env. It refuses an empty
     value.
   - The sign-in key pair (`JWT_PRIVATE_KEY`, `JWKS`) and Stripe's webhook endpoint with its `STRIPE_WEBHOOK_SECRET`
     are made only when prod lacks them. A new key pair would sign everyone out, so a rerun keeps the old one.
   - Nothing secret is printed or kept, and it's safe to run again, for example after changing a key in `../env`.
2. **Calibrate the starting rates from real jobs.** The rates in `DEFAULT_ESTIMATOR` are placeholders. From `web/`, run
   `npm run admin:calibrate`. It reads prod's finished jobs (read-only, nothing is written), sums each job's spend by
   kind, infers its variables as well as the record allows (the entry's word count stands in for characters), and prints
   the fitted starting rates and range ratios. Paste them into `DEFAULT_ESTIMATOR` in `web/convex/estimator.ts`. Those
   old jobs only set the defaults. They never enter the daily fit.
3. **`CONSOLE_KEY` on prod is no longer read by anything.** It's been left in place in case it's wanted for something else; remove it with `npx convex env remove --prod CONSOLE_KEY` if not. Don't use it to guard a public admin function again (see CLAUDE.md, "Admin").

## Open questions

1. How big should the pools be, and should the signed-in limit stay at 5?
2. Should the margin stay at 0% until the estimate has been calibrated?
3. The translations of the new messages are mine. My command is weaker in these languages, and they'd benefit from a
   native review: Zulu, Swahili, Amharic, Pashto, Khmer, Lao, Burmese, Sinhala, Welsh, Irish, Basque, Albanian, Kazakh,
   Kyrgyz, Mongolian, Georgian, Armenian, Icelandic, Afrikaans and Esperanto.

## Trying it

1. Set the keys (above).
2. Make a short learnsub from /get. It uses the anonymous pool, and the offer line counts down.
3. In the console, set the anonymous pool to 0 and the margin to something like 20%. Starting a job signed out now asks
   you to sign in.
4. Create an account on /you. Make up to 5 learnsubs from the signed-in pool.
5. For a paid one, set the signed-in pool to 0, grant yourself credit in the console, and make another. The offer line
   shows the range; when it finishes, the charge appears on /you.
6. To see start keep the promise, press Start on a paid offer and, while it uploads, raise the margin in the console:
   start refuses, nothing is charged, and the offer line shows the new range. Press Start again to accept it.
7. Fail a job (a bad link, say) and check nothing is charged and, for a free one, the pool count goes back up.
8. Open the estimator panel, download the CSV, and press Refit now. With fewer than 20 jobs with costs it changes
   nothing.
