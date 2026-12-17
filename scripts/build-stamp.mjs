// Where the build stamp is, given the page that was served.
//
// The stamp is "<version>+<short sha>" (vite.config.js → __APP_VERSION__). It is
// compiled into whichever chunk holds src/lib/logger.js, and the bundler decides
// which chunk that is. Up to Vite 5 it was the entry chunk, and check-live.mjs
// read only that. Vite 8 (Rolldown) moved it to a shared chunk index.html
// preloads, so the first deploy after the upgrade served the right build and
// still failed the live check with "could not read a build stamp".
//
// So: read every script index.html links, entry first, and stop at the first
// stamp. No fetch in here; the caller says how a path is read, which is what
// lets the unit test and the Playwright smoke test use the same code as the
// live check.

const STAMP = /\d+\.\d+\.\d+\+([0-9a-f]{7})\b/

// The entry chunk: the one <script type="module" src> in index.html. The
// service-worker check uses it too (sw.js must precache this build's entry).
export function entryChunk(html) {
  return html.match(/<script[^>]+src="\/?(assets\/[^"]+\.js)"/)?.[1] ?? null
}

// Every script index.html asks the browser for: the entry, then its
// modulepreloads, in document order, without repeats.
export function linkedScripts(html) {
  const preloads = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]*>/g)]
    .map((m) => m[0].match(/href="\/?(assets\/[^"]+\.js)"/)?.[1])
    .filter(Boolean)
  const entry = entryChunk(html)
  return [...new Set([...(entry ? [entry] : []), ...preloads])]
}

// read(path) resolves to that script's text. A script that cannot be read is
// skipped: the stamp may still be in another one.
export async function readBuildStamp(html, read) {
  const entry = entryChunk(html)
  for (const chunk of linkedScripts(html)) {
    let js = ''
    try { js = await read(chunk) } catch { continue }
    const sha = String(js ?? '').match(STAMP)?.[1]
    if (sha) return { sha, chunk, entry }
  }
  return { sha: null, chunk: null, entry }
}
