import { renderHook, waitFor, act } from '@testing-library/react'
import { describe, test, expect, vi, beforeEach } from 'vitest'

const sb = await vi.hoisted(async () => (await import('../test/supabaseMock')).makeSupabaseMock())
const logError = vi.hoisted(() => vi.fn())
vi.mock('../lib/supabase', () => ({ supabase: sb.client }))
vi.mock('../lib/logger', () => ({ logError }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ profile: { club_id: 'club-1' } }) }))

import { useOpponents } from './useOpponents'

const ROVERS = { id: 'o1', name: 'Carlton Rovers', badge_url: null, home_venue: 'The Rec', home_address: null, home_postcode: 'NG4 1AA', is_league_team: true }

beforeEach(() => { logError.mockClear(); sb.reset({ opponents: [ROVERS] }) })

async function ready() {
  const hook = renderHook(() => useOpponents())
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  return hook
}

describe('useOpponents — loading', () => {
  test('lists the club\'s opponents by name', async () => {
    const { result } = await ready()
    expect(result.current.opponents).toEqual([ROVERS])
    expect(result.current.error).toBeNull()
    expect(sb.calls[0]).toMatchObject({ table: 'opponents', ops: ['select', 'order'] })
    expect(sb.calls[0].args[1]).toEqual(['order', 'name', { ascending: true }])
  })

  test('no rows is an empty list, not an error', async () => {
    sb.setTables({})
    const { result } = await ready()
    expect(result.current.opponents).toEqual([])
    expect(result.current.error).toBeNull()
  })

  test.each([
    ['the server refuses', (err) => sb.failWith('opponents', err), { message: 'permission denied', code: '42501' }],
    ['the network drops', (err) => sb.rejectWith('opponents', err), new TypeError('Load failed')],
  ])('a refresh that fails because %s keeps the list, sets error and logs the error object', async (_, fail, err) => {
    const { result } = await ready()
    fail(err)
    await act(async () => { await result.current.refetch() })
    expect(result.current.error).toBe(err)
    expect(result.current.opponents).toEqual([ROVERS])
    expect(logError).toHaveBeenCalledWith('fetch', err, { hook: 'useOpponents' })
  })
})

describe('useOpponents — saving', () => {
  test('a new opponent is inserted for this club, tidied: trimmed, postcode in capitals, blanks as null', async () => {
    const { result } = await ready()
    await act(async () => {
      await result.current.save({ name: '  Gedling Town ', home_venue: ' Riverside ', home_address: '   ', home_postcode: ' ng4 3ab ', is_league_team: 1, badge_url: '' })
    })
    expect(sb.writes).toEqual([{ table: 'opponents', op: 'insert', payload: {
      club_id: 'club-1', name: 'Gedling Town', home_venue: 'Riverside', home_address: null, home_postcode: 'NG4 3AB', is_league_team: true, badge_url: null,
    } }])
    // …and the list is read again afterwards.
    expect(sb.calls.filter((c) => c.ops.includes('select'))).toHaveLength(2)
  })

  test('fields left out altogether are saved as null / false, not undefined', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.save({ name: 'Friendly XI' }) })
    expect(sb.writes[0].payload).toEqual({
      club_id: 'club-1', name: 'Friendly XI', home_venue: null, home_address: null, home_postcode: null, is_league_team: false, badge_url: null,
    })
  })

  test('an existing opponent is updated by id and never re-attributed to a club', async () => {
    const { result } = await ready()
    await act(async () => { await result.current.save({ ...ROVERS, name: 'Carlton Rovers FC', badge_url: 'https://cdn/badge.png' }) })
    expect(sb.writes).toHaveLength(1)
    expect(sb.writes[0]).toMatchObject({ table: 'opponents', op: 'update' })
    expect(sb.writes[0].payload).toMatchObject({ name: 'Carlton Rovers FC', badge_url: 'https://cdn/badge.png', is_league_team: true })
    expect(sb.writes[0].payload).not.toHaveProperty('club_id')
    expect(sb.writes[0].payload).not.toHaveProperty('id')
    const update = sb.calls.find((c) => c.ops.includes('update'))
    expect(update.args).toContainEqual(['eq', 'id', 'o1'])
  })

  test('a refused save throws the error to the form and does not pretend to reload', async () => {
    const { result } = await ready()
    const refused = { message: 'duplicate key', code: '23505' }
    sb.failWith('opponents', refused)
    await expect(act(() => result.current.save({ name: 'Carlton Rovers' }))).rejects.toBe(refused)
    expect(sb.calls.filter((c) => c.ops.includes('select'))).toHaveLength(1)
  })
})
