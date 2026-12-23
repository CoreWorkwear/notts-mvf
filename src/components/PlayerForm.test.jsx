import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PlayerForm from './PlayerForm'
import { MIN_PASSWORD } from '../lib/constants'
import { uploadMedia, saveProfilePhoto } from '../lib/storage'

const h = vi.hoisted(() => ({ calls: [], invokeResult: null, latest: null }))
vi.mock('../lib/storage', () => ({
  uploadMedia: vi.fn(async (_file, folder) => 'https://x.supabase.co/storage/v1/object/public/media/' + folder + '/new.webp'),
  saveProfilePhoto: vi.fn(async () => ({ error: null })),
}))
vi.mock('../lib/supabase', () => {
  const qb = (table) => {
    const b = { then: (r) => Promise.resolve({ data: [], error: null }).then(r) }
    ;['select', 'eq', 'neq', 'in', 'order', 'retry'].forEach((m) => { b[m] = () => b })
    b.update = (payload) => { h.calls.push(['update', table, payload]); return b }
    b.delete = () => { h.calls.push(['delete', table]); return b }
    b.insert = (rows) => { h.calls.push(['insert', table, rows]); return b }
    // The look at the player as they are now, before an edit is saved.
    b.maybeSingle = async () => ({ data: h.latest, error: null })
    return b
  }
  return {
    supabase: {
      from: (t) => qb(t),
      auth: { resetPasswordForEmail: () => Promise.resolve({ error: null }) },
      functions: { invoke: (name, opts) => { h.calls.push(['invoke', name, opts]); return Promise.resolve(h.invokeResult ?? { data: { ok: true }, error: null }) } },
    },
  }
})

const TEAMS = [{ id: 't-xl', key: 'xl', label: 'XL 11s' }, { id: 't-co', key: 'community', label: 'Community' }]
const PLAYER = {
  id: 'p1', first_name: 'Joe', last_name: 'Morris', email: 'joe@notts.test', phone: '07700900000',
  dob: null, ec_name: null, ec_phone: null, positions: [], preferred: null,
  role: 'player', active: true, teamKeys: ['xl'], teamIds: ['t-xl'],
}

// The same player as the database has them: nobody else has changed anything.
// (Players.jsx with a changed one is PlayersSave.test.jsx.)
const inDatabase = ({ email, phone, dob, ec_name, ec_phone, teamIds, ...p }) => ({
  ...p, profile_private: { email, phone, dob, ec_name, ec_phone }, team_memberships: teamIds.map((team_id) => ({ team_id, teams: null })),
})

beforeEach(() => { h.calls.length = 0; h.invokeResult = null; h.latest = inDatabase(PLAYER) })

