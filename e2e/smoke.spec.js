import { test, expect } from '@playwright/test'
import { readBuildStamp, linkedScripts } from '../scripts/build-stamp.mjs'

// No-auth smoke layer — proves the real production bundle boots and renders in a
// browser, and (critically) that a blocked form submit shows a VISIBLE,
// in-viewport error. That last one is a permanent regression guard for the
// "validation error rendered off-screen at the top of a long sheet" class of bug
// that jsdom never caught.

test('the app boots to the sign-in screen', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /notts mvf/i })).toBeVisible()
  await expect(page.getByRole('tab', { name: /join up/i })).toBeVisible()
  await expect(page.getByLabel('Email')).toBeVisible()
  await expect(page.getByRole('button', { name: /forgot password/i })).toBeVisible()
})

// A clean boot: no uncaught page errors and no console errors from OUR code.
// The prod bundle throwing at start-up used to be invisible until a player
// complained (the "Stagger is not defined" class). Browser-generated noise
// (a service-worker update check failing, favicon 404s) is not our code.
test('boots without page errors or console errors', async ({ page }) => {
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (e) => pageErrors.push(String(e?.message ?? e)))
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const t = m.text()
    if (/ServiceWorker|service worker|favicon|net::ERR_|Failed to load resource/i.test(t)) return
    consoleErrors.push(t)
  })
  await page.goto('/')
  await expect(page.getByRole('tab', { name: /join up/i })).toBeVisible()
  await page.waitForTimeout(500) // let any deferred start-up work surface
  expect(pageErrors, 'uncaught page errors').toEqual([])
  expect(consoleErrors, 'console errors').toEqual([])
})

test('register validation surfaces a VISIBLE, in-viewport error', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: /join up/i }).click()
  // Submit with everything empty.
  await page.getByRole('button', { name: /join the squad/i }).click()
  const err = page.getByText(/enter your first name, surname, email, phone and password/i)
  await expect(err).toBeVisible()
  await expect(err).toBeInViewport() // the off-screen-error regression guard
})

test('a player can switch to "supporter" and the team picker disappears', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: /join up/i }).click()
  const squads = page.getByRole('group', { name: 'Requested squads' })
  await expect(squads).toBeVisible()
  await page.getByRole('button', { name: 'Supporter', exact: true }).click()
  await expect(squads).toBeHidden()
})

// playwright.config.js asks for reduced motion so springs and drifts can't leave
// an element "unstable" mid-test. From June it sat in `use` as a bare
// `reducedMotion`, which Playwright Test doesn't recognise and ignored without a
// word, so every run went at full motion. This fails loudly if it lapses again.
test('the suite runs with reduced motion, as playwright.config.js asks', async ({ page }) => {
  await page.goto('/')
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
})

// The live check (scripts/check-live.mjs) finds out which commit is deployed by
// reading the build stamp out of the bundle, and it can only be run against the
// deployed site, after the merge. This asks the same question of the real
// production build here, before it: when a bundler upgrade moved the stamp out
// of the entry chunk, nothing failed until master was already red.
test('the build stamp can be read from the scripts index.html links, as the live check reads it', async ({ request }) => {
  const html = await (await request.get('/')).text()
  expect(linkedScripts(html).length, 'scripts linked from index.html').toBeGreaterThan(0)
  const found = await readBuildStamp(html, async (chunk) => {
    const res = await request.get('/' + chunk)
    if (!res.ok()) throw new Error(`${chunk} → ${res.status()}`)
    return res.text()
  })
  expect(found.sha, 'build stamp in the served bundle').toMatch(/^[0-9a-f]{7}$/)
  expect(found.entry, 'entry chunk').toMatch(/^assets\/.+\.js$/)
})
