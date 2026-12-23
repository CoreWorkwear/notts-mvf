import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
const state = vi.hoisted(() => ({ profile: {}, upload: null, update: vi.fn(), refresh: vi.fn(), error: null, logError: vi.fn() }))
vi.mock('../lib/logger', () => ({ logError: state.logError }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ profile: state.profile, teamKeys: ['xl'], isRealAdmin: false, refreshProfile: state.refresh }) }))
vi.mock('../lib/supabase', () => ({ supabase: { from: () => ({ update: payload => { state.update(payload); return { eq: async () => ({ error: state.error }) } } }) } }))
vi.mock('./ImageUpload', () => ({ default: props => { state.upload = props; return <button>{props.label}</button> } }))
vi.mock('./PlayerAccount', () => ({ default: () => <section aria-label="Player account">Balance and statement</section> }))
vi.mock('./NotificationToggle', () => ({ default: () => <button>Notifications on</button> }))
vi.mock('./FeelSettings', () => ({ default: () => <button>Touch feedback</button> }))
vi.mock('./InstallPrompt', () => ({ default: () => null }))
import ProfileOverview from './ProfileOverview'
beforeEach(() => { state.profile = { id: 'me', first_name: 'Joe', last_name: 'Bloggs', photo_url: null, is_player: true, approved: true, active: true }; state.error = null; state.update.mockClear(); state.refresh.mockReset(); state.logError.mockClear() })
const view = () => render(<MemoryRouter><ProfileOverview /></MemoryRouter>)

test('one identity, compact photo control, account order and collapsed settings', () => {
  view()
  expect(screen.getByLabelText('Initials JB')).toBeInTheDocument()
  expect(state.upload.compact).toBe(true)
  expect(state.upload.folder).toBe('players/me')
  expect(screen.getByRole('button', { name: 'Add photo' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Edit details' })).toHaveAttribute('href', '/you/details')
  expect(screen.getByText('App settings').closest('details')).not.toHaveAttribute('open')
  expect(screen.getByRole('button', { name: 'Notifications on' })).toBeInTheDocument()
  expect(screen.queryByText('Phone')).not.toBeInTheDocument()
})

test('header name save only updates first name and surname and refreshes the heading', async () => {
  view()
  await userEvent.click(screen.getByRole('button', { name: 'Edit name' }))
  await userEvent.clear(screen.getByLabelText('First name'))
  await userEvent.type(screen.getByLabelText('First name'), 'Sam')
  await userEvent.click(screen.getByRole('button', { name: 'Save name' }))
  expect(await screen.findByRole('heading', { name: 'Sam Bloggs' })).toBeInTheDocument()
  expect(state.update).toHaveBeenCalledWith({ first_name: 'Sam', last_name: 'Bloggs' })
  expect(state.refresh).toHaveBeenCalled()
})

test('pending member keeps their identity without an upload control', () => {
  state.profile.approved = false
  view()
  expect(screen.queryByRole('button', { name: 'Add photo' })).not.toBeInTheDocument()
  expect(screen.getByText('Photo upload requires manager approval.')).toBeInTheDocument()
})

// NOT-53. Refused by the database: the account was set to Inactive while this
// page was open, or the sign-in lapsed. Both are 42501, so the account is read
// again before the page says which. The read lands mid-save, as it really does.
const saveNameAs = async (first) => {
  await userEvent.click(screen.getByRole('button', { name: 'Edit name' }))
  await userEvent.clear(screen.getByLabelText('First name'))
  await userEvent.type(screen.getByLabelText('First name'), first)
  await userEvent.click(screen.getByRole('button', { name: 'Save name' }))
}

test('a name refused because the account is now Inactive says so, and keeps the form and the old heading', async () => {
  state.error = { code: '42501', details: null, hint: null, message: 'new row violates row-level security policy for table "profiles"' }
  state.refresh.mockImplementation(async () => { state.profile = { ...state.profile, active: false } })
  view()
  await saveNameAs('Sam')
  expect(await screen.findByRole('alert')).toHaveTextContent('Account inactive. Contact your manager.')
  expect(screen.getByRole('heading', { name: 'Joe Bloggs' })).toBeInTheDocument()
  expect(screen.getByLabelText('First name')).toHaveValue('Sam')
  expect(state.logError.mock.calls).toEqual([['write', state.error, { op: 'profileName' }]])
})

test('the photo control can read the account again, and always has the account as it is now', () => {
  view()
  expect(state.upload.account).toBe(state.profile)
  expect(state.upload.onRefused).toBe(state.refresh)
})

test('a name refused because the sign-in lapsed never calls an active account inactive', async () => {
  state.error = { code: '42501', details: null, hint: null, message: 'permission denied for table profiles' }
  view()
  await saveNameAs('Sam')
  expect(await screen.findByRole('alert')).toHaveTextContent('Permission denied.')
  expect(document.body).not.toHaveTextContent(/account inactive/i)
  expect(state.refresh).toHaveBeenCalledTimes(1)
})
