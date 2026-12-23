import { test, expect } from '@playwright/test'
import { ID, signInAsStubPlayer } from './stubSupabase.js'

// NOT-55. A manager's Players list is as old as the last time it loaded, so the
// form can open on an out-of-date copy. A save used to send every field back and
// undo whatever had changed since. PlayersSave.test.jsx covers every detail
// against a small database; this is the real client on both phone engines: what
// goes over the wire, and that the warning is on screen beside Save, where the
// next tap replaces somebody else's change. Stubbed Supabase, so it runs in CI.

test.use({ serviceWorkers: 'block' })

async function openJoe(page) {
  const joe = {
    id: '00000000-0000-4000-8000-00000000b0b1', club_id: ID.club, first_name: 'Joe', last_name: 'Morris',
    role: 'player', approved: true, active: true, is_player: true, positions: ['GK'], preferred: null, photo_url: null, requested_teams: [],
    profile_private: { email: 'joe@example.com', phone: '07700 900001', dob: null, ec_name: 'Ann Morris', ec_phone: '07700 900011' },
    team_memberships: [{ team_id: ID.team, teams: { key: 'community', label: 'Community' } }],
  }
  await signInAsStubPlayer(page, {
    profile: { role: 'admin' },
    rpc: (name) => (name === 'payments_release_status' ? { enabled: false } : null),
    getRows: (table, params, rows) => {
      if (table === 'profile_private' && params.has('email')) return [] // nobody else has their email
      return table === 'profiles' && params.get('id') !== `eq.${ID.player}` ? [joe] : rows
    },
  })
  const sent = []
  await page.route(/\/rest\/v1\/(profiles|profile_private|team_memberships)/, (route) => {
    const req = route.request()
    if (['PATCH', 'POST', 'DELETE'].includes(req.method())) sent.push([req.method(), new URL(req.url()).pathname.split('/').pop(), req.postDataJSON()])
    return route.fallback()
  })
  await page.addInitScript(() => localStorage.setItem('mvf:managerView', '1')) // Players is only there in Manager view
  await page.goto('/players')
  await page.getByRole('button', { name: 'Edit Joe Morris' }).click()
  const sheet = page.getByRole('dialog')
  const phone = sheet.locator('.field').filter({ has: page.getByText('Phone', { exact: true }) }).locator('input')
  await expect(phone).toHaveValue('07700 900001') // the form fills just after it appears
  return { joe, sent, sheet, phone, save: sheet.getByRole('button', { name: 'Save changes' }) }
}

test('a save sends only what the manager changed, so a removal since the list loaded stands', async ({ page }) => {
  const { joe, sent, sheet, phone, save } = await openJoe(page)
  joe.active = false // another manager, meanwhile
  await phone.fill('07700 900111')
  await save.click()
  await expect(sheet).toHaveCount(0)
  expect(sent).toEqual([['PATCH', 'profile_private', { phone: '07700 900111' }]])
  await expect(page.getByText('Inactive · 1')).toBeVisible()
})

test('someone else changed the same detail: the first save says so beside Save, the second goes in', async ({ page }) => {
  const { joe, sent, sheet, phone, save } = await openJoe(page)
  joe.profile_private.phone = '07700 900999'
  await phone.fill('07700 900111')
  await save.click()

  const line = sheet.getByRole('alert')
  await expect(line).toHaveText('Phone is now 07700 900999. Save again to replace it.')
  expect(sent).toEqual([])
  // Wherever the form is scrolled to, it is on screen with the button.
  for (const top of [0, 1e6]) {
    await sheet.evaluate((el, y) => { el.scrollTop = y }, top)
    await expect(line).toBeInViewport({ ratio: 1 })
    await expect(save).toBeInViewport({ ratio: 1 })
  }

  await page.waitForTimeout(1000) // it ignores a tap straight after the line appears
  await save.click()
  await expect(sheet).toHaveCount(0)
  expect(sent).toEqual([['PATCH', 'profile_private', { phone: '07700 900111' }]])
})
