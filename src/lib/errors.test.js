import { readFileSync } from 'node:fs'
import { describe, test, expect } from 'vitest'
import { describeError, friendlyError, isNetworkError, isAuthStale, isClockSkew, isPermissionDenied, ownSaveError } from './errors'

describe('describeError — stack cap', () => {
  test('a huge stack is capped so the row stays under the DB context check', () => {
    const e = new Error('boom'); e.stack = 'x'.repeat(20000)
    expect(describeError(e).stack.length).toBeLessThanOrEqual(4000)
  })
})

describe('describeError — one shape for every error we meet', () => {
  test('a thrown Error keeps name, message and stack', () => {
    const d = describeError(new TypeError('Load failed'))
    expect(d).toMatchObject({ name: 'TypeError', message: 'Load failed', code: null, status: null })
    expect(d.stack).toContain('Load failed')
  })

  test('a PostgrestError-shaped object keeps code / details / hint / status', () => {
    const d = describeError({ message: 'permission denied for table availability', code: '42501', details: 'd', hint: 'h', status: 403 })
    expect(d).toMatchObject({ code: '42501', details: 'd', hint: 'h', status: 403 })
  })

  test('a DOMException from the fetch ceiling is a TimeoutError', () => {
    const d = describeError(new DOMException('Request timed out', 'TimeoutError'))
    expect(d.name).toBe('TimeoutError')
    expect(isNetworkError(d)).toBe(true)
  })

  test('a bare string, null and a non-Error reason all describe safely', () => {
    expect(describeError('boom').message).toBe('boom')
    expect(describeError(null).message).toBe('Unknown error')
    expect(describeError(42).message).toBe('42')
    // An `Event` handed to unhandledrejection used to log as "[object Event]".
    const d = describeError({ type: 'error', isTrusted: true })
    expect(d.message).not.toBe('[object Object]')
    expect(d.message).not.toBe('Unknown error')
  })

  test('a whole { data, error } response is unwrapped to its error', () => {
    const d = describeError({ data: null, error: { message: 'JWT expired', code: 'PGRST301' } })
    expect(d).toMatchObject({ message: 'JWT expired', code: 'PGRST301' })
  })

  test('caps the message so a runaway string cannot blow the row', () => {
    expect(describeError(new Error('x'.repeat(5000))).message).toHaveLength(1000)
  })
})

describe('classifiers', () => {
  test('network: WebKit "Load failed", Chrome "Failed to fetch", timeouts', () => {
    expect(isNetworkError(new TypeError('Load failed'))).toBe(true)
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true)
    expect(isNetworkError(new DOMException('aborted', 'AbortError'))).toBe(true)
    expect(isNetworkError({ message: 'permission denied', code: '42501' })).toBe(false)
  })

  test('clock skew is the one "JWT" failure a refresh cannot fix', () => {
    expect(isClockSkew({ message: 'JWT issued at future' })).toBe(true)
    expect(isAuthStale({ message: 'JWT expired', code: 'PGRST301' })).toBe(true)
    expect(isAuthStale({ message: 'JWT issued at future' })).toBe(false)
  })

  test('permission denied covers RLS refusals', () => {
    expect(isPermissionDenied({ message: 'new row violates row-level security policy for table "availability"' })).toBe(true)
    expect(isPermissionDenied({ code: '42501', message: 'permission denied' })).toBe(true)
  })
})

describe('friendlyError — club-voice copy a player can act on', () => {
  test.each([
    [new TypeError('Load failed'), /Check your connection and try again/],
    [{ message: 'JWT issued at future' }, /clock/],
    [{ message: 'JWT expired', code: 'PGRST301' }, /Sign out and sign in again/],
    [{ message: 'new row violates row-level security policy' }, /Permission denied/],
    [{ message: 'duplicate key value violates unique constraint', code: '23505' }, /already exists/],
    [{ message: 'Invalid login credentials' }, /wrong email or password/i],
    [{ message: 'User already registered' }, /already an account/],
    [{ message: 'Too many requests', status: 429 }, /minute/],
    [{ message: 'The object exceeded the maximum allowed size', status: 413 }, /File too large\. Choose a smaller photo/],
    [{ message: 'Internal error', status: 500 }, /Server unavailable\. Try again shortly\./],
  ])('%o → %s', (err, re) => {
    expect(friendlyError(err)).toMatch(re)
  })

  test('falls back to the caller copy, then the raw message, never to nothing', () => {
    expect(friendlyError({ message: 'weird thing' }, "Couldn't save that.")).toBe("Couldn't save that.")
    expect(friendlyError({ message: 'weird thing' })).toBe('weird thing')
    expect(friendlyError(null)).toMatch(/something went wrong/i)
  })

  test('never uses Americanisms', () => {
    const all = [new TypeError('Load failed'), { message: 'JWT expired' }, { code: '23505', message: '' }, { status: 500, message: 'x' }, null]
      .map((e) => friendlyError(e)).join(' ')
    expect(all).not.toMatch(/schedule|roster|soccer|field/i)
  })
})

describe('ownSaveError: why a change to your own details did not save', () => {
  const refused = { code: '42501', message: 'new row violates row-level security policy for table "profiles"' }

  test('refused on an Inactive account: the words on the Account inactive screen', () => {
    expect(ownSaveError(refused, { active: false }, 'fallback')).toBe('Account inactive. Contact your manager.')
  })

  test('refused on an Active account, or one we could not read: never a guess', () => {
    for (const profile of [{ active: true }, {}, null, undefined]) {
      expect(ownSaveError(refused, profile, 'fallback')).toBe('Permission denied.')
    }
  })

  // Set to Inactive, refused, brought back, then the sign-in lapses: the app still
  // holds the old status and cannot read a new one. Same code, different refusal.
  test('a lapsed sign-in is never put down to an Inactive account, even one we last read as Inactive', () => {
    expect(ownSaveError({ code: '42501', message: 'permission denied for table profiles' }, { active: false }, 'fallback')).toBe('Permission denied.')
  })

  test('a failure that is not a refusal is not blamed on the account', () => {
    expect(ownSaveError(new TypeError('Failed to fetch'), { active: false }, 'fallback')).toMatch(/connection/i)
    expect(ownSaveError({ message: 'odd' }, { active: false }, 'fallback')).toBe('fallback')
  })
})

// src/lib/supabase.js refuses a write itself while the phone is offline, in its
// own words. They have to be recognised here or the person is told to try again.
test('a write stopped because the phone is offline reads as a connection problem', () => {
  const line = readFileSync('src/lib/supabase.js', 'utf8').match(/new TypeError\("([^"]*offline[^"]*)"\)/)[1]
  expect(isNetworkError(new TypeError(line))).toBe(true)
  expect(friendlyError(new TypeError(line), 'fallback')).toBe('Connection failed. Check your connection and try again.')
})
