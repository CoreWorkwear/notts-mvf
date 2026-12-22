import { describe, test, expect, vi, beforeEach } from 'vitest'
import { act, render as renderView, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'

// The You page's personal fields come from profile_private. ProfileEdit
// initialises its inputs from that row, so opening it before the row has
// loaded shows blank phone/DOB/emergency contact — and a save then WIPES
// them. The edit sheet must be gated on the fetch having succeeded.

const store = vi.hoisted(() => ({
  priv: { email: 'joe@x.com', phone: '07700900000', dob: null, ec_name: null, ec_phone: null },
  privErr: null,
  saveErr: null,
}))
vi.mock('../lib/supabase', () => {
  const q = {
    select: () => q,
    eq: () => q,
    update: () => ({ eq: () => Promise.resolve({ error: store.saveErr }) }),
    maybeSingle: () => Promise.resolve(store.privErr ? { data: null, error: store.privErr } : { data: store.priv, error: null }),
  }
  return { supabase: { from: () => q } }
})
const log = vi.hoisted(() => ({ logError: vi.fn() }))
vi.mock('../lib/logger', () => log)
const release = vi.hoisted(() => ({ enabled: false, error: false, retry: vi.fn() }))
vi.mock('../hooks/usePaymentsRelease', () => ({ usePaymentsRelease: () => release }))
vi.mock('../components/PlayerAccount', () => ({ default: ({ profileId }) => <section aria-label="Player account">Account for {profileId}</section> }))
const who = vi.hoisted(() => ({ account: { approved: true, active: true }, isRealAdmin: false, refreshProfile: vi.fn() }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    profile: { id: 'me', first_name: 'Joe', last_name: 'Bloggs', positions: [], preferred: null, photo_url: null, is_player: true, ...who.account },
    teamKeys: [],
    isRealAdmin: who.isRealAdmin,
    refreshProfile: who.refreshProfile,
  }),
}))
vi.mock('../components/NotificationToggle', () => ({ default: () => null }))
const upload = vi.hoisted(() => ({ props: null }))
vi.mock('../components/ImageUpload', () => ({ default: (props) => { upload.props = props; return <button>{props.label}</button> } }))
const sheet = vi.hoisted(() => ({ props: null }))
vi.mock('../components/ProfileEdit', () => ({ default: (props) => { sheet.props = props; return props.open ? <div data-testid="edit-sheet" /> : null } }))

import Profile from './Profile'
const render = ui => renderView(<MemoryRouter>{ui}</MemoryRouter>)

beforeEach(() => { store.privErr = null; store.saveErr = null; log.logError.mockClear(); who.refreshProfile.mockClear(); who.account = { approved: true, active: true }; who.isRealAdmin = false; upload.props = null; release.enabled = false; release.error = false })

describe('Profile — release gated account placement', () => {
  test('disabled club preserves the original details view', async () => {
    render(<Profile />)
    expect(await screen.findByText('joe@x.com')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Player account' })).not.toBeInTheDocument()
  })
  test('enabled club shows the own account immediately after badges and before private details', async () => {
    release.enabled = true; who.isRealAdmin = true
    render(<Profile />)
    const badge = screen.getByText('Manager')
    const account = screen.getByRole('region', { name: 'Player account' })
    const details = screen.getByRole('link', { name: 'Edit details' })
    expect(badge.parentElement.nextElementSibling).toBe(account)
    expect(account.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(account).toHaveTextContent('Account for me')
  })
  test.each([true, false])('non-playing member with manager=%s has no own account', async isManager => {
    release.enabled = true; who.isRealAdmin = isManager; who.account.is_player = false
    render(<Profile />)
    expect(screen.getByRole('link', { name: 'Edit details' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Player account' })).not.toBeInTheDocument()
  })
})

describe('Profile — avatar uploads go to the per-user folder (media policy: players/<uid>/…)', () => {
  test('ImageUpload is given players/<profile id>, not the shared players folder', async () => {
    render(<Profile />)
    expect(upload.props.folder).toBe('players/me')
  })

  test('a bootstrapped manager can upload to their own folder without a player approval flag', async () => {
    who.account = { approved: false, active: true }
    who.isRealAdmin = true
    render(<Profile />)
    await waitFor(() => expect(screen.getByText('joe@x.com')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /add your photo/i })).toBeInTheDocument()
    expect(upload.props.folder).toBe('players/me')
  })
})

describe('Profile — the edit sheet is gated on the private row (data-loss guard)', () => {
  test('when the private-row fetch failed, Edit pops a toast and does NOT open the sheet', async () => {
    store.privErr = { message: 'boom' }
    render(<Profile />)
    await userEvent.click(screen.getByRole('button', { name: /edit your details/i }))

    // Old code opened the sheet with blank fields — a save wiped phone/DOB/EC.
    expect(screen.queryByTestId('edit-sheet')).toBeNull()
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't load your details/i)
  })

  test('once the private row has loaded, Edit opens', async () => {
    render(<Profile />)
    await waitFor(() => expect(screen.getByText('joe@x.com')).toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: /edit your details/i }))
    expect(screen.getByTestId('edit-sheet')).toBeInTheDocument()
  })
})

// Storage only takes a headshot from an approved, active member (0030/0031).
// The button was offered to everyone, and a pending sign-up who used it got the
// raw "new row violates row-level security policy" back.
describe('Profile — the photo upload is for signed-off members', () => {
  test('a signed-off member is offered it', () => {
    render(<Profile />)
    expect(screen.getByRole('button', { name: /add your photo/i })).toBeInTheDocument()
  })

  test('awaiting sign-off: no button, and a line saying when it opens', () => {
    who.account = { approved: false, active: true }
    render(<Profile />)
    expect(screen.queryByRole('button', { name: /add your photo/i })).toBeNull()
    expect(screen.getByText(/photo upload requires manager approval/i)).toBeInTheDocument()
  })

  test('an inactive account is not offered it either', () => {
    who.account = { approved: true, active: false }
    render(<Profile />)
    expect(screen.queryByRole('button', { name: /add your photo/i })).toBeNull()
  })
})

// NOT-53. Set to Inactive while You is open: the database refuses what they save,
// and only reading the account again tells the page why.
describe('Profile: a save refused because the account is now Inactive', () => {
  const REFUSED = { code: '42501', message: 'new row violates row-level security policy for table "profiles"' }

  test('the edit sheet and the photo can both read the account again', () => {
    render(<Profile />)
    expect(sheet.props.onRefused).toBe(who.refreshProfile)
    expect(upload.props.onRefused).toBe(who.refreshProfile)
    expect(upload.props.account).toMatchObject({ id: 'me', active: true })
  })

  test('a refused photo goes back to the uploader to explain, and is logged', async () => {
    store.saveErr = REFUSED
    render(<Profile />)
    await expect(upload.props.onUploaded('https://cdn/new.png')).rejects.toBe(REFUSED)
    expect(log.logError.mock.calls).toEqual([['write', REFUSED, { op: 'avatar' }]])
    expect(who.refreshProfile).not.toHaveBeenCalled() // the uploader does that, once
  })

  test('a photo that fails for any other reason is still explained on the page', async () => {
    store.saveErr = { message: 'odd' }
    render(<Profile />)
    await act(() => upload.props.onUploaded('https://cdn/new.png'))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save your photo. Try again.")
  })
})
