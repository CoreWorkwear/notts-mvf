import { useState } from 'react'
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// Records every update as [table, payload, eqArgs] so the tests can assert the
// PII split: squad-visible fields → profiles, personal fields → profile_private.
// `errors` is what the database answers for a table: null saves, anything else is
// handed back as { error }, the way supabase-js does.
const h = vi.hoisted(() => ({ calls: [], errors: {}, rereads: 0, logError: vi.fn() }))
vi.mock('../lib/logger', () => ({ logError: h.logError }))
vi.mock('../lib/supabase', () => ({
  supabase: {
    from: (table) => ({
      update: (payload) => ({ eq: (...eqArgs) => { h.calls.push([table, payload, eqArgs]); return Promise.resolve({ error: h.errors[table] ?? null }) } }),
    }),
  },
}))

import ProfileEdit from './ProfileEdit'

const PROFILE = {
  id: 'me', first_name: 'Joe', last_name: 'Bloggs', email: 'joe@x.com',
  phone: '07700900000', dob: '1990-05-01', positions: ['CB'], preferred: 'CB', ec_name: null, ec_phone: null,
}

beforeEach(() => { h.calls.length = 0; h.errors = {}; h.rereads = 0; h.logError.mockClear() })

describe('ProfileEdit (player self-edit)', () => {
  test('shows your details but NOT an email field — email is the account anchor', () => {
    render(<ProfileEdit open profile={PROFILE} onClose={() => {}} onSaved={() => {}} />)
    expect(screen.getByDisplayValue('Joe')).toBeInTheDocument()
    expect(screen.getByDisplayValue('07700900000')).toBeInTheDocument()
    // no editable email input
    expect(screen.queryByDisplayValue('joe@x.com')).toBeNull()
    expect(screen.getByText(/only a manager can change your sign-in email/i)).toBeInTheDocument()
  })

  test('saving splits the write: squad fields → profiles, PII → profile_private (never email/role/approval)', async () => {
    const onSaved = vi.fn(); const onClose = vi.fn()
    render(<ProfileEdit open profile={PROFILE} onClose={onClose} onSaved={onSaved} />)
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0))

    const prof = h.calls.find((c) => c[0] === 'profiles')
    expect(prof).toBeTruthy()
    expect(prof[1]).toMatchObject({ first_name: 'Joe', last_name: 'Bloggs', preferred: 'CB' })
    // PII and privileged/account columns must never hit the club-readable table
    for (const k of ['phone', 'dob', 'ec_name', 'ec_phone', 'email', 'role', 'active', 'approved', 'is_player', 'club_id']) {
      expect(k in prof[1]).toBe(false)
    }
    expect(prof[2]).toEqual(['id', 'me'])

    const priv = h.calls.find((c) => c[0] === 'profile_private')
    expect(priv).toBeTruthy()
    expect(priv[1]).toMatchObject({ phone: '07700900000', dob: '1990-05-01' })
    expect('email' in priv[1]).toBe(false) // email is the login — the manager changes it
    expect(priv[2]).toEqual(['profile_id', 'me'])
    expect(onSaved).toHaveBeenCalled()
  })

  test('a required field cleared blocks the save (no write)', async () => {
    render(<ProfileEdit open profile={PROFILE} onClose={() => {}} onSaved={() => {}} />)
    await userEvent.clear(screen.getByDisplayValue('Joe')) // first name
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(h.calls.length).toBe(0)
  })
})

// NOT-53. Someone set to Inactive while they have this form open. The database
// refuses the save (migration 0062) and the form has to say why.
//
// Both of these come back as 42501: a rule turning the save down, and a sign-in
// that has lapsed, so the request went out as nobody. Only reading the account
// again tells them apart.
const REFUSED = { code: '42501', details: null, hint: null, message: 'new row violates row-level security policy for table "profiles"' }
const LAPSED = { code: '42501', details: null, hint: null, message: 'permission denied for table profiles' }

