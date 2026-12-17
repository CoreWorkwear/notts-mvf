import { describe, test, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'

// public/_headers is the only place the app's security headers exist — there's
// no server to assert them from, and Cloudflare Pages serves the file as-is.
// These tests are that file's regression net: a CSP is easy to write once and
// then silently break with an unrelated change (a new external origin, an edit
// to the inline theme script), and the failure mode is a blank screen in
// production that nothing in the suite would otherwise catch.
// Vitest runs from the project root (vite.config.js lives there).
const root = process.cwd() + '/'
const headers = readFileSync(root + 'public/_headers', 'utf8')
// Hash the file as it is DEPLOYED. Cloudflare builds from a Linux checkout
// (LF); a Windows worktree checked out with autocrlf has CRLF in the inline
// script, which hashes differently and made this test fail on a correct file —
// with a message inviting someone to paste the wrong hash into the live CSP.
const indexHtml = readFileSync(root + 'index.html', 'utf8').replace(/\r\n/g, '\n')

// The single `/*` block, as a "Name: value" map.
const globalHeaders = Object.fromEntries(
  headers
    .split(/^\/\*\s*$/m)[1]
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const i = l.indexOf(':')
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
    })
)

const csp = Object.fromEntries(
  globalHeaders['Content-Security-Policy']
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const [name, ...values] = d.split(/\s+/)
      return [name, values]
    })
)

// The Supabase projects this club owns, read from the database's own rule:
// the newest migration that defines media_url_ok() names them in its regex.
// The CSP has to name the same ones, or an upload the DB accepts won't render
// (or the browser allows an origin the DB would refuse).
function projectRefs() {
  const dir = root + 'supabase/migrations/'
  const defining = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .filter((f) => /create or replace function public\.media_url_ok/.test(readFileSync(dir + f, 'utf8')))
  const sql = readFileSync(dir + defining.at(-1), 'utf8')
  const refs = sql.match(/\^https:\/\/\(([a-z0-9|]+)\)\\\.supabase\\\.co\/storage/)
  expect(refs, 'media_url_ok() no longer names its projects the way this test reads them').toBeTruthy()
  return refs[1].split('|')
}

// "accelerometer=(self), camera=()" → { accelerometer: '(self)', camera: '()' }
const permissions = Object.fromEntries(
  globalHeaders['Permissions-Policy'].split(',').map((p) => p.trim().split('='))
)

