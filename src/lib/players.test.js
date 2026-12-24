import { describe, test, expect } from 'vitest'
import { validatePlayer, diffMemberships, isSelf, isSquadMember, squadIds, squadIdsByTeam, canSetAvailability, accountStatus, holdingStatus, respondBlock, respondBlockCopy, leadFixture, playerDetails, changedDetails, clashingDetails, clashCopy, detailWrites, landedDetails, landedSquads } from './players'
import { MIN_PASSWORD } from './constants'

const ok = { first_name: 'Joe', last_name: 'Morris', email: 'joe@notts.test', phone: '07700900000' }

describe('validatePlayer', () => {
  test('passes a complete record', () => {
    expect(validatePlayer(ok)).toBeNull()
  })
  test('flags each missing required field', () => {
    expect(validatePlayer({ ...ok, first_name: ' ' })).toMatch(/first name/i)
    expect(validatePlayer({ ...ok, last_name: '' })).toMatch(/surname/i)
    expect(validatePlayer({ ...ok, phone: '' })).toMatch(/phone/i)
  })
  test('rejects a malformed email', () => {
    expect(validatePlayer({ ...ok, email: 'not-an-email' })).toMatch(/email/i)
  })
  test('requires a MIN_PASSWORD-length starter password only when adding', () => {
    expect(validatePlayer(ok, { needPassword: true, password: '123' })).toMatch(/password/i)
    expect(validatePlayer(ok, { needPassword: true, password: 'a-good-long-one' })).toBeNull()
    expect(validatePlayer(ok, { needPassword: false })).toBeNull()
  })
})

describe('diffMemberships', () => {
  const teams = [{ id: 't-xl', key: 'xl' }, { id: 't-co', key: 'community' }]
  test('adds newly-ticked teams', () => {
    expect(diffMemberships([], ['xl'], teams)).toEqual({ toAdd: ['t-xl'], toRemove: [] })
  })
  test('removes unticked teams', () => {
    expect(diffMemberships(['t-xl', 't-co'], ['community'], teams)).toEqual({ toAdd: [], toRemove: ['t-xl'] })
  })
  test('no change when selection matches', () => {
    expect(diffMemberships(['t-co'], ['community'], teams)).toEqual({ toAdd: [], toRemove: [] })
  })

  // BUG: when the teams fetch failed, Players passed teams=[] and every
  // current membership looked "unticked" → the player was stripped from every
  // squad (and, post-0034, could no longer answer a single fixture). A squads
  // list that didn't load is NOT "unticked everything" — it's a no-op.
  test('an empty teams list (fetch failed) is a no-op, never a strip-everything', () => {
    expect(diffMemberships(['t-xl', 't-co'], ['xl'], [])).toEqual({ toAdd: [], toRemove: [] })
    expect(diffMemberships(['t-xl'], [], [])).toEqual({ toAdd: [], toRemove: [] })
  })
  test('an undefined/null teams list is a no-op too (does not throw)', () => {
    expect(diffMemberships(['t-xl'], ['xl'], undefined)).toEqual({ toAdd: [], toRemove: [] })
    expect(diffMemberships(['t-xl'], ['xl'], null)).toEqual({ toAdd: [], toRemove: [] })
  })
})

