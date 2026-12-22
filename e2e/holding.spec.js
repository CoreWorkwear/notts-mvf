import { test, expect } from '@playwright/test'
import { STUB, signInAsStubPlayer } from './stubSupabase.js'

// Migration 0039: an account the manager hasn't signed off (player or
// supporter), or one that's been switched off, can read nothing club-wide. The
// app must show it the holding screen, not a shell full of empty lists and
// failed loads, and must not even ask for club data. Runs against the stubbed
// Supabase, so it needs no creds and runs in CI on both engines.

test.use({ serviceWorkers: 'block' })

// Club tables a held account must never request. Its own profile (and, via
// AuthContext, its own private row and memberships) is fine.
const CLUB_TABLES = ['fixtures', 'results', 'seasons', 'teams', 'availability', 'lineups', 'announcements', 'sponsors', 'competitions', 'opponents', 'payments', 'training_sessions', 'training_notices']

for (const [label, profile, headline] of [
  ['a pending player', { approved: false }, 'Awaiting manager sign-off'],
  ['a pending supporter', { approved: false, is_player: false }, 'Awaiting manager sign-off'],
  ['a switched-off player', { active: false }, 'Account inactive'],
]) {
  test(`${label} gets the holding screen and asks for no club data`, async ({ page }) => {
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    const seen = await signInAsStubPlayer(page, { profile })

    await page.goto('/fixtures')
    await expect(page.getByRole('heading', { name: headline })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
    await expect(page.locator('.bottom-nav')).toHaveCount(0)
    if (profile.is_player === false) await expect(page.getByText('Supporter', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Check again' }).click()
    await expect(page.getByRole('heading', { name: headline })).toBeVisible()

    expect(seen.filter((t) => CLUB_TABLES.includes(t))).toEqual([])
    expect(errors).toEqual([])
  })
}

// NOT-53. Set to Inactive while the app is open, so You is still on screen. The
// database refuses the save (migration 0062, proved by T52 in rls_test.sql);
// this is what the person sees. A player or supporter is moved to the holding
// screen. A manager is never held (holdingStatus), so the page has to say it.
const refused = (route, message) => route.fulfill({
  status: 403, headers: { 'access-control-allow-origin': '*' }, json: { code: '42501', statusCode: '403', error: 'Unauthorized', details: null, hint: null, message },
})

async function openYou(page, profile) {
  const account = { active: true }
  await signInAsStubPlayer(page, {
    profile,
    rpc: (name) => (name === 'payments_release_status' ? { enabled: false } : null), // player accounts off, as for anyone removed (0045)
    getRows: (table, _params, rows) => {
      if (account.active) return rows
      if (table === 'profiles') return rows.map((r) => ({ ...r, active: false }))
      return table === 'clubs' ? [] : rows // they can no longer read the club (0039)
    },
  })
  const writes = []
  await page.route(/\/rest\/v1\/(profiles|profile_private)\?/, (route) => {
    const req = route.request()
    if (req.method() !== 'PATCH') return route.fallback()
    const table = new URL(req.url()).pathname.split('/').pop()
    writes.push(table)
    return account.active ? route.fallback() : refused(route, `new row violates row-level security policy for table "${table}"`)
  })
  await page.route(/\/storage\/v1\/object\/media\//, (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    writes.push('photo')
    return account.active ? route.fallback() : refused(route, 'new row violates row-level security policy')
  })
  await page.goto('/you')
  return { account, writes }
}

// The sheet will not open until the private details are in, and fills its fields
// just after it appears. Typing before then lands beside what it fills in.
async function openDetails(page) {
  await expect(page.getByText(STUB.phone)).toBeVisible()
  await page.getByRole('button', { name: 'Edit your details' }).click()
  const sheet = page.getByRole('dialog')
  const phone = sheet.getByLabel('Phone', { exact: true })
  await expect(phone).toHaveValue(STUB.phone)
  return { sheet, phone, save: sheet.getByRole('button', { name: 'Save changes' }) }
}

test('a player set to Inactive with the form open lands on the holding screen, and saves again once brought back', async ({ page }) => {
  const { account, writes } = await openYou(page, {})
  const form = await openDetails(page)
  await form.phone.fill('07700 900066')
  account.active = false
  await form.save.click()
  await expect(page.getByRole('heading', { name: 'Account inactive' })).toBeVisible()
  await expect(page.getByText('Contact your manager', { exact: true })).toBeVisible()
  await expect(page.locator('.bottom-nav')).toHaveCount(0)
  expect(writes).toEqual(['profiles']) // refused there, so the contact details were never sent

  account.active = true
  await page.getByRole('button', { name: 'Check again' }).click()
  await (await openDetails(page)).save.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(writes).toEqual(['profiles', 'profiles', 'profile_private'])
})

test('a player set to Inactive who picks a new photo lands on the holding screen too', async ({ page }) => {
  const { account, writes } = await openYou(page, {})
  await expect(page.getByRole('button', { name: 'Add your photo' })).toBeVisible()
  account.active = false
  await page.locator('input[type=file]').setInputFiles('public/pwa-192x192.png')
  await expect(page.getByRole('heading', { name: 'Account inactive' })).toBeVisible()
  expect(writes).toEqual(['photo']) // storage said no, so the profile was never touched
})

test('a manager set to Inactive with the form open is told so, and keeps the form and what they typed', async ({ page }) => {
  const { account, writes } = await openYou(page, { role: 'admin' })
  const form = await openDetails(page)
  await form.phone.fill('07700 900066')
  account.active = false
  await form.save.click()
  await expect(page.getByRole('alert')).toContainText('Account inactive. Contact your manager.')
  await expect(form.sheet).toBeVisible()
  await expect(form.phone).toHaveValue('07700 900066')
  await expect(form.save).toBeEnabled()
  await expect(page.getByText(/row-level security/)).toHaveCount(0)
  expect(writes).toEqual(['profiles'])
})
