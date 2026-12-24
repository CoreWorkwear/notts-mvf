import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// NOT-55. The Players list loads once, so the form a manager opens can be an old
// copy: another manager, the player, or the same manager a moment ago may have
// changed that player since. Saving used to send every field back, so correcting
// a phone number made a removed player Active again and put their old emergency
// number back. These run the real page, hook and form against a small database
// that keeps what is written to it, and check what the club is left with.
const sb = vi.hoisted(() => {
  const copy = (v) => JSON.parse(JSON.stringify(v))
  const state = { db: {}, hold: null, holdOne: null, failOne: null, failSelect: null, hidePrivate: false, refuse: null, loseReply: null, writes: [] }

  async function run(q) {
    const rows = state.db[q.table]
    const hit = () => state.db[q.table].filter((r) => q.filters.every((f) => f(r)))
    if (q.op === 'select') {
      if (q.one && state.failOne) return { data: null, error: state.failOne }
      if (state.failSelect === q.table) return { data: null, error: { message: 'TypeError: Load failed' } }
      // Read when it is asked for, delivered when the test lets it through.
      const found = copy(q.table !== 'profiles' ? hit() : hit().map((p) => ({
        ...p,
        profile_private: state.hidePrivate ? null : state.db.profile_private.find((r) => r.profile_id === p.id) ?? null,
        team_memberships: state.db.team_memberships.filter((m) => m.profile_id === p.id)
          .map((m) => ({ team_id: m.team_id, teams: { key: state.db.teams.find((t) => t.id === m.team_id).key } })),
      })))
      if (q.table === 'profiles') await (q.one ? state.holdOne : state.hold)
      return { data: q.one ? found[0] ?? null : found, error: null }
    }
    if ([q.table, `${q.op} ${q.table}`].includes(state.refuse)) return { data: null, error: { message: 'TypeError: Load failed' } } // never got there
    state.writes.push({ table: q.table, op: q.op, payload: q.payload })
    if (q.op === 'update') hit().forEach((r) => Object.assign(r, copy(q.payload)))
    if (q.op === 'delete') { const gone = hit(); state.db[q.table] = rows.filter((r) => !gone.includes(r)) }
    if (q.op === 'insert') {
      if (q.payload.some((n) => rows.some((r) => r.profile_id === n.profile_id && r.team_id === n.team_id))) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "team_memberships_profile_id_team_id_key"' } }
      }
      rows.push(...copy(q.payload))
    }
    // It went in, but the phone lost the signal before it heard so.
    return { data: null, error: state.loseReply === q.table ? { message: 'TimeoutError: Request timed out' } : null }
  }

  const from = (table) => {
    const q = { table, op: 'select', filters: [], payload: null, one: false }
    const b = { then: (ok, bad) => run(q).then(ok, bad) }
    for (const m of ['select', 'order', 'retry']) b[m] = () => b
    for (const m of ['update', 'insert', 'delete']) b[m] = (p) => { q.op = m; q.payload = p; return b }
    b.eq = (c, v) => { q.filters.push((r) => r[c] === v); return b }
    b.neq = (c, v) => { q.filters.push((r) => r[c] !== v); return b }
    b.in = (c, v) => { q.filters.push((r) => v.includes(r[c])); return b }
    b.maybeSingle = () => { q.one = true; return b }
    return b
  }
  return { state, copy, client: { from, functions: { invoke: vi.fn() } } }
})
vi.mock('../lib/supabase', () => ({ supabase: sb.client }))
vi.mock('../lib/logger', () => ({ logError: vi.fn() }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'scott' }, profile: { id: 'scott', club_id: 'c1' }, isAdmin: true }) }))
vi.mock('../hooks/usePaymentsRelease', () => ({ usePaymentsRelease: () => ({ enabled: false }) }))

import Players from './Players'
import { playerDetails } from '../lib/players'

const user = userEvent.setup({ delay: null })

// The form takes no notice of a tap in the first second after it warns about
// somebody else's change. The clock only moves when the manager reads the line,
// so a machine that stalls between two taps can't change what they mean.
let now = 0
const readTheLine = () => { now += 1000 }