// NOT-55. What the form does with these is PlayersSave.test.jsx.
describe('saving an edit: what changed, and what clashes', () => {
  const JOE = { first_name: 'Joe', last_name: 'Morris', email: 'joe@notts.test', phone: '07700900001', dob: null, ec_name: null, ec_phone: null, preferred: null, positions: ['GK', 'CB'], role: 'player', active: true, approved: true, is_player: true }
  const joe = playerDetails(JOE)

  test('blanks and missing fields read the same however the database or the form spells them', () => {
    expect(playerDetails({ ...JOE, dob: '', ec_name: ' ', ec_phone: undefined, preferred: '', first_name: 'Joe ' })).toEqual(joe)
  })

  test('nobody yet: an empty form for a signed-off, active squad player', () => {
    expect(playerDetails(null)).toEqual({
      first_name: '', last_name: '', email: '', phone: '', dob: '', preferred: '', positions: [], ec_name: '', ec_phone: '',
      is_player: true, role: 'player', active: true, approved: true,
    })
  })

  test('every detail the form holds is compared, so none can be typed and quietly not saved', () => {
    const other = { first_name: 'x', last_name: 'x', email: 'x', phone: 'x', dob: 'x', preferred: 'x', positions: ['x'], ec_name: 'x', ec_phone: 'x', is_player: false, role: 'admin', active: false, approved: false }
    expect(Object.keys(other).sort()).toEqual(Object.keys(joe).sort())
    for (const k of Object.keys(joe)) expect(changedDetails(joe, { ...joe, [k]: other[k] })).toEqual([k])
  })

  // With no preferred position, the first one is where the squad list puts them.
  test('positions are a change when one is added, taken away, or put in another order', () => {
    expect(changedDetails(joe, { ...joe, positions: ['GK', 'CB'] })).toEqual([])
    expect(changedDetails(joe, { ...joe, positions: ['CB', 'GK'] })).toEqual(['positions'])
    expect(changedDetails(joe, { ...joe, positions: ['GK'] })).toEqual(['positions'])
    expect(changedDetails(joe, { ...joe, positions: ['GK', 'CB', 'ST'] })).toEqual(['positions'])
  })

  test('after a save that failed, only what really went in becomes the new starting point', () => {
    const sent = { ...joe, first_name: 'Joseph', phone: '1' }
    expect(landedDetails(joe, sent, { ...joe, first_name: 'Joseph' })).toEqual({ ...joe, first_name: 'Joseph' }) // the phone never got there
    expect(landedDetails(joe, sent, { ...joe, first_name: 'Jojo' })).toEqual(joe) // someone else's name, not the one sent
    expect(landedDetails(joe, sent, { ...joe, active: false })).toEqual(joe) // not something this form sent
  })

  test('squads the same: only the ones this form tried to change are read again', () => {
    expect(landedSquads(['xl'], ['xl'], [])).toEqual([])                  // taken out, and it went in
    expect(landedSquads(['xl'], ['xl'], ['xl'])).toEqual(['xl'])          // it never got there
    expect(landedSquads(['xl'], ['co'], ['xl', 'co'])).toEqual(['xl', 'co'])
    expect(landedSquads(['xl'], ['co'], [])).toEqual(['xl'])              // someone else took them out of xl
  })

  test('a clash is the same detail changed by both, to different things', () => {
    const mine = { ...joe, phone: '1' }
    expect(clashingDetails(joe, mine, { ...joe, phone: '2' })).toEqual(['phone'])
    expect(clashingDetails(joe, mine, { ...joe, phone: '1' })).toEqual([]) // both made the same change
    expect(clashingDetails(joe, mine, joe)).toEqual([])                    // only I changed it
    expect(clashingDetails(joe, mine, { ...joe, email: 'e', active: false })).toEqual([]) // they changed something else
  })

  test('the line names each detail and what it is now, and what saving again would do', () => {
    expect(clashCopy(['dob'], { dob: '1990-03-05' })).toEqual({ line: 'Date of birth is now 05/03/1990.', again: 'Save again to replace it.' })
    expect(clashCopy(['dob'], { dob: '' }).line).toBe('Date of birth is now blank.')
    expect(clashCopy(['positions'], { positions: [] })).toEqual({ line: 'Positions are now blank.', again: 'Save again to replace them.' })
  })

  test('contact details go to the private table only, blanks as null, and an untouched table gets nothing', () => {
    const { profiles, profile_private } = detailWrites(Object.keys(joe), joe)
    expect(Object.keys(profile_private).sort()).toEqual(['dob', 'ec_name', 'ec_phone', 'email', 'phone'])
    expect(Object.keys(profiles).sort()).toEqual(['active', 'approved', 'first_name', 'is_player', 'last_name', 'positions', 'preferred', 'role'])
    expect(profile_private.dob).toBeNull()
    expect(detailWrites(['phone'], joe)).toEqual({ profile_private: { phone: '07700900001' } })
    expect(detailWrites(['active'], { ...joe, active: false })).toEqual({ profiles: { active: false } })
  })
})