describe('shipped security headers', () => {
  test('the app is HTTPS-only, never framed, never sniffed, and leaks no referrer', () => {
    expect(globalHeaders['Strict-Transport-Security']).toMatch(/max-age=31536000/)
    expect(globalHeaders['X-Frame-Options']).toBe('DENY')
    expect(globalHeaders['X-Content-Type-Options']).toBe('nosniff')
    expect(globalHeaders['Referrer-Policy']).toBe('strict-origin-when-cross-origin')
    expect(globalHeaders['Permissions-Policy']).toMatch(/geolocation=\(\)/)
  })

  test('windows opened to or from the app are isolated, and the app is kept out of search', () => {
    expect(globalHeaders['Cross-Origin-Opener-Policy']).toBe('same-origin')
    expect(globalHeaders['X-Robots-Tag']).toBe('noindex')
    // A Disallow would stop a crawler ever fetching a page, so it would never
    // see the noindex header and could still list the bare URL.
    const robots = readFileSync(root + 'public/robots.txt', 'utf8')
      .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    expect(robots).toEqual(['User-agent: *', 'Disallow:'])
  })

  test('a CSP is present and shuts the four directives that have no legitimate use here', () => {
    expect(globalHeaders['Content-Security-Policy']).toBeTruthy()
    expect(csp['default-src']).toEqual(["'self'"])
    expect(csp['object-src']).toEqual(["'none'"])
    expect(csp['base-uri']).toEqual(["'none'"])
    expect(csp['frame-ancestors']).toEqual(["'none'"])
    expect(csp['form-action']).toEqual(["'self'"])
  })

  test('script-src allows no inline script beyond the one hash, and no eval', () => {
    expect(csp['script-src']).not.toContain("'unsafe-inline'")
    expect(csp['script-src']).not.toContain("'unsafe-eval'")
    expect(csp['script-src'].filter((s) => s.startsWith("'sha256-"))).toHaveLength(1)
  })

  // The regression this file exists for: edit the theme script in index.html
  // and the CSP hash stops matching, so the browser blocks it and every cold
  // load flashes the wrong theme. Nothing else would notice.
  test("the script-src hash is the hash of index.html's inline theme script", () => {
    const inline = indexHtml.match(/<script>([\s\S]*?)<\/script>/)
    expect(inline, 'the inline theme script is gone — drop the hash from the CSP too').toBeTruthy()
    const expected = "'sha256-" + createHash('sha256').update(inline[1], 'utf8').digest('base64') + "'"
    expect(csp['script-src']).toContain(expected)
  })

  test("images may only come from the app itself or this club's own Supabase projects", () => {
    // Mirrors media_url_ok(), the DB constraint on every rendered *_url column.
    const refs = projectRefs()
    expect(refs.length).toBeGreaterThan(0)
    expect(csp['img-src'].sort()).toEqual(["'self'", 'blob:', 'data:', ...refs.map((r) => `https://${r}.supabase.co`)].sort())
  })

  test('connect-src names every origin the app actually calls, and nothing else', () => {
    // src/lib/supabase.js, weather.js, geocode.js. Adding a fetch to a new
    // origin without adding it here fails at runtime — so fail here first.
    expect(csp['connect-src'].sort()).toEqual([
      "'self'",
      ...projectRefs().flatMap((r) => [`https://${r}.supabase.co`, `wss://${r}.supabase.co`]),
      'https://api.open-meteo.com',
      'https://api.postcodes.io',
      'https://geocoding-api.open-meteo.com',
    ].sort())
  })

  // https://*.supabase.co matches a project anybody can create in a minute, so
  // it was an open door for sending data out, not a description of "our backend".
  test('no directive trusts every Supabase project, or any other wildcard host', () => {
    for (const [name, values] of Object.entries(csp)) {
      expect(values.filter((v) => v.includes('*')), name).toEqual([])
    }
  })

  test('the live project in the deploy notes is one the CSP lets the app reach', () => {
    const live = readFileSync(root + 'DEPLOY.md', 'utf8').match(/VITE_SUPABASE_URL` = (https:\/\/[a-z0-9]+\.supabase\.co)/)
    expect(live).toBeTruthy()
    expect(csp['connect-src']).toContain(live[1])
    expect(csp['img-src']).toContain(live[1])
  })

  // The poster hero tilts with the phone (src/hooks/useDeviceTilt.js listens for
  // deviceorientation). Chromium fires that event only where the document's
  // policy allows BOTH sensors; with them denied the feature was dead on
  // Android while every test stayed green.
  test('the two sensors the hero tilt needs are allowed for the app itself, and only for it', () => {
    const tilt = readFileSync(root + 'src/hooks/useDeviceTilt.js', 'utf8')
    expect(tilt).toMatch(/deviceorientation/)
    expect(permissions.accelerometer).toBe('(self)')
    expect(permissions.gyroscope).toBe('(self)')
  })

  test('every other powerful feature stays denied outright', () => {
    for (const feature of ['camera', 'display-capture', 'geolocation', 'magnetometer', 'microphone', 'payment', 'usb']) {
      expect(permissions[feature], feature).toBe('()')
    }
  })

  test('the only framed origin is the OpenStreetMap venue embed', () => {
    expect(csp['frame-src']).toEqual(['https://www.openstreetmap.org'])
  })
})

// A link that opens a new tab hands that tab a handle on this one
// (window.opener) unless it says otherwise. Every current browser implies
// noopener from noreferrer, but the rule is cheap to state and keep stated.
describe('links that leave the app', () => {
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(dir + entry.name + '/')
      else if (/\.jsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) files.push(dir + entry.name)
    }
  }
  walk(root + 'src/')

  test('every target="_blank" link carries rel="noopener noreferrer"', () => {
    const offenders = []
    let found = 0
    for (const file of files) {
      for (const tag of readFileSync(file, 'utf8').match(/<a\b[^>]*target="_blank"[^>]*>/g) ?? []) {
        found++
        const rel = tag.match(/rel="([^"]*)"/)?.[1].split(/\s+/) ?? []
        if (!rel.includes('noopener') || !rel.includes('noreferrer')) offenders.push(file.replace(root, '') + ': ' + tag)
      }
    }
    expect(found).toBeGreaterThan(0)
    expect(offenders).toEqual([])
  })

  test('every window.open that leaves the app asks for noopener and noreferrer', () => {
    const offenders = []
    for (const file of files) {
      for (const call of readFileSync(file, 'utf8').match(/window\.open\([^\n]*/g) ?? []) {
        if (!/noopener/.test(call) || !/noreferrer/.test(call)) offenders.push(file.replace(root, '') + ': ' + call.trim())
      }
    }
    expect(offenders).toEqual([])
  })
})

// CI runs whatever a pull request contains, with its dependencies. The Playwright
// job used to be handed the service-role key (which bypasses every RLS policy)
// and the E2E logins, for a layer its own comment said it never runs.
describe('CI workflow', () => {
  const workflow = readFileSync(root + '.github/workflows/ci.yml', 'utf8')
  // Comments explain the rule and may name the secrets; only live YAML counts.
  const live = workflow.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')

  test('no job is given the service-role key or the E2E logins', () => {
    expect(live).not.toMatch(/SERVICE_ROLE/i)
    expect(live).not.toMatch(/secrets\.E2E_/)
  })

  test('the default token is read-only', () => {
    expect(live).toMatch(/^permissions:\n {2}contents: read$/m)
  })
})