const JOE = { id: 'joe', first_name: 'Joe', last_name: 'Morris', positions: ['GK'], preferred: 'GK', role: 'player', active: true, approved: true, is_player: true, photo_url: null, requested_teams: [] }
const JOE_PRIVATE = { profile_id: 'joe', email: 'joe@notts.test', phone: '07700900001', dob: '1990-03-05', ec_name: 'Ann Morris', ec_phone: '07700900011' }
const NAT = { ...JOE, id: 'nat', first_name: 'Nat', last_name: 'New', approved: false, requested_teams: ['xl'] }

const profile = (id = 'joe') => sb.state.db.profiles.find((p) => p.id === id)
const contact = (id = 'joe') => sb.state.db.profile_private.find((p) => p.profile_id === id)
const squads = (id = 'joe') => sb.state.db.team_memberships.filter((m) => m.profile_id === id).map((m) => m.team_id).sort()
const everything = () => sb.copy(sb.state.db)

beforeEach(() => {
  now = 1e12
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  Object.assign(sb.state, { hold: null, holdOne: null, failOne: null, failSelect: null, hidePrivate: false, refuse: null, loseReply: null, writes: [] })
  sb.state.db = sb.copy({
    teams: [{ id: 't-xl', key: 'xl', label: 'XL 11s', is_first_team: true }, { id: 't-co', key: 'community', label: 'Community', is_first_team: false }],
    profiles: [JOE, NAT],
    profile_private: [JOE_PRIVATE, { ...JOE_PRIVATE, profile_id: 'nat', email: 'nat@notts.test', phone: '07700900002' }],
    team_memberships: [{ profile_id: 'joe', team_id: 't-xl' }, { profile_id: 'nat', team_id: 't-co' }],
  })
})

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
async function openPlayers() {
  render(<Players />)
  await screen.findByRole('button', { name: 'Edit Joe Morris' })
  await settle()
}
async function edit(name = 'Joe Morris') {
  await user.click(screen.getByRole('button', { name: `Edit ${name}` }))
  return screen.findByRole('dialog')
}
const retype = (from, to) => fireEvent.change(within(screen.getByRole('dialog')).getByDisplayValue(from), { target: { value: to } })
const tap = (name) => user.click(within(screen.getByRole('dialog')).getByRole('button', { name }))
const save = async () => { await tap('Save changes'); await settle() }
const saved = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
// A slow connection: the list has been asked for again but has not come back.
function holdTheList() {
  let release
  sb.state.hold = new Promise((r) => { release = r })
  return async () => { sb.state.hold = null; release(); await settle() }
}

// Every detail on the form: what it opens as, what this manager makes it, what
// someone else makes it meanwhile, and the taps or typing that change it.
const DETAILS = [
  { key: 'first_name', mine: 'Joseph', theirs: 'Jojo', change: () => retype('Joe', 'Joseph'), told: 'First name is now Jojo. Save again to replace it.' },
  { key: 'last_name', mine: 'Morrison', theirs: 'Maurice', change: () => retype('Morris', 'Morrison'), told: 'Surname is now Maurice. Save again to replace it.' },
  { key: 'email', mine: 'joe.m@notts.test', theirs: 'jojo@notts.test', change: () => retype('joe@notts.test', 'joe.m@notts.test'), told: 'Email is now jojo@notts.test. Save again to replace it.' },
  { key: 'phone', mine: '07700900111', theirs: '07700900999', change: () => retype('07700900001', '07700900111'), told: 'Phone is now 07700900999. Save again to replace it.' },
  { key: 'dob', mine: '1991-04-06', theirs: '1992-05-07', change: () => retype('1990-03-05', '1991-04-06'), told: 'Date of birth is now 07/05/1992. Save again to replace it.' },
  { key: 'ec_name', mine: 'Sam Morris', theirs: 'Lee Morris', change: () => retype('Ann Morris', 'Sam Morris'), told: 'Emergency contact is now Lee Morris. Save again to replace it.' },
  { key: 'ec_phone', mine: '07700900022', theirs: '07700900099', change: () => retype('07700900011', '07700900022'), told: 'Emergency phone is now 07700900099. Save again to replace it.' },
  { key: 'preferred', mine: 'CB', theirs: 'ST', change: () => tap('Prefer CB'), told: 'Preferred position is now ST. Save again to replace it.' },
  { key: 'positions', mine: ['GK', 'CB'], theirs: ['ST', 'CF'], change: () => tap('CB'), told: 'Positions are now ST, CF. Save again to replace them.' },
  // Two values each: if somebody else changed it, changing it here lands on what
  // it already is. So these can be undone, but never disagreed about.
  { key: 'role', mine: 'admin', theirs: 'admin', change: () => user.selectOptions(within(screen.getByRole('dialog')).getByRole('combobox'), 'admin') },
  { key: 'active', mine: false, theirs: false, change: () => tap('Active') },
  { key: 'approved', mine: false, theirs: false, change: () => tap('Signed off ✓') },
  { key: 'is_player', mine: false, theirs: false, change: () => tap('Supporter') },
]
const rowWith = (key) => (key in JOE_PRIVATE ? contact() : profile())
const CAN_CLASH = DETAILS.filter((d) => d.told)

