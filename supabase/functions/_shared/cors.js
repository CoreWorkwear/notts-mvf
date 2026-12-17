// Which browser origins may call the Edge Functions (plain ESM, vitest-tested).
//
// Every browser-facing function used to answer with
// `Access-Control-Allow-Origin: *`. That was never a way in on its own: the
// functions authenticate with a bearer token the browser does not attach by
// itself, so another site cannot ride a member's session. But "any website may
// call this and read the answer" is a wider door than the app needs, and it is
// one fewer thing standing between a leaked token and its use from a page that
// is not ours. So the answer now names the caller's origin only when it is one
// of the app's.
//
// Allowed:
//   - the app's own address, APP_ORIGIN: https://app.nottsmvf.co.uk, where
//     members actually use it
//   - the Cloudflare Pages address behind it (PAGES_ORIGIN, the URL in DEPLOY.md
//     and the one scripts/check-live.mjs checks)
//   - this Pages project's preview and branch deployments
//     (<name>.notts-mvf.pages.dev), which only the project can create
//   - the origin of APP_BASE_URL (already a function secret for Stripe returns)
//   - anything listed in CORS_ALLOWED_ORIGINS (comma-separated origins): this
//     is where any FURTHER domain goes, without a code change
//   - localhost on any port, for `npm run dev` and the Playwright server
//
// A request with no Origin header (cron, curl, the Stripe webhook) is not a
// browser cross-origin call and needs no CORS answer at all. A request from an
// origin not on the list is still processed, exactly as before, but gets no
// Access-Control-Allow-Origin, so the browser refuses to hand that page the
// response. The preflight for a JSON POST fails the same way, so the POST
// itself is never sent.
//
// Both production addresses are named here rather than left to a secret: a
// missing or mistyped secret would lock every manager out of add-player,
// delete-player, push and payments on the domain the club really uses, and
// nothing in the repo would show why.
export const APP_ORIGIN = 'https://app.nottsmvf.co.uk'
export const PAGES_ORIGIN = 'https://notts-mvf.pages.dev'
export const PRODUCTION_ORIGINS = [APP_ORIGIN, PAGES_ORIGIN]
const PREVIEW = /^https:\/\/[a-z0-9-]+\.notts-mvf\.pages\.dev$/
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/

function originOf(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' || LOCAL.test(url.origin) ? url.origin : null
  } catch { return null }
}

// The origin to echo back, or null. `origin` is the request's Origin header.
export function allowedOrigin(origin, { appBaseUrl, extra } = {}) {
  if (typeof origin !== 'string' || !origin || origin === 'null') return null
  // An Origin is scheme://host[:port] and nothing else. Anything with a path,
  // a space or a comma is not one, and is never echoed into a header.
  if (!/^https?:\/\/[A-Za-z0-9.\-[\]:]+$/.test(origin)) return null
  if (PRODUCTION_ORIGINS.includes(origin) || PREVIEW.test(origin) || LOCAL.test(origin)) return origin
  if (origin === originOf(appBaseUrl)) return origin
  const listed = String(extra ?? '').split(',').map(originOf).filter(Boolean)
  return listed.includes(origin) ? origin : null
}

function denoEnv() {
  const env = globalThis.Deno?.env
  return env ? { appBaseUrl: env.get('APP_BASE_URL'), extra: env.get('CORS_ALLOWED_ORIGINS') } : {}
}

// Headers for both the preflight and the real response of one request.
export function corsHeaders(req, env = denoEnv()) {
  const headers = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Expose-Headers': 'x-request-id',
    // The answer depends on who asked, so no cache may serve one origin's to another.
    'Vary': 'Origin',
  }
  const origin = allowedOrigin(req?.headers?.get?.('Origin') ?? null, env)
  if (origin) headers['Access-Control-Allow-Origin'] = origin
  return headers
}
