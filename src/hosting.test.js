import { describe, test, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { entryChunk, linkedScripts, readBuildStamp } from '../scripts/build-stamp.mjs'

// Cloudflare Pages decides how to route by which files exist under public/,
// not by anything in src/ — so nothing else in the suite can see it break.
// It did: a top-level public/404.html was added on 24 Sep 2026 and every deep
// link (/fixtures, /results, /you…) returned a 404 on live for thirteen days,
// invisible to anyone whose phone already ran the service worker (which
// serves the cached shell for every navigation).
//
// The two rules Pages applies, in this order, to a path with no file:
//   1. the NEAREST 404.html walking up the directory tree → served with a 404
//   2. no 404.html found → single-page fallback: /index.html with a 200
// So a 404.html at the top catches everything and switches rule 2 off, while
// one under assets/ catches only /assets/* — which is exactly the split we
// want: a missing hashed chunk must be a real 404 (public/_headers gives
// /assets/* a one-year immutable Cache-Control, and index.html answered there
// would be cached under that URL), and everything else is the app.
// Vitest runs from the project root (vite.config.js lives there).
const root = process.cwd() + '/'

describe('Cloudflare Pages routing', () => {
  test('there is no top-level 404.html — it would turn every deep link into a 404', () => {
    expect(existsSync(root + 'public/404.html')).toBe(false)
  })

  test('a missing file under /assets/ still gets a real 404 page', () => {
    expect(existsSync(root + 'public/assets/404.html')).toBe(true)
  })

  test('_redirects holds no rule Pages will not honour', () => {
    // `/* /index.html 200` is rejected as an infinite loop and a 404 status is
    // not a supported rewrite. Both sat in the file reading as if they worked.
    if (!existsSync(root + 'public/_redirects')) return
    const rules = readFileSync(root + 'public/_redirects', 'utf8')
      .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    expect(rules.filter((r) => /^\/\*\s/.test(r))).toEqual([])
    expect(rules.filter((r) => /\s404$/.test(r))).toEqual([])
  })

  test('the service worker does not precache the not-found page', () => {
    // globPatterns takes every .html in dist/; without this the 404 page would
    // ride along in the precache and be served as a 200 from the cache.
    const config = readFileSync(root + 'vite.config.js', 'utf8')
    expect(config).toMatch(/globIgnores:\s*\[[^\]]*assets\/404\.html/)
  })
})

test('the installed PWA permits both portrait and landscape', () => {
  const config = readFileSync(root + 'vite.config.js', 'utf8')
  expect(config).not.toMatch(/orientation:\s*'portrait'/)
})

// Three settings in vite.config.js decide what a phone is actually sent, and a
// tooling upgrade can change each of them without a single test going red:
// the defaults moved under them between Vite 5 and Vite 8.
describe('what the build ships', () => {
  const config = readFileSync(root + 'vite.config.js', 'utf8')

  test('the browser floor is stated, not left to the Vite default', () => {
    // Left out, Vite 7+ builds for Safari/iOS 16.4 and Chrome 111 and an older
    // phone gets syntax it cannot parse: a blank screen, and no error row,
    // because the logger never loads either.
    expect(config).toMatch(/target:\s*\[[^\]]*'safari14'/)
    expect(config).toMatch(/target:\s*\[[^\]]*'chrome87'/)
  })

  test('CSS is still minified by esbuild', () => {
    // Lightning CSS (the Vite 8 default) rewrites the stylesheet at that floor.
    // Switching is fine, but it wants a look at every screen on both engines
    // first: vitest runs with css: false and cannot see it.
    expect(config).toMatch(/cssMinify:\s*'esbuild'/)
  })

  test('react, supabase and framer-motion each keep a vendor chunk of their own', () => {
    // Rolldown refuses the object form of `manualChunks` and has deprecated the
    // function form; `codeSplitting.groups` is what it reads.
    const groups = /codeSplitting:\s*\{\s*groups:\s*\[([\s\S]*?)\n\s*\],/.exec(config)?.[1] ?? ''
    expect([...groups.matchAll(/name:\s*'([^']+)'/g)].map((m) => m[1])).toEqual(['react', 'supabase', 'motion'])
    expect(config).not.toMatch(/manualChunks\s*:/)
  })
})

// scripts/check-live.mjs asks the deployed site which commit it is serving by
// finding the build stamp in the bundle. It read only the entry chunk. Vite 8
// put the stamp in a shared chunk instead, and the first deploy after the
// upgrade (17 Dec 2026) served the right build, passed every other live check,
// and still turned master red with "could not read a build stamp".
describe('finding the build stamp in what index.html links', () => {
  const html = `<!doctype html><html><head>
    <script>/* inline theme script: no src */</script>
    <script type="module" crossorigin src="/assets/index-ZevruNb3.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/rolldown-runtime-Dd404Og2.js">
    <link rel="modulepreload" crossorigin href="/assets/react-DvDNzwtF.js">
    <link rel="modulepreload" crossorigin href="/assets/AuthContext-CGQ5C4xl.js">
    <link rel="stylesheet" crossorigin href="/assets/index-BCx81O_p.css">
    <link rel="manifest" href="/manifest.webmanifest"></head><body><div id="root"></div></body></html>`
  const reader = (files) => async (chunk) => {
    if (!(chunk in files)) throw new Error('404 ' + chunk)
    return files[chunk]
  }

  test('scripts are the entry first, then the preloads, and nothing that is not a script', () => {
    expect(entryChunk(html)).toBe('assets/index-ZevruNb3.js')
    expect(linkedScripts(html)).toEqual([
      'assets/index-ZevruNb3.js',
      'assets/rolldown-runtime-Dd404Og2.js',
      'assets/react-DvDNzwtF.js',
      'assets/AuthContext-CGQ5C4xl.js',
    ])
  })

  test('a stamp in a preloaded chunk is found (the Vite 8 layout)', async () => {
    const found = await readBuildStamp(html, reader({
      'assets/index-ZevruNb3.js': 'import"./AuthContext-CGQ5C4xl.js";console.log("no stamp here")',
      'assets/rolldown-runtime-Dd404Og2.js': 'export{}',
      'assets/react-DvDNzwtF.js': 'var version="18.3.1";',
      'assets/AuthContext-CGQ5C4xl.js': 'var build="0.1.0+eb5e013";',
    }))
    expect(found).toEqual({ sha: 'eb5e013', chunk: 'assets/AuthContext-CGQ5C4xl.js', entry: 'assets/index-ZevruNb3.js' })
  })

  test('a stamp in the entry chunk is still found there first (the Vite 5 layout)', async () => {
    const found = await readBuildStamp(html, reader({
      'assets/index-ZevruNb3.js': 'var build="0.1.0+359e4b5";',
      'assets/AuthContext-CGQ5C4xl.js': 'var build="0.1.0+0000000";',
    }))
    expect(found.sha).toBe('359e4b5')
    expect(found.chunk).toBe('assets/index-ZevruNb3.js')
  })

  test('a chunk that cannot be read is skipped, not fatal', async () => {
    const found = await readBuildStamp(html, reader({ 'assets/AuthContext-CGQ5C4xl.js': 'var build="0.1.0+eb5e013";' }))
    expect(found.sha).toBe('eb5e013')
  })

  test('no stamp anywhere is reported as none, with the entry still named for the service-worker check', async () => {
    const found = await readBuildStamp(html, reader({ 'assets/index-ZevruNb3.js': 'var version="18.3.1";' }))
    expect(found).toEqual({ sha: null, chunk: null, entry: 'assets/index-ZevruNb3.js' })
  })

  test('a page with no scripts at all (a login wall, an error page) finds nothing and does not throw', async () => {
    expect(await readBuildStamp('<html><body>Sign in</body></html>', reader({}))).toEqual({ sha: null, chunk: null, entry: null })
  })

  test('check-live.mjs goes through it rather than reading the entry chunk alone', () => {
    const script = readFileSync(root + 'scripts/check-live.mjs', 'utf8')
    expect(script).toMatch(/readBuildStamp\(/)
    expect(script).not.toMatch(/assets\\\/index-/)
  })
})
