# Deploy — Notts MvF (Cloudflare Pages)

Static SPA + Supabase. The anon key ships in the client; RLS is the security.

## 0. Edge Functions first (push + admin add-player)
See `supabase/functions/README.md`. Deploy `send-push` + `admin-create-player`
and set the VAPID secrets before launch. The app degrades gracefully without
them (push UI no-ops; add-player uses a browser fallback).

## 1. Push to GitHub
```bash
git remote add origin https://github.com/<you>/notts-mvf.git
git push -u origin master   # (or main)
```
`.env` and `.mcp.json` are gitignored — secrets stay out of the repo.

## 2. Cloudflare Pages
Dashboard → Workers & Pages → Create → Pages → Connect to Git → pick the repo.
Build settings:
- **Framework preset:** Vite (or None)
- **Build command:** `npm run build`
- **Build output directory:** `dist`

Environment variables (Settings → Environment variables, Production + Preview):
- `VITE_SUPABASE_URL` = https://vgeosccpwsdosbcnpcve.supabase.co
- `VITE_SUPABASE_ANON_KEY` = (the anon key from `.env`)
- `VITE_VAPID_PUBLIC_KEY` = (the VAPID public key from `.env`)

SPA routing needs no config: with **no top-level `404.html`** in the build,
Cloudflare Pages serves `index.html` for any path that has no file, so deep
links work. Do not add `public/404.html` — that switches the fallback off and
every deep link becomes a 404 (it did, 24 Sep to 7 Oct 2026). A `_redirects`
rule of `/* /index.html 200` does not help either: Pages rejects it as a loop.
The not-found page for missing hashed assets lives at `public/assets/404.html`.
`src/hosting.test.js` guards all of this, and `scripts/check-live.mjs` checks
the deployed site after every push to `master`.

## 3. The two addresses, and what has to know about them
Members use the app at **https://app.nottsmvf.co.uk** (a custom domain on the
Pages project). **https://notts-mvf.pages.dev** is the same deployment's own
address: CI's live check runs against it, and the auth emails load the crest
from it. Anything that names "where the app lives" has to know both:

- **Supabase Auth** (Dashboard → Authentication → URL Configuration): **Site
  URL** is the address members use; **Redirect URLs** lists both, exactly (no
  wildcards). Password-reset and confirm links return to
  `window.location.origin`, so an address missing here breaks them for anyone
  who started on it.
- **Edge Functions** answer browser calls only from origins named in
  `supabase/functions/_shared/cors.js`. Both addresses are in that file. A
  further domain goes in the `CORS_ALLOWED_ORIGINS` function secret (see
  `supabase/functions/README.md`) before anyone is pointed at it.
- **Stripe returns** use the `APP_BASE_URL` function secret: set it to the
  address members use.
- The content security policy (`public/_headers`) needs nothing: it is written
  in terms of `'self'`, so it holds on whichever address serves the page.

## 4. Smoke test on the deployed URL
- Sign in; land on Fixtures.
- Install to home screen (PWA), reopen standalone.
- Admin: add a fixture, log a result, manage a player/opponent/season.
- Notifications: turn on, then "Send push reminder" from Who's In (needs the
  function deployed) → a notification arrives (Android solid; iPhone best-effort,
  installed PWA only).

## Notes
- First admin is bootstrapped by hand once (Table editor → profiles.role='admin').
- Migrations: the run order is in `supabase/README.md`. Nothing records which are applied; `supabase/tests/rls_test.sql` names anything that is missing.
- Preview deployments (`<hash>.notts-mvf.pages.dev`) sit behind Cloudflare Access, so they cannot be checked with `scripts/check-live.mjs` or curl. To test routing before a merge, run the build through Cloudflare's own asset server: `npx wrangler pages dev dist`.
- Rotate the VAPID/PAT keys that were shared during development if desired.