test('every detail the form can change is in the table above, so each one is tried below', () => {
  expect(DETAILS.map((d) => d.key).sort()).toEqual(Object.keys(playerDetails(null)).sort())
})

describe('an old copy of the form undoes nothing', () => {
  test('another manager removed them: correcting the phone number leaves them Inactive', async () => {
    await openPlayers()
    profile().active = false
    await edit()
    retype('07700900001', '07700900111')
    await save()
    await saved()
    expect(contact().phone).toBe('07700900111')
    expect(profile().active).toBe(false)
    expect(await screen.findByText('Inactive · 1')).toBeInTheDocument() // and the list says so
  })

  test('one manager, slow connection: signed off, then opened again to set squads, stays signed off', async () => {
    await openPlayers()
    const release = holdTheList()
    await user.click(screen.getByRole('button', { name: 'Sign off Nat New' }))
    await waitFor(() => expect(profile('nat').approved).toBe(true))
    await edit('Nat New')
    await tap('1st Team')
    await save()
    expect(profile('nat').approved).toBe(true)
    expect(squads('nat')).toEqual(['t-co', 't-xl'])
    await release()
  })

  test('one manager, slow connection: set to Inactive, then opened again to fix the phone, stays Inactive', async () => {
    await openPlayers()
    const release = holdTheList()
    await edit()
    await tap('Active')
    await save()
    await saved()
    expect(profile().active).toBe(false)
    await edit()
    retype('07700900001', '07700900111')
    await save()
    expect(profile().active).toBe(false)
    expect(contact().phone).toBe('07700900111')
    await release()
  })

  // Everything else on the player has moved on since the list loaded. Whatever
  // one thing this manager changes, that is the only thing that may change.
  describe.each([...DETAILS.map((d) => [d.key, d]), ['a squad added', { key: 'squad', change: () => tap('Community') }]])('changing only: %s', (_, mine) => {
    test('saves it, and keeps everything else as others left it', async () => {
      await openPlayers()
      for (const d of DETAILS) if (d.key !== mine.key) rowWith(d.key)[d.key] = d.theirs
      if (mine.key !== 'squad') sb.state.db.team_memberships = [{ profile_id: 'joe', team_id: 't-co' }]
      const expected = everything()

      await edit()
      await mine.change()
      await save()
      await saved()

      if (mine.key === 'squad') expected.team_memberships.push({ profile_id: 'joe', team_id: 't-co' })
      else expected[mine.key in JOE_PRIVATE ? 'profile_private' : 'profiles'][0][mine.key] = mine.mine
      expect(sb.state.db).toEqual(expected)
    })
  })

  test('Save with nothing changed writes nothing at all, signal or no signal', async () => {
    await openPlayers()
    profile().active = false
    sb.state.failOne = { message: 'TypeError: Failed to fetch' }
    await edit()
    await save()
    await saved()
    expect(sb.state.writes).toEqual([])
    expect(profile().active).toBe(false)
  })

  test('their only position ticked off and on again, or a stray space, is not a change', async () => {
    await openPlayers()
    await edit()
    await tap('GK')
    await tap('GK')
    retype('Joe', 'Joe ')
    await save()
    await saved()
    expect(sb.state.writes).toEqual([])
  })
})