describe('PlayerForm', () => {
  test('the membership chip and signup request use the official squad name', async () => {
    const player = { ...PLAYER, requested_teams: ['xl'] }
    render(<PlayerForm open onClose={() => {}} onSaved={() => {}} player={player} teams={TEAMS} currentUserId="admin" />)
    const firstTeam = screen.getByRole('button', { name: '1st Team' })
    expect(firstTeam).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(firstTeam)
    expect(screen.getByText('Requested squad · 1st Team')).toBeInTheDocument()
    expect(screen.queryByText(/XL 11s/)).toBeNull()
  })

  test('edit splits the save: squad fields → profiles, PII → profile_private', async () => {
    const onSaved = vi.fn()
    render(<PlayerForm open onClose={() => {}} onSaved={onSaved} player={PLAYER} teams={TEAMS} currentUserId="admin" />)

    const firstName = screen.getByDisplayValue('Joe')
    await userEvent.clear(firstName)
    await userEvent.type(firstName, 'Joey')
    const phone = screen.getByDisplayValue('07700900000')
    await userEvent.clear(phone)
    await userEvent.type(phone, '07700900555')
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const upd = h.calls.find((c) => c[0] === 'update' && c[1] === 'profiles')
    expect(upd).toBeTruthy()
    // PII never hits the club-readable table, and neither table is sent
    // anything the manager didn't change (NOT-55).
    expect(upd[2]).toEqual({ first_name: 'Joey' })
    const pv = h.calls.find((c) => c[0] === 'update' && c[1] === 'profile_private')
    expect(pv).toBeTruthy()
    expect(pv[2]).toEqual({ phone: '07700900555' })
  })

  test('an admin cannot demote or deactivate their own row', async () => {
    render(<PlayerForm open onClose={() => {}} onSaved={() => {}} player={{ ...PLAYER, role: 'admin' }} teams={TEAMS} currentUserId="p1" />)
    expect(screen.getByText(/can't change your own role/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Active' })).toBeDisabled()
  })

  test('admin can permanently delete another player (calls the delete function)', async () => {
    const onSaved = vi.fn()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<PlayerForm open onClose={() => {}} onSaved={onSaved} player={PLAYER} teams={TEAMS} currentUserId="admin" />)

    await userEvent.click(screen.getByRole('button', { name: /delete permanently/i }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const inv = h.calls.find((c) => c[0] === 'invoke' && c[1] === 'admin-delete-player')
    expect(inv).toBeTruthy()
    expect(inv[2]).toMatchObject({ body: { id: 'p1' } })
    confirmSpy.mockRestore()
  })

  // The account is gone but its photo files are not: that must not read as a
  // clean success, or nobody ever clears them out of the public bucket.
  test('a delete that left photo files behind says so instead of closing quietly', async () => {
    h.invokeResult = { data: { ok: true, warning: 'Player deleted, but their photo files could not all be removed.' }, error: null }
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const onSaved = vi.fn(); const onClose = vi.fn()
    render(<PlayerForm open onClose={onClose} onSaved={onSaved} player={PLAYER} teams={TEAMS} currentUserId="admin" />)
    await userEvent.click(screen.getByRole('button', { name: /delete permanently/i }))
    expect(await screen.findByText(/photo files could not all be removed/i)).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  // A flat players/<file> has no owner in its name, so it could never be found
  // again to remove. The manager's upload goes where the player's own would.
  test("a manager's headshot upload lands in the player's own folder and clears the one it replaces", async () => {
    const player = { ...PLAYER, photo_url: 'https://x.supabase.co/storage/v1/object/public/media/players/p1/old.webp' }
    const { container } = render(<PlayerForm open onClose={() => {}} onSaved={() => {}} player={player} teams={TEAMS} currentUserId="admin" />)
    const file = new File(['x'], 'head.jpg', { type: 'image/jpeg' })
    await userEvent.upload(container.querySelector('input[type=file]'), file)
    await waitFor(() => expect(saveProfilePhoto).toHaveBeenCalled())
    expect(uploadMedia).toHaveBeenCalledWith(file, 'players/p1', { maxDim: 512 })
    expect(saveProfilePhoto).toHaveBeenCalledWith('p1', 'https://x.supabase.co/storage/v1/object/public/media/players/p1/new.webp', player.photo_url)
  })

  test('the permanent-delete button is hidden on your own row', () => {
    render(<PlayerForm open onClose={() => {}} onSaved={() => {}} player={{ ...PLAYER, role: 'admin' }} teams={TEAMS} currentUserId="p1" />)
    expect(screen.queryByRole('button', { name: /delete permanently/i })).not.toBeInTheDocument()
  })

  test('NEGATIVE: clearing a required field blocks save, pops an error and flags the field', async () => {
    render(<PlayerForm open onClose={() => {}} onSaved={() => {}} player={PLAYER} teams={TEAMS} currentUserId="admin" />)
    const emailInput = screen.getByDisplayValue('joe@notts.test')
    await userEvent.clear(emailInput)
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))

    expect(h.calls.find((c) => c[0] === 'update' && c[1] === 'profiles')).toBeFalsy()
    expect(screen.getByRole('alert')).toHaveTextContent(/email/i)
    expect(emailInput).toHaveAttribute('aria-invalid', 'true')
    expect(emailInput).toHaveFocus() // jumps to the first flagged field
  })
})

