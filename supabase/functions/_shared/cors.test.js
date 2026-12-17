import { describe, test, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { allowedOrigin, corsHeaders, APP_ORIGIN, PAGES_ORIGIN, PRODUCTION_ORIGINS } from './cors.js'

const req = (origin) => new Request('https://x.supabase.co/functions/v1/send-push', { method: 'POST', headers: origin ? { Origin: origin } : {} })

describe('allowedOrigin', () => {
  // The club's real address. It was not in the repo anywhere, so the first cut
  // of this allowlist knew only the Pages URL and would have refused every
  // function call made from the domain members actually use.
  test('the app at app.nottsmvf.co.uk is allowed with no secret set', () => {
    expect(APP_ORIGIN).toBe('https://app.nottsmvf.co.uk')
    expect(allowedOrigin('https://app.nottsmvf.co.uk')).toBe('https://app.nottsmvf.co.uk')
    expect(allowedOrigin('https://app.nottsmvf.co.uk', {})).toBe('https://app.nottsmvf.co.uk')
    expect(corsHeaders(req('https://app.nottsmvf.co.uk'), {})['Access-Control-Allow-Origin']).toBe('https://app.nottsmvf.co.uk')
    expect(PRODUCTION_ORIGINS).toEqual([APP_ORIGIN, PAGES_ORIGIN])
  })

  test('only that exact host on the club domain, not its neighbours', () => {
    for (const origin of ['https://nottsmvf.co.uk', 'https://www.nottsmvf.co.uk', 'http://app.nottsmvf.co.uk', 'https://app.nottsmvf.co.uk.evil.example',
      'https://evil-app.nottsmvf.co.uk', 'https://app.nottsmvf.co.uk:8443', 'https://x.app.nottsmvf.co.uk']) {
      expect(allowedOrigin(origin), origin).toBeNull()
    }
  })

  test('the production site, this project\'s Pages previews and localhost are allowed', () => {
    for (const origin of [PAGES_ORIGIN, 'https://efee4dad.notts-mvf.pages.dev', 'https://claude-trusting-dirac-x7uwxn.notts-mvf.pages.dev',
      'http://localhost:5173', 'http://localhost:4173', 'http://127.0.0.1:5173', 'http://localhost']) {
      expect(allowedOrigin(origin), origin).toBe(origin)
    }
  })

  // The old answer was `*`: any of these could call a function and read the reply.
  test('any other site is refused, including look-alikes of ours', () => {
    for (const origin of ['https://evil.example', 'https://notts-mvf.pages.dev.evil.example', 'https://evilnotts-mvf.pages.dev',
      'https://x.notts-mvf.pages.dev.evil.example', 'http://notts-mvf.pages.dev', 'https://a.b.notts-mvf.pages.dev',
      'https://other-project.pages.dev', 'http://localhost.evil.example', 'http://localhost:5173.evil.example', 'null', '', null, undefined,
      'https://notts-mvf.pages.dev/path', 'https://notts-mvf.pages.dev, https://evil.example', 'https://notts-mvf.pages.dev\r\nX-Injected: 1']) {
      expect(allowedOrigin(origin), String(origin)).toBeNull()
    }
  })

  test('a custom domain is allowed once it is APP_BASE_URL or listed in CORS_ALLOWED_ORIGINS', () => {
    expect(allowedOrigin('https://app.nottsmvf.example')).toBeNull()
    expect(allowedOrigin('https://app.nottsmvf.example', { appBaseUrl: 'https://app.nottsmvf.example/' })).toBe('https://app.nottsmvf.example')
    expect(allowedOrigin('https://app.nottsmvf.example', { extra: ' https://staging.nottsmvf.example , https://app.nottsmvf.example ' })).toBe('https://app.nottsmvf.example')
    expect(allowedOrigin('https://evil.example', { appBaseUrl: 'https://app.nottsmvf.example', extra: 'not a url,,http://plain.example' })).toBeNull()
    expect(allowedOrigin('http://plain.example', { extra: 'http://plain.example' })).toBeNull()
  })
})

describe('corsHeaders', () => {
  test('echoes an allowed origin, never a wildcard, and always varies on Origin', () => {
    const headers = corsHeaders(req(PAGES_ORIGIN), {})
    expect(headers['Access-Control-Allow-Origin']).toBe(PAGES_ORIGIN)
    expect(headers.Vary).toBe('Origin')
    expect(headers['Access-Control-Allow-Headers']).toMatch(/authorization/)
    expect(headers['Access-Control-Expose-Headers']).toBe('x-request-id')
  })

  test('an unknown origin, or none at all, gets no Access-Control-Allow-Origin', () => {
    expect(corsHeaders(req('https://evil.example'), {})).not.toHaveProperty('Access-Control-Allow-Origin')
    expect(corsHeaders(req(null), {})).not.toHaveProperty('Access-Control-Allow-Origin')
    expect(corsHeaders(undefined, {})).not.toHaveProperty('Access-Control-Allow-Origin')
  })
})

// The functions themselves run under Deno and are not executed here, so pin
// the wiring by reading them: none may answer `*` again, and each one that a
// browser calls must build its headers per request from this module.
describe('every Edge Function', () => {
  const root = process.cwd() + '/supabase/functions/'
  const functions = readdirSync(root).filter((name) => existsSync(root + name + '/index.ts'))
  const browserFacing = functions.filter((name) => /OPTIONS/.test(readFileSync(root + name + '/index.ts', 'utf8')) && !/x-cron-secret/.test(readFileSync(root + name + '/index.ts', 'utf8')))

  test('the browser-facing ones are the eight the app calls', () => {
    expect(browserFacing.sort()).toEqual(['admin-create-player', 'admin-delete-player', 'send-account-reminders', 'send-push',
      'stripe-checkout', 'stripe-connect-onboard', 'stripe-payout-reconciliation', 'stripe-saved-cards'])
  })

  test('none answers Access-Control-Allow-Origin: * any more', () => {
    for (const name of functions) {
      const source = readFileSync(root + name + '/index.ts', 'utf8')
      expect(source, name).not.toMatch(/Access-Control-Allow-Origin['"]?\s*:\s*['"]\*/)
    }
  })

  test('each browser-facing one builds its CORS headers from the request', () => {
    for (const name of browserFacing) {
      const source = readFileSync(root + name + '/index.ts', 'utf8')
      expect(source, name).toMatch(/import \{ corsHeaders \} from '\.\.\/_shared\/cors\.js'/)
      expect(source, name).toMatch(/const cors = corsHeaders\(req\)/)
    }
  })

  test('the Pages origin is the URL the live check uses, and the deploy notes name both addresses', () => {
    expect(readFileSync(process.cwd() + '/scripts/check-live.mjs', 'utf8')).toContain(`'${PAGES_ORIGIN}'`)
    const deploy = readFileSync(process.cwd() + '/DEPLOY.md', 'utf8')
    expect(deploy).toContain(PAGES_ORIGIN)
    expect(deploy).toContain(APP_ORIGIN)
  })
})