describe('what a manager changes still saves', () => {
  test('Inactive back to Active', async () => {
    profile().active = false
    await openPlayers()
    await edit()
    await tap('Inactive')
    await save()
    await saved()
    expect(profile().active).toBe(true)
  })

  test('details that can be left blank are cleared, not kept', async () => {
    await openPlayers()
    await edit()
    retype('Ann Morris', '')
    retype('07700900011', '')
    retype('1990-03-05', '')
    await tap('Prefer GK')
    await tap('GK')
    await save()
    await saved()
    expect(contact()).toMatchObject({ ec_name: null, ec_phone: null, dob: null })
    expect(profile()).toMatchObject({ preferred: null, positions: [] })
  })

  test('taken out of a squad, and nobody else with them', async () => {
    await openPlayers()
    sb.state.db.team_memberships.push({ profile_id: 'nat', team_id: 't-xl' })
    await edit()
    await tap('1st Team')
    await save()
    await saved()
    expect(squads()).toEqual([])
    expect(squads('nat')).toEqual(['t-co', 't-xl'])
  })

  test('a required detail left blank stops the whole save', async () => {
    await openPlayers()
    await edit()
    retype('07700900001', '')
    await tap('Community')
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Phone is required.')
    expect(sb.state.writes).toEqual([])
  })

  test('squads added and taken away in the same save', async () => {
    await openPlayers()
    await edit()
    await tap('1st Team')
    await tap('Community')
    await save()
    await saved()
    expect(squads()).toEqual(['t-co'])
  })
})

describe('an email somebody else already uses', () => {
  test('is refused, and nothing else in the save goes in', async () => {
    await openPlayers()
    const before = everything()
    await edit()
    retype('joe@notts.test', 'nat@notts.test')
    retype('07700900001', '07700900111')
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Another player already uses that email.')
    expect(sb.state.db).toEqual(before)
  })

  test('when that cannot be checked, nothing goes in: two people on one email is not a guess to make', async () => {
    await openPlayers()
    const before = everything()
    await edit()
    retype('joe@notts.test', 'nat@notts.test')
    sb.state.failSelect = 'profile_private'
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Connection failed. Check your connection and try again.')
    expect(sb.state.db).toEqual(before)
  })
})

describe('two managers and different squads', () => {
  test('taken out of one by someone else: adding them to the other does not put them back', async () => {
    await openPlayers()
    sb.state.db.team_memberships = [{ profile_id: 'nat', team_id: 't-co' }]
    await edit()
    await tap('Community')
    await save()
    await saved()
    expect(squads()).toEqual(['t-co'])
  })

  test('put in one by someone else: taking them out of the other leaves them in it', async () => {
    await openPlayers()
    sb.state.db.team_memberships.push({ profile_id: 'joe', team_id: 't-co' })
    await edit()
    await tap('1st Team')
    await save()
    await saved()
    expect(squads()).toEqual(['t-co'])
  })
})

describe('two managers and the same squad', () => {
  test('both add it: the second save goes through, with no database error', async () => {
    await openPlayers()
    sb.state.db.team_memberships.push({ profile_id: 'joe', team_id: 't-co' })
    await edit()
    await tap('Community')
    retype('07700900001', '07700900111')
    await save()
    await saved()
    expect(squads()).toEqual(['t-co', 't-xl'])
    expect(contact().phone).toBe('07700900111')
  })

  test('both take it away: the second save goes through too', async () => {
    await openPlayers()
    sb.state.db.team_memberships = []
    await edit()
    await tap('1st Team')
    await save()
    await saved()
    expect(squads()).toEqual([])
  })
})

