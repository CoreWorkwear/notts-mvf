/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

// "<pkg version>+<short sha>" baked into the bundle as __APP_VERSION__. Every
// client_errors row carries it (src/lib/logger.js), so Diagnostics can tell a
// crash on a stale cached build from one on the current deploy. Cloudflare
// Pages exposes the sha as CF_PAGES_COMMIT_SHA; locally we ask git.
function buildStamp() {
  let version = '0.0.0'
  try { version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version ?? version } catch { /* keep */ }
  let sha = (process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA || '').slice(0, 7)
  if (!sha) {
    try { sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch { sha = 'local' }
  }
  return `${version}+${sha}`
}

// Installable PWA on Cloudflare Pages (HANDOVER §8.13 / BUILD-LIST C): manifest,
// crest icons, service worker (offline app shell), user-accepted updates.
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // 'prompt' (not autoUpdate): a new build installs in the background and
      // WAITS. autoUpdate reloaded the page mid-launch on the first open after
      // every deploy — the cold-start "hang". We surface a quiet "Refresh"
      // prompt instead (main.jsx + UpdatePrompt); tapping it posts SKIP_WAITING
      // and reloads only the document that accepted.
      registerType: 'prompt',
      injectRegister: false, // we register manually in main.jsx to poll for updates
      includeAssets: ['icon.svg', 'apple-touch-icon.png', 'favicon.png'],
      manifest: {
        name: 'Nottinghamshire MvF',
        short_name: 'Notts MvF',
        description: 'Fixtures, availability, results and stats for Nottinghamshire MvF.',
        theme_color: '#F2F0E9',
        background_color: '#F2F0E9',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}', 'font-licences/*.txt'],
        // The not-found page for missing /assets/* files (public/assets/404.html)
        // must never be precached, or the SW would serve it as a 200.
        globIgnores: ['**/assets/404.html'],
        navigateFallback: '/index.html',
        // Supabase API/auth is always network — never serve it from the SW cache.
        navigateFallbackDenylist: [/^\/rest\//, /^\/auth\//],
        cleanupOutdatedCaches: true,
        importScripts: ['/push-sw.js', '/previous-assets.js'],
        // Precache routes get first refusal. An older open document may still
        // request its own hashed modules after a different tab accepted.
        runtimeCaching: [{
          urlPattern: ({ sameOrigin, url }) => sameOrigin && /^\/assets\/[^/]+-[\w-]{8,}\.(js|css)$/.test(url.pathname),
          handler: async ({ request }) => (await caches.match(request, { cacheName: 'mvf-previous-assets' })) ?? fetch(request),
        }],
      },
      devOptions: { enabled: false },
    }),
  ],
  build: {
    // The oldest browsers the bundle is written for. This is the default Vite
    // had up to version 6 and what this app has always shipped; from Vite 7 the
    // default is Safari/iOS 16.4 and Chrome 111, which would quietly drop a
    // player on an older phone. Raising the floor is a club decision, not a
    // side effect of a tooling upgrade. CSS is lowered to the same floor.
    target: ['es2020', 'edge88', 'firefox78', 'chrome87', 'safari14'],
    // Vite 8 minifies CSS with Lightning CSS by default. At the floor above it
    // also rewrites the stylesheet (logical properties, container queries,
    // light-dark()), and vitest runs with css: false, so nothing but the eye
    // would catch a layout slip. esbuild is what minified the CSS before the
    // upgrade; keeping it keeps the stylesheet the same. Vite no longer ships
    // esbuild, hence the devDependency.
    cssMinify: 'esbuild',
    rolldownOptions: {
      output: {
        // Vendor libraries in their own chunks: a deploy that only touches app
        // code no longer invalidates ~500 kB of unchanged vendor bytes in the
        // PWA precache, and the browser parses them in parallel.
        //
        // Vite 8 bundles with Rolldown, which refuses the old object form of
        // `manualChunks` outright. Groups match on the module path instead of
        // the package name, and each takes its matches' own dependencies with
        // it. Order matters: react comes first so the other two cannot claim it.
        codeSplitting: {
          groups: [
            { name: 'react', test: /[\\/]node_modules[\\/](?:react|react-dom|react-router|react-router-dom|scheduler)[\\/]/ },
            { name: 'supabase', test: /[\\/]node_modules[\\/]@supabase[\\/]/ },
            { name: 'motion', test: /[\\/]node_modules[\\/](?:framer-motion|motion-dom|motion-utils)[\\/]/ },
          ],
        },
      },
    },
  },
  define: { __APP_VERSION__: JSON.stringify(buildStamp()) },
  server: { port: Number(process.env.PORT) || 5173 },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test/setup.js',
    css: false,
    // Hermetic: the real Supabase client throws at import without these, and a
    // handful of suites import it. Placeholders only when the shell/.env has
    // not set real ones; nothing in the suite makes a network call.
    env: {
      VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL || 'https://placeholder.supabase.co',
      VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY || 'placeholder-anon-key',
    },
    // Keep vitest to src unit/component tests — the e2e/*.spec.js Playwright
    // tests run under a separate runner (npm run test:e2e).
    // The Edge Functions' pure decision logic lives in plain-JS modules under
    // supabase/functions/_shared so it can be tested here without Deno.
    include: ['src/**/*.test.{js,jsx}', 'supabase/functions/_shared/**/*.test.js'],
    // Coverage is a regression floor, not a target: the thresholds sit just
    // under where the suite is today so a change that drops coverage fails
    // loudly (npm run test:coverage). Raise them as coverage grows.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{js,jsx}'],
      exclude: ['src/**/*.test.{js,jsx}', 'src/test/**', 'src/main.jsx'],
      reporter: ['text-summary', 'html', 'lcov'],
      reportsDirectory: './coverage',
      // Measured 2026-12-17 on Vitest 5: lines 85.1 / statements 80.8 /
      // functions 75.3 / branches 75.6. The floor sits a couple of points
      // under each, except branches, which is held at the 74 it already was.
      //
      // These are not comparable with figures from before that date. Vitest 4
      // changed how the v8 provider counts: it now reads the source's own
      // syntax tree, so a file no test loads counts every branch it really has
      // (Fees.jsx: 47) where it used to count as one. On the same code and the
      // same tests, branches read 81.0 before and 72.1 after.
      thresholds: { lines: 83, statements: 78, functions: 73, branches: 74 },
    },
  },
})