// The page around the form. It starts Active, as it was when the form opened;
// `reread` is what the account says when it is read again, or null if that read
// fails and the page keeps what it had. Starting Inactive would prove nothing:
// the save handler holds the account it started with.
function Page({ reread, ...props }) {
  const [profile, setProfile] = useState({ ...PROFILE, active: true })
  return <ProfileEdit open profile={profile} onClose={() => {}} onSaved={() => {}} {...props}
    onRefused={async () => { h.rereads++; if (reread) setProfile((p) => ({ ...p, ...reread })) }} />
}
const save = () => userEvent.click(screen.getByRole('button', { name: /save changes/i }))

describe('ProfileEdit: a save the database refuses', () => {
  test.each(['sheet', 'details'])('%s: set to Inactive since it opened, it says so and keeps what they typed', async (mode) => {
    h.errors.profiles = REFUSED
    const onClose = vi.fn(); const onSaved = vi.fn()
    render(<Page mode={mode} reread={{ active: false }} onClose={onClose} onSaved={onSaved} />)
    await userEvent.clear(screen.getByLabelText('Phone'))
    await userEvent.type(screen.getByLabelText('Phone'), '07700900066')
    await save()
    expect(await screen.findByRole('alert')).toHaveTextContent('Account inactive. Contact your manager.')
    expect(document.body).not.toHaveTextContent(/row-level security/i)
    expect(screen.getByLabelText('Phone')).toHaveValue('07700900066')
    expect(onClose).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(h.calls.map((c) => c[0])).toEqual(['profiles']) // it does not go on to the contact details
    expect(h.rereads).toBe(1)
  })

  test('removed between the two saves: the contact details are refused, and it says so', async () => {
    h.errors.profile_private = { ...REFUSED, message: 'new row violates row-level security policy for table "profile_private"' }
    const onClose = vi.fn()
    render(<Page reread={{ active: false }} onClose={onClose} />)
    await save()
    expect(await screen.findByRole('alert')).toHaveTextContent('Account inactive. Contact your manager.')
    expect(h.calls.map((c) => c[0])).toEqual(['profiles', 'profile_private'])
    expect(onClose).not.toHaveBeenCalled()
  })

  test.each([
    ['the account still reads Active', { active: true }],
    ['the account cannot be read again', null],
  ])('refused, but %s: it never calls an active account inactive', async (_, reread) => {
    h.errors.profiles = LAPSED
    render(<Page reread={reread} />)
    await save()
    expect(await screen.findByRole('alert')).toHaveTextContent('Permission denied.')
    expect(document.body).not.toHaveTextContent(/account inactive/i)
    expect(h.rereads).toBe(1)
  })

  test('a refused save reaches Diagnostics, so a rule that is too tight does not go unseen', async () => {
    h.errors.profiles = REFUSED
    render(<Page reread={{ active: false }} />)
    await save()
    await screen.findByRole('alert')
    expect(h.logError.mock.calls).toEqual([['write', REFUSED, { op: 'profileEdit' }]])
  })

  // The form used to show the database's own words, which at least left a clue.
  test('an unexpected failure reads plainly to them and in full to Diagnostics', async () => {
    h.errors.profiles = { code: 'PGRST204', message: "Could not find the 'preferred' column of 'profiles' in the schema cache" }
    render(<Page reread={{ active: false }} />)
    await save()
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save your details. Try again.")
    expect(h.logError.mock.calls).toEqual([['write', h.errors.profiles, { op: 'profileEdit' }]])
    expect(h.rereads).toBe(0)
  })

  test('no connection: it says so, and neither reads the account again nor logs it', async () => {
    h.errors.profiles = new TypeError("You're offline. Connect and try again.")
    render(<Page reread={{ active: false }} />)
    await save()
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection failed. Check your connection and try again.')
    expect(h.rereads).toBe(0)
    expect(h.logError).not.toHaveBeenCalled()
  })
})