// BUG: Players loaded `teams` without checking the response error, so a failed
// fetch handed PlayerForm teams=[] — and a Save then DELETED every one of the
// player's team_memberships (diffMemberships saw nothing ticked). The form must
// refuse to save an edit while the squads haven't loaded, and say so.
describe('PlayerForm — edit with the squads list not loaded (data-loss guard)', () => {
  test('Save issues NO team_memberships delete and shows a visible alert', async () => {
    const onSaved = vi.fn()
    render(<PlayerForm open onClose={() => {}} onSaved={onSaved} player={PLAYER} teams={[]} currentUserId="admin" />)
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))

    // Give any (wrong) async save path a chance to run before asserting.
    await new Promise((r) => setTimeout(r, 20))
    expect(h.calls.find((c) => c[0] === 'delete' && c[1] === 'team_memberships')).toBeFalsy()
    expect(h.calls.find((c) => c[0] === 'update' && c[1] === 'profiles')).toBeFalsy()
    expect(onSaved).not.toHaveBeenCalled()
    const alerts = screen.getAllByRole('alert')
    expect(alerts.some((el) => /squads didn't load/i.test(el.textContent))).toBe(true)
  })
})

// Adding a player goes through the admin-create-player Edge Function, which
// sets the squads itself (0034). If the squads don't stick, the login still
// exists — the manager has to be told, not shown a clean save.
describe('PlayerForm — add: a half-done create is reported', () => {
  test('a squads warning refreshes the list and surfaces the message instead of closing quietly', async () => {
    const { supabase } = await import('../lib/supabase')
    const spy = vi.spyOn(supabase.functions, 'invoke').mockResolvedValue({
      data: { id: 'new1', warning: "Player created, but their team(s) didn't save — set them in Players." },
      error: null,
    })
    const onSaved = vi.fn()
    const onClose = vi.fn()
    render(<PlayerForm open onClose={onClose} onSaved={onSaved} player={null} teams={TEAMS} currentUserId="admin" />)

    // Labels aren't wired to inputs in this form, so go by document order,
    // the way the existing negative test reaches fields.
    const inputs = document.querySelectorAll('input.input')
    await userEvent.type(inputs[0], 'Ringer')        // first name
    await userEvent.type(inputs[1], 'Rob')           // surname
    await userEvent.type(inputs[2], 'rob@notts.test') // email
    await userEvent.type(inputs[3], '07700900123')   // phone
    await userEvent.type(screen.getByPlaceholderText(new RegExp(`min ${MIN_PASSWORD} characters`, 'i')), 'a-good-long-one')
    await userEvent.click(screen.getByRole('button', { name: /create player/i }))

    await waitFor(() => expect(screen.getByText(/team\(s\) didn't save/i)).toBeInTheDocument())
    expect(onSaved).toHaveBeenCalled()   // the player IS there — refresh the list
    expect(onClose).not.toHaveBeenCalled() // …but don't pretend it went clean
    spy.mockRestore()
  })
})

describe('PlayerForm — a supporter can be signed off', () => {
  const SUPPORTER = { ...PLAYER, id: 's1', first_name: 'Sue', last_name: 'Fan', is_player: false, approved: false, teamKeys: [], teamIds: [] }

  test('the sign-off control is there for a supporter, and the save carries it', async () => {
    const onSaved = vi.fn()
    h.latest = inDatabase(SUPPORTER)
    render(<PlayerForm open onClose={() => {}} onSaved={onSaved} player={SUPPORTER} teams={TEAMS} currentUserId="admin" />)
    await userEvent.click(screen.getByRole('button', { name: /pending sign-off/i }))
    expect(screen.getByRole('button', { name: /signed off/i })).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const upd = h.calls.find((c) => c[0] === 'update' && c[1] === 'profiles')
    expect(upd[2]).toEqual({ approved: true })
  })
})