describe('isSelf', () => {
  test('true only for the admin\'s own row', () => {
    expect(isSelf({ id: 'u1' }, 'u1')).toBe(true)
    expect(isSelf({ id: 'u2' }, 'u1')).toBe(false)
    expect(isSelf(null, 'u1')).toBe(false)
  })
})

describe('isSquadMember / canSetAvailability (approval gate)', () => {
  const active = { active: true, approved: true, is_player: true }
  test('an approved, active player is a squad member who can respond', () => {
    expect(isSquadMember(active)).toBe(true)
    expect(canSetAvailability(active)).toBe(true)
  })
  test('a pending player can view but not act', () => {
    expect(isSquadMember({ ...active, approved: false })).toBe(false)
    expect(canSetAvailability({ ...active, approved: false })).toBe(false)
  })
  test('a supporter is never a squad member', () => {
    expect(isSquadMember({ ...active, is_player: false })).toBe(false)
    expect(canSetAvailability({ ...active, is_player: false })).toBe(false)
  })
  test('an inactive (removed) player is excluded', () => {
    expect(isSquadMember({ ...active, active: false })).toBe(false)
  })
  test('null/undefined profile is safe', () => {
    expect(isSquadMember(null)).toBe(false)
    expect(canSetAvailability(undefined)).toBe(false)
  })
})

describe('squadIds / squadIdsByTeam', () => {
  const member = (id, team, over = {}) => ({
    team_id: team,
    profiles: { id, active: true, approved: true, is_player: true, ...over },
  })

  test('keeps approved active players and drops supporters, pending and removed', () => {
    const ids = squadIds([
      member('a', 't1'),
      member('b', 't1', { is_player: false }),
      member('c', 't1', { approved: false }),
      member('d', 't1', { active: false }),
    ])
    expect([...ids]).toEqual(['a'])
  })

  test('survives a missing or empty fetch without throwing', () => {
    expect(squadIds(null).size).toBe(0)
    expect(squadIds([{ team_id: 't1' }]).size).toBe(0) // embed didn't resolve
    expect(squadIdsByTeam(undefined)).toEqual({})
  })

  test('keys by team so one team’s squad never leaks into another’s', () => {
    const byTeam = squadIdsByTeam([
      member('a', 't-first'),
      member('b', 't-community'),
      member('c', 't-community', { active: false }),
    ])
    expect([...byTeam['t-first']]).toEqual(['a'])
    expect([...byTeam['t-community']]).toEqual(['b'])
  })
})

describe('accountStatus', () => {
  test('classifies each account state', () => {
    expect(accountStatus({ is_player: true, active: true, approved: true })).toBe('active')
    expect(accountStatus({ is_player: true, active: true, approved: false })).toBe('pending')
    expect(accountStatus({ is_player: false, active: true, approved: true })).toBe('supporter')
    expect(accountStatus({ is_player: true, active: false, approved: true })).toBe('inactive')
    // inactive beats everything; pending beats supporter (supporters are signed off now)
    expect(accountStatus({ is_player: false, active: false, approved: false })).toBe('inactive')
    expect(accountStatus({ is_player: false, active: true, approved: false })).toBe('pending')
    expect(accountStatus({ is_player: false, active: false, approved: true })).toBe('inactive')
  })
})

