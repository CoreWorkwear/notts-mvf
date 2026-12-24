import { renderHook, waitFor, act } from '@testing-library/react'
import { describe, test, expect, vi, beforeEach } from 'vitest'

const sb = await vi.hoisted(async () => (await import('../test/supabaseMock')).makeSupabaseMock())
const logError = vi.hoisted(() => vi.fn())
vi.mock('../lib/supabase', () => ({ supabase: sb.client }))
vi.mock('../lib/logger', () => ({ logError }))

import { fetchPlayer, usePlayers } from './usePlayers'
import { playerDetails } from '../lib/players'

// The manager's Players list. The private fields (email, phone, date of birth,
// emergency contact) come from profile_private, which only an admin can read,
// and are flattened onto the player so PlayerForm sees one flat record.

const SAM = {
  id: 'p1', first_name: 'Sam', last_name: 'Able', role: 'player', active: true, approved: true, is_player: true,
  profile_private: [{ email: 'sam@club.test', phone: '07000 000001', dob: '1990-01-02', ec_name: 'Alex Able', ec_phone: '07000 000002' }],
  team_memberships: [{ team_id: 't-xl', teams: { key: 'xl', label: 'XL 11s' } }, { team_id: 't-com', teams: { key: 'community', label: 'Community' } }],
}

beforeEach(() => { logError.mockClear(); sb.reset({ profiles: [SAM] }) })

describe('usePlayers', () => {
  test('flattens the private row and the squads onto each player', async () => {
    const { result } = renderHook(() => usePlayers())
    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.error).toBeNull()
    expect(result.current.players).toHaveLength(1)
    expect(result.current.players[0]).toMatchObject({
      id: 'p1', email: 'sam@club.test', phone: '07000 000001', dob: '1990-01-02', ec_name: 'Alex Able', ec_phone: '07000 000002',
      teamKeys: ['xl', 'community'], teamIds: ['t-xl', 't-com'],
    })
    expect(sb.calls[0]).toMatchObject({ table: 'profiles', ops: ['select', 'order'] })
  })

  test('the private row arriving as an object (a to-one embed) reads the same', async () => {
    sb.setTables({ profiles: [{ ...SAM, profile_private: SAM.profile_private[0] }] })
    const { result } = renderHook(() => usePlayers())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.players[0].email).toBe('sam@club.test')
  })

  test('a player with no private row and no squad is still listed, with nulls rather than undefined', async () => {
    sb.setTables({ profiles: [{ id: 'p2', first_name: 'New', last_name: 'Signing', profile_private: null, team_memberships: null }] })
    const { result } = renderHook(() => usePlayers())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.players[0]).toMatchObject({ email: null, phone: null, dob: null, ec_name: null, ec_phone: null, teamKeys: [], teamIds: [] })
  })

  test('a membership whose team did not resolve keeps its id but adds no key', async () => {
    sb.setTables({ profiles: [{ ...SAM, team_memberships: [{ team_id: 't-old', teams: null }, SAM.team_memberships[0]] }] })
    const { result } = renderHook(() => usePlayers())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.players[0].teamKeys).toEqual(['xl'])
    expect(result.current.players[0].teamIds).toEqual(['t-old', 't-xl'])
  })

  test('no rows at all is an empty squad, not an error', async () => {
    sb.setTables({})
    const { result } = renderHook(() => usePlayers())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.players).toEqual([])
    expect(result.current.error).toBeNull()
  })

  test.each([
    ['the server refuses', (err) => sb.failWith('profiles', err), { message: 'permission denied', code: '42501' }],
    ['the network drops', (err) => sb.rejectWith('profiles', err), new TypeError('Load failed')],
  ])('a refresh that fails because %s keeps the squad on screen, sets error and logs the error object', async (_, fail, err) => {
    const { result } = renderHook(() => usePlayers())
    await waitFor(() => expect(result.current.players).toHaveLength(1))

    fail(err)
    await act(async () => { await result.current.refetch() })

    expect(result.current.error).toBe(err)
    expect(result.current.players).toHaveLength(1) // failed load is not an empty squad
    expect(result.current.loading).toBe(false)
    expect(logError).toHaveBeenCalledWith('fetch', err, { hook: 'usePlayers' })
  })

  test('a refetch after a failure clears the error', async () => {
    sb.failWith('profiles', { message: 'nope' })
    const { result } = renderHook(() => usePlayers())
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(result.current.players).toEqual([])

    sb.reset({ profiles: [SAM] })
    await act(async () => { await result.current.refetch() })
    expect(result.current.error).toBeNull()
    expect(result.current.players).toHaveLength(1)
  })
})

// The look PlayerForm takes at a player before it saves (NOT-55).
describe('fetchPlayer', () => {
  test('reads one player, in the same shape as the list', async () => {
    const { result } = renderHook(() => usePlayers())
    await waitFor(() => expect(result.current.players).toHaveLength(1))
    expect(await fetchPlayer('p1')).toEqual(result.current.players[0])
    expect(sb.calls.at(-1).args).toContainEqual(['eq', 'id', 'p1'])
  })

  test('it asks for every detail the form can change: one left out would open as a blank', async () => {
    await fetchPlayer('p1')
    const asked = sb.calls.at(-1).args.find(([method]) => method === 'select')[1]
    for (const k of Object.keys(playerDetails(null))) expect(asked.match(/\w+/g)).toContain(k)
  })

  test('nobody there is null', async () => {
    sb.setTables({ profiles: [] })
    expect(await fetchPlayer('p1')).toBeNull()
  })

  // What PlayerForm goes by to tell that this account is not a manager any more.
  test.each([[null], [[]]])('contact details this account may not read (%j) come back with no email', async (hidden) => {
    sb.setTables({ profiles: [{ ...SAM, profile_private: hidden }] })
    expect((await fetchPlayer('p1')).email).toBeNull()
  })

  test('it is one try: a repeat would hold the form on Saving', async () => {
    await fetchPlayer('p1')
    expect(sb.calls.at(-1).args).toContainEqual(['retry', false])
  })

  test('a failed read is thrown, never taken as nobody there', async () => {
    sb.failWith('profiles', { message: 'permission denied', code: '42501' })
    await expect(fetchPlayer('p1')).rejects.toMatchObject({ code: '42501' })
  })
})