describe('someone else changed the same detail', () => {
  test.each(CAN_CLASH.map((d) => [d.key, d]))('%s: the first save stops and says what it is now, the second goes in', async (key, d) => {
    await openPlayers()
    for (const o of DETAILS) rowWith(o.key)[o.key] = o.theirs
    const before = everything()
    const form = await edit()
    await d.change()
    await save()

    // In the form beside Save, not a pop-up that has gone in four seconds: the
    // next tap replaces what the other person put.
    expect(within(form.querySelector('form')).getByRole('alert')).toHaveTextContent(d.told)
    expect(sb.state.db).toEqual(before)
    expect(sb.state.writes).toEqual([])

    readTheLine()
    await save()
    await saved()
    before[key in JOE_PRIVATE ? 'profile_private' : 'profiles'][0][key] = d.mine
    expect(sb.state.db).toEqual(before) // that one, and nothing else others had changed
  })

  test('nothing goes in with the first save, not even what nobody else touched', async () => {
    await openPlayers()
    contact().phone = '07700900999'
    const before = everything()
    await edit()
    retype('07700900001', '07700900111')
    retype('Joe', 'Joseph')
    await tap('Community')
    await save()
    expect(sb.state.db).toEqual(before)
    // …and what was typed is still there to save.
    expect(screen.getByDisplayValue('07700900111')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Joseph')).toBeInTheDocument()
    readTheLine()
    await save()
    await saved()
    expect(contact().phone).toBe('07700900111')
    expect(profile().first_name).toBe('Joseph')
    expect(squads()).toEqual(['t-co', 't-xl'])
  })

  test('two details at once are both named, and a cleared one reads as blank', async () => {
    await openPlayers()
    Object.assign(contact(), { ec_name: null, ec_phone: '07700900099' })
    await edit()
    retype('Ann Morris', 'Sam Morris')
    retype('07700900011', '07700900022')
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Emergency contact is now blank. Emergency phone is now 07700900099. Save again to replace them.')
  })

  test('changed again before the second save: it stops again', async () => {
    await openPlayers()
    contact().phone = '07700900999'
    await edit()
    retype('07700900001', '07700900111')
    await save()
    contact().phone = '07700900888'
    readTheLine()
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Phone is now 07700900888. Save again to replace it.')
    expect(contact().phone).toBe('07700900888')
  })

  test('the message stays until the save goes in, whatever happens in between', async () => {
    await openPlayers()
    contact().phone = '07700900999'
    await edit()
    retype('07700900001', '07700900111')
    await save()
    sb.state.failOne = { message: 'TypeError: Failed to fetch' }
    readTheLine()
    await save()
    expect(screen.getByText('Phone is now 07700900999. Save again to replace it.')).toBeInTheDocument()
    expect(contact().phone).toBe('07700900999')
  })

  test('putting their value in instead leaves it alone', async () => {
    await openPlayers()
    contact().phone = '07700900999'
    await edit()
    retype('07700900001', '07700900111')
    await save()
    retype('07700900111', '07700900999')
    readTheLine()
    await save()
    await saved()
    expect(sb.state.writes).toEqual([])
  })

  // The email is looked up as well, and finding it on this player is not a clash.
  test('both made the same change: nothing to say', async () => {
    await openPlayers()
    Object.assign(contact(), { phone: '07700900111', email: 'joe.m@notts.test' })
    await edit()
    retype('07700900001', '07700900111')
    retype('joe@notts.test', 'joe.m@notts.test')
    await save()
    await saved()
    expect(contact()).toMatchObject({ phone: '07700900111', email: 'joe.m@notts.test' })
  })

  test('a double tap on Save is not an answer to a line nobody has had time to read', async () => {
    await openPlayers()
    contact().phone = '07700900999'
    await edit()
    retype('07700900001', '07700900111')
    await save()
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Phone is now 07700900999. Save again to replace it.')
    expect(contact().phone).toBe('07700900999')
  })

  // The first position is where the squad list puts someone with no preferred
  // one, so a player putting theirs in a new order is a change like any other.
  test('a new order the player put their positions in is not put back without a word', async () => {
    Object.assign(profile(), { preferred: null, positions: ['GK', 'CB'] })
    await openPlayers()
    profile().positions = ['CB', 'GK']
    await edit()
    await tap('ST')
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Positions are now CB, GK. Save again to replace them.')
    expect(profile().positions).toEqual(['CB', 'GK'])
  })

  test('the list behind is brought up to date, so opening them again starts from now', async () => {
    await openPlayers()
    profile().first_name = 'Jojo'
    await edit()
    retype('Joe', 'Joseph')
    await save()
    expect(screen.getByDisplayValue('Joseph')).toBeInTheDocument()
    readTheLine()
    await user.keyboard('{Escape}')
    await saved()
    await edit('Jojo Morris')
    expect(screen.getByDisplayValue('Jojo')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull() // the last message went with the last form
  })
})

// The sheet can be closed while it says Saving, and a slow save goes on behind it.
describe('the form closed before the save has finished', () => {
  async function closeWhileSaving() {
    let answer
    sb.state.holdOne = new Promise((r) => { answer = r })
    await tap('Save changes')
    await user.keyboard('{Escape}')
    await saved()
    return async () => { sb.state.holdOne = null; answer(); await settle(); await settle() }
  }

  test('it still saves, and has nothing to say', async () => {
    await openPlayers()
    await edit()
    retype('07700900001', '07700900111')
    await (await closeWhileSaving())()
    expect(contact().phone).toBe('07700900111')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('if it stops, the page says who and why', async () => {
    await openPlayers()
    contact().phone = '07700900999'
    await edit()
    retype('07700900001', '07700900111')
    await (await closeWhileSaving())()
    expect(await screen.findByRole('alert')).toHaveTextContent('Joe Morris: nothing was saved. Phone is now 07700900999.')
    expect(contact().phone).toBe('07700900999')
  })

  test('if it fails, the page says that too', async () => {
    await openPlayers()
    await edit()
    retype('07700900001', '07700900111')
    sb.state.refuse = 'profile_private'
    await (await closeWhileSaving())()
    expect(await screen.findByRole('alert')).toHaveTextContent('Joe Morris: TypeError: Load failed')
  })

  // Pulled down just as the answer came: the line was on a sheet on its way out.
  test('closed before anyone could read the line, the page repeats it', async () => {
    await openPlayers()
    contact().phone = '07700900999'
    await edit()
    retype('07700900001', '07700900111')
    await save()
    await user.keyboard('{Escape}')
    await saved()
    expect(screen.getByRole('alert')).toHaveTextContent('Joe Morris: nothing was saved. Phone is now 07700900999.')
  })

  test('another player opened meanwhile is left alone, and the first save is still only what was changed', async () => {
    await openPlayers()
    profile().active = false
    await edit()
    retype('07700900001', '07700900111')
    const finish = await closeWhileSaving()
    await edit('Nat New')
    retype('Nat', 'Natalie')
    await finish()
    expect(contact().phone).toBe('07700900111')
    expect(profile()).toMatchObject({ first_name: 'Joe', active: false })
    expect(screen.getByDisplayValue('Natalie')).toBeInTheDocument() // still open, still typed in
    await save()
    await saved()
    expect(profile('nat').first_name).toBe('Natalie')
  })
})

// Two tables, so a save can go half in; and any write can go in with its reply
// lost. The form is still open and the manager can change their mind.
describe('a save that failed, but went in', () => {
  test('half of it: putting a detail back is sent, not taken for no change', async () => {
    await openPlayers()
    await edit()
    await tap('Active')
    retype('07700900001', '07700900111')
    sb.state.refuse = 'profile_private'
    await save()
    expect(profile().active).toBe(false) // this half went in
    expect(contact().phone).toBe('07700900001')
    expect(screen.getByText('Inactive · 1')).toBeInTheDocument() // and the list behind says so
    sb.state.refuse = null

    await tap('Inactive') // second thoughts
    await save()
    await saved()
    expect(profile().active).toBe(true)
    expect(contact().phone).toBe('07700900111')
  })

  test('trying again still sends only what was changed', async () => {
    await openPlayers()
    for (const o of DETAILS) if (o.key !== 'phone') rowWith(o.key)[o.key] = o.theirs
    sb.state.db.team_memberships.push({ profile_id: 'joe', team_id: 't-co' })
    const expected = everything()
    await edit()
    retype('07700900001', '07700900111')
    sb.state.refuse = 'profile_private'
    await save()
    sb.state.refuse = null
    await save()
    await saved()
    expected.profile_private[0].phone = '07700900111'
    expect(sb.state.db).toEqual(expected)
  })

  test('all of it, with the reply lost: putting it back is sent too', async () => {
    await openPlayers()
    await edit()
    await tap('Active')
    sb.state.loseReply = 'profiles'
    await save()
    expect(profile().active).toBe(false)
    sb.state.loseReply = null
    await tap('Inactive')
    await save()
    await saved()
    expect(profile().active).toBe(true)
  })

  test('half of a squad swap: putting the first squad back is sent too', async () => {
    await openPlayers()
    await edit()
    await tap('1st Team')
    await tap('Community')
    sb.state.refuse = 'insert team_memberships'
    await save()
    expect(squads()).toEqual([]) // out of one, and never got into the other
    sb.state.refuse = null
    await tap('1st Team')
    await tap('Community')
    await save()
    await saved()
    expect(squads()).toEqual(['t-xl'])
  })

  test.each([
    ['taken out of a squad', '1st Team', []],
    ['put in a squad', 'Community', ['t-co', 't-xl']],
  ])('%s, with the reply lost: undoing it is sent too', async (_, squad, went) => {
    await openPlayers()
    await edit()
    await tap(squad)
    sb.state.loseReply = 'team_memberships'
    await save()
    expect(squads()).toEqual(went)
    sb.state.loseReply = null
    await tap(squad)
    await save()
    await saved()
    expect(squads()).toEqual(['t-xl'])
  })

  test("the manager's own half-saved name is not reported as somebody else's", async () => {
    await openPlayers()
    await edit()
    retype('Joe', 'Joseph')
    retype('07700900001', '07700900111')
    sb.state.refuse = 'profile_private'
    await save()
    expect(profile().first_name).toBe('Joseph')
    sb.state.refuse = null
    retype('Joseph', 'Josephine')
    await save()
    await saved()
    expect(profile().first_name).toBe('Josephine')
  })

  test('someone else changing it after that is still a clash', async () => {
    await openPlayers()
    await edit()
    retype('Joe', 'Joseph')
    retype('07700900001', '07700900111')
    sb.state.refuse = 'profile_private'
    await save()
    sb.state.refuse = null
    profile().first_name = 'Jojo'
    await save()
    expect(within(screen.getByRole('dialog').querySelector('form')).getByRole('alert')).toHaveTextContent('First name is now Jojo. Save again to replace it.')
    expect(profile().first_name).toBe('Jojo')
  })
})

describe('when the player cannot be checked first', () => {
  test('no signal: nothing is saved, what was typed stays, and it saves when the signal is back', async () => {
    await openPlayers()
    await edit()
    retype('07700900001', '07700900111')
    sb.state.failOne = { message: 'TypeError: Failed to fetch' }
    await save()
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection failed. Check your connection and try again.')
    expect(sb.state.writes).toEqual([])
    sb.state.failOne = null
    await save()
    await saved()
    expect(contact().phone).toBe('07700900111')
  })

  test('deleted for good since the list loaded: says so, and the list drops them', async () => {
    await openPlayers()
    sb.state.db.profiles = sb.state.db.profiles.filter((p) => p.id !== 'joe')
    await edit()
    retype('07700900001', '07700900111')
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Player not found. Nothing was saved.')
    expect(sb.state.writes).toEqual([])
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit Joe Morris' })).toBeNull())
  })

  // The update would touch no rows and come back clean, and the contact details
  // this account can no longer read would look as if somebody had blanked them.
  test('no longer a manager: says so, rather than reading hidden details as blank', async () => {
    await openPlayers()
    sb.state.hidePrivate = true
    await edit()
    retype('07700900001', '07700900111')
    await save()
    expect(screen.getByRole('alert')).toHaveTextContent('Permission denied. Nothing was saved.')
    expect(sb.state.writes).toEqual([])
  })
})