describe('holdingStatus', () => {
  test('holds pending and inactive accounts, players and supporters alike', () => {
    expect(holdingStatus({ is_player: true, active: true, approved: false })).toBe('pending')
    expect(holdingStatus({ is_player: false, active: true, approved: false })).toBe('pending')
    expect(holdingStatus({ is_player: true, active: false, approved: true })).toBe('inactive')
  })
  test('lets signed-off supporters, players and admins through', () => {
    expect(holdingStatus({ is_player: false, active: true, approved: true })).toBeNull()
    expect(holdingStatus({ is_player: true, active: true, approved: true })).toBeNull()
    expect(holdingStatus({ role: 'admin', is_player: false, active: true, approved: false })).toBeNull()
    expect(holdingStatus(null)).toBeNull()
  })
})

// --- the team-scoped availability gate (bug: Community players could answer
// First Team games; migration 0034) -----------------------------------------
const XL = 't-xl'
const COMM = 't-comm'
const squadPlayer = { is_player: true, active: true, approved: true }
const xlGame = { team_id: XL, match_date: '2030-12-01', kickoff: '13:00:00', team: { key: 'xl', label: 'First Team' } }
const commGame = { team_id: COMM, match_date: '2030-12-01', kickoff: '11:00:00', team: { key: 'community', label: 'Community' } }
const playedGame = { ...commGame, match_date: '2020-01-05' }

describe('respondBlock', () => {
  test('a Community-only player cannot answer a First Team game', () => {
    expect(respondBlock(squadPlayer, [COMM], xlGame)).toBe('other-team')
  })

  test('but answers their own squad game fine', () => {
    expect(respondBlock(squadPlayer, [COMM], commGame)).toBeNull()
  })

  test('a player in both squads answers either', () => {
    expect(respondBlock(squadPlayer, [COMM, XL], xlGame)).toBeNull()
    expect(respondBlock(squadPlayer, [COMM, XL], commGame)).toBeNull()
  })

  test('a First-Team-only player cannot answer a Community game (the gate cuts both ways)', () => {
    expect(respondBlock(squadPlayer, [XL], commGame)).toBe('other-team')
  })

  test('nobody answers a game that has kicked off', () => {
    expect(respondBlock(squadPlayer, [COMM], playedGame)).toBe('kicked-off')
  })

  test('the squad check comes first — a non-member gets the squad reason, not the kickoff one', () => {
    expect(respondBlock(squadPlayer, [XL], playedGame)).toBe('other-team')
  })

  test('account state still leads: a pending or supporter account is blocked on their own squad', () => {
    expect(respondBlock({ ...squadPlayer, approved: false }, [COMM], commGame)).toBe('pending')
    expect(respondBlock({ ...squadPlayer, is_player: false }, [COMM], commGame)).toBe('supporter')
    expect(respondBlock({ ...squadPlayer, active: false }, [COMM], commGame)).toBe('inactive')
  })

  test('fails CLOSED on anything it cannot resolve', () => {
    expect(respondBlock(null, [COMM], commGame)).toBe('unknown')          // profile not loaded
    expect(respondBlock(squadPlayer, [COMM], null)).toBe('unknown')       // no fixture
    expect(respondBlock(squadPlayer, [COMM], { match_date: '2030-12-01' })).toBe('unknown') // no team on the fixture
    expect(respondBlock(squadPlayer, null, commGame)).toBe('unknown')     // squads not loaded yet
    expect(respondBlock(squadPlayer, [], commGame)).toBe('other-team')    // loaded, genuinely in no squad
  })
})

describe('respondBlockCopy', () => {
  test('omits the other-team notice in the detail and the list', () => {
    expect(respondBlockCopy('other-team')).toBeNull()
    expect(respondBlockCopy('other-team', { compact: true })).toBeNull()
  })

  test('says something sensible for every reason, and never blows up without a fixture', () => {
    for (const r of ['supporter', 'pending', 'inactive', 'kicked-off', 'unknown']) {
      expect(respondBlockCopy(r).length).toBeGreaterThan(0)
    }
  })
})

// The password floor moved from 6 to 10 (src/lib/constants.js MIN_PASSWORD).
// This is a UX check, not a control — the control is Supabase Auth's own
// "Minimum password length" setting — but the two must not drift apart.
describe('validatePlayer — starter password length', () => {
  const ok = { first_name: 'Alan', last_name: 'Lenihan', email: 'a@b.co', phone: '07000 000000' }

  test('rejects anything under MIN_PASSWORD, naming the real number', () => {
    const msg = validatePlayer(ok, { needPassword: true, password: 'x'.repeat(MIN_PASSWORD - 1) })
    expect(msg).toBe(`Starter password must be at least ${MIN_PASSWORD} characters.`)
    // The old six-character password the check used to accept.
    expect(validatePlayer(ok, { needPassword: true, password: 'secret' })).toBe(msg)
  })

  test('accepts one exactly at the floor', () => {
    expect(validatePlayer(ok, { needPassword: true, password: 'x'.repeat(MIN_PASSWORD) })).toBeNull()
  })

  test('an edit (no new password) is unaffected', () => {
    expect(validatePlayer(ok, { needPassword: false, password: '' })).toBeNull()
  })
})

// The Fixtures hero. It used to be the club's next game whoever was looking, so
// on a Sunday when the First Team kicked off first a Community-only player
// (every new signing starts there) landed on "1st Team squad only" with his
// own game demoted to a strip and no filter to reach it.
describe('leadFixture', () => {
  const ft = { id: 'ft', team: 'xl' }, co = { id: 'co', team: 'community' }, ft2 = { id: 'ft2', team: 'xl' }
  const communityOnly = (f) => (f.team === 'xl' ? 'other-team' : null)

  test('a player leads with the first game they can answer, not the first on the list', () => {
    expect(leadFixture([ft, co, ft2], communityOnly)).toBe(co)
  })
  test('a game that has kicked off is not answerable: lead with the next one that is', () => {
    const blockFor = (f) => (f.id === 'co' ? 'kicked-off' : null)
    expect(leadFixture([co, ft], blockFor)).toBe(ft)
  })
  test('nothing answerable (supporter, pending, other squad throughout): fall back to the next game', () => {
    expect(leadFixture([ft, ft2], communityOnly)).toBe(ft)
    expect(leadFixture([ft, co], () => 'pending')).toBe(ft)
  })
  test("the manager always leads with the club's next game", () => {
    expect(leadFixture([ft, co], communityOnly, { manager: true })).toBe(ft)
  })
  test('no games: no hero', () => {
    expect(leadFixture([], communityOnly)).toBeNull()
    expect(leadFixture(undefined, communityOnly)).toBeNull()
  })
})

// A postponed game keeps its old date until the league gives a new one. It was
// still offering In / Maybe / Out (for a date that is going to change), and
// looked like any other fixture in the detail sheet and the calendar.
describe('respondBlock — a postponed game', () => {
  const postponed = { ...commGame, status: 'postponed' }

  test('nobody answers it, even in their own squad and before the old kickoff', () => {
    expect(respondBlock(squadPlayer, [COMM], postponed)).toBe('postponed')
    expect(respondBlock(squadPlayer, [COMM], { ...commGame, postponed: true })).toBe('postponed')
  })
  test('account state and squad still lead, so the reason shown is the one that will not change', () => {
    expect(respondBlock({ ...squadPlayer, approved: false }, [COMM], postponed)).toBe('pending')
    expect(respondBlock(squadPlayer, [XL], postponed)).toBe('other-team')
  })
  test('it says postponed rather than "under way" once the old slot has passed', () => {
    expect(respondBlock(squadPlayer, [COMM], { ...playedGame, status: 'postponed' })).toBe('postponed')
  })
  test('the copy says what happens next', () => {
    expect(respondBlockCopy('postponed')).toMatch(/postponed/i)
    expect(respondBlockCopy('postponed', { compact: true })).toBe('Postponed')
  })
})
