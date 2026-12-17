import { beforeEach, describe, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

const store = vi.hoisted(() => ({
  rpc: vi.fn(),
  release: { enabled: true, loading: false, error: false, retry: vi.fn() },
}))
vi.mock('../lib/supabase', () => ({ supabase: { rpc: store.rpc } }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'mgr' }, profile: { club_id: 'club' }, club: null }) }))
vi.mock('../hooks/usePaymentsRelease', () => ({ usePaymentsRelease: () => store.release }))

import Fees from './Fees'
import { todayISO } from '../lib/format'

// The three subs rates every charge on a player's account is priced from. A
// rate is never edited in place: a new amount takes effect from a date.

const RATES = [
  { category: 'first_team', current_rate: { amount_pence: 500, effective_from: '2026-08-01' }, next_rate: { amount_pence: 600, effective_from: '2027-01-01' } },
  { category: 'community', current_rate: { amount_pence: 350, effective_from: '2026-08-01' }, next_rate: null },
  { category: 'training', current_rate: null, next_rate: null },
]

// Fee rates load from get_club_fee_rates; anything else is the save.
let rates
let saveAnswer
function wire() {
  store.rpc.mockImplementation(async (name) => (name === 'get_club_fee_rates' ? rates() : saveAnswer()))
}
const show = () => render(<MemoryRouter><Fees /></MemoryRouter>)
const card = (name) => screen.getByRole('heading', { name }).closest('section')
const saves = () => store.rpc.mock.calls.filter(([name]) => name === 'set_club_fee_rate')
const loads = () => store.rpc.mock.calls.filter(([name]) => name === 'get_club_fee_rates')

beforeEach(() => {
  store.rpc.mockReset()
  store.release = { enabled: true, loading: false, error: false, retry: vi.fn() }
  rates = () => ({ data: RATES, error: null })
  saveAnswer = () => ({ data: null, error: null })
  wire()
})

describe('Fees — before any rate is shown', () => {
  test('while the release check is running, a loader and no request for rates', () => {
    store.release = { ...store.release, enabled: false, loading: true }
    show()
    expect(screen.getByRole('status', { name: 'Loading fees…' })).toBeInTheDocument()
    expect(store.rpc).not.toHaveBeenCalled()
  })

  test('a failed release check says so and offers a retry, never "unavailable"', async () => {
    store.release = { ...store.release, enabled: false, error: true }
    show()
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't check whether club accounts are available.")
    expect(screen.queryByText('Club accounts are unavailable.')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(store.release.retry).toHaveBeenCalledTimes(1)
    expect(store.rpc).not.toHaveBeenCalled()
  })

  test('with club accounts switched off the rates are not requested', () => {
    store.release = { ...store.release, enabled: false }
    show()
    expect(screen.getByRole('status')).toHaveTextContent('Club accounts are unavailable.')
    expect(store.rpc).not.toHaveBeenCalled()
  })

  test('the rates are loading', () => {
    store.rpc.mockReturnValue(new Promise(() => {}))
    show()
    expect(screen.getByRole('status')).toHaveTextContent('Loading fee rates…')
    expect(screen.getByRole('link', { name: 'Back to Club admin' })).toHaveAttribute('href', '/manage')
  })

  test.each([
    ['the server answers with an error', () => ({ data: null, error: { code: '42501' } })],
    ['the request never lands', () => { throw new TypeError('Load failed') }],
  ])('%s → an error and a retry that loads them, not an empty page', async (_, failing) => {
    rates = failing
    show()
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the fee rates.")
    expect(screen.queryByRole('heading', { name: 'First Team match subs' })).not.toBeInTheDocument()

    rates = () => ({ data: RATES, error: null })
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'First Team match subs' })).toBeInTheDocument()
    expect(loads()).toHaveLength(2)
  })
})

describe('Fees — the three rates', () => {
  test('each shows its current amount and start date, a coming change if there is one, or "Not set"', async () => {
    show()
    await screen.findByRole('heading', { name: 'First Team match subs' })

    const first = card('First Team match subs')
    expect(first).toHaveTextContent('Current £5.00 from 1 Aug 2026')
    expect(first).toHaveTextContent('Next £6.00 from 1 Jan 2027')
    expect(within(first).getAllByText(/\d{4}$/, { selector: 'time' })[0]).toHaveAttribute('datetime', '2026-08-01')

    const community = card('Community match subs')
    expect(community).toHaveTextContent('Current £3.50 from 1 Aug 2026')
    expect(community).not.toHaveTextContent('Next')

    expect(card('Training session subs')).toHaveTextContent('Current Not set')
  })
})

describe('Fees — setting a rate', () => {
  async function open(name) {
    show()
    await screen.findByRole('heading', { name })
    await userEvent.click(within(card(name)).getByRole('button', { name: 'Set rate' }))
    return within(card(name))
  }
  async function enter(form, amount, date) {
    const input = form.getByLabelText('New amount (£)')
    await userEvent.clear(input)
    if (amount) await userEvent.type(input, amount)
    if (date !== undefined) {
      await userEvent.clear(form.getByLabelText('Effective from'))
      if (date) await userEvent.type(form.getByLabelText('Effective from'), date)
    }
  }

  test('the form starts from the current amount and today', async () => {
    const form = await open('First Team match subs')
    expect(form.getByLabelText('New amount (£)')).toHaveValue('5.00')
    expect(form.getByLabelText('Effective from')).toHaveValue(todayISO())
  })

  test('a rate that was never set starts blank', async () => {
    const form = await open('Training session subs')
    expect(form.getByLabelText('New amount (£)')).toHaveValue('')
  })

  test('saving sends the category, the amount in pence and the start date, then reloads the rates', async () => {
    const form = await open('Community match subs')
    await enter(form, '4.25', '2027-02-01')
    await userEvent.click(form.getByRole('button', { name: 'Save rate' }))

    await waitFor(() => expect(saves()).toHaveLength(1))
    expect(saves()[0][1]).toEqual({ p_category: 'community', p_amount_pence: 425, p_effective_from: '2027-02-01' })
    expect(await form.findByRole('status')).toHaveTextContent('Fee rate saved.')
    expect(form.queryByLabelText('New amount (£)')).not.toBeInTheDocument()
    await waitFor(() => expect(loads()).toHaveLength(2))
  })

  test('a rate of nil is allowed: free training is a real rate', async () => {
    const form = await open('Training session subs')
    await enter(form, '0')
    await userEvent.click(form.getByRole('button', { name: 'Save rate' }))
    await waitFor(() => expect(saves()).toHaveLength(1))
    expect(saves()[0][1]).toMatchObject({ p_category: 'training', p_amount_pence: 0 })
  })

  test.each([
    ['three decimal places', '4.255'],
    ['words', 'a fiver'],
    ['a negative amount', '-4'],
    ['more than the ledger can hold', '99999999999'],
  ])('%s is refused before anything is sent', async (_, amount) => {
    const form = await open('Community match subs')
    await enter(form, amount)
    await userEvent.click(form.getByRole('button', { name: 'Save rate' }))
    expect(await form.findByRole('alert')).toHaveTextContent('Enter a GBP amount with up to two decimal places and a start date.')
    expect(saves()).toHaveLength(0)
  })

  test.each([
    ['23505', 'A different amount is already set for this date. Choose another start date.'],
    ['42501', 'Club accounts are unavailable.'],
    ['57014', "Couldn't save the rate. Try again."],
  ])('a save refused with %s says why and keeps the form open', async (code, message) => {
    saveAnswer = () => ({ data: null, error: { code } })
    const form = await open('Community match subs')
    await enter(form, '4.25')
    await userEvent.click(form.getByRole('button', { name: 'Save rate' }))
    expect(await form.findByRole('alert')).toHaveTextContent(message)
    expect(form.getByLabelText('New amount (£)')).toHaveValue('4.25')
    expect(form.queryByRole('status')).not.toBeInTheDocument()
    expect(loads()).toHaveLength(1)
  })

  test('a save that never lands says so and can be tried again', async () => {
    saveAnswer = () => { throw new TypeError('Load failed') }
    const form = await open('Community match subs')
    await enter(form, '4.25')
    await userEvent.click(form.getByRole('button', { name: 'Save rate' }))
    expect(await form.findByRole('alert')).toHaveTextContent("Couldn't save the rate. Try again.")

    saveAnswer = () => ({ data: null, error: null })
    await userEvent.click(form.getByRole('button', { name: 'Save rate' }))
    expect(await form.findByRole('status')).toHaveTextContent('Fee rate saved.')
    expect(saves()).toHaveLength(2)
  })

  test('the button is held while the save is in flight', async () => {
    let answer
    saveAnswer = () => new Promise((resolve) => { answer = resolve })
    const form = await open('Community match subs')
    await userEvent.click(form.getByRole('button', { name: 'Save rate' }))
    expect(await form.findByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(form.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    answer({ data: null, error: null })
    expect(await form.findByRole('status')).toHaveTextContent('Fee rate saved.')
    expect(saves()).toHaveLength(1)
  })

  test('Cancel puts the card back without saving, and reopening clears the last error', async () => {
    const form = await open('Community match subs')
    await enter(form, 'nope')
    await userEvent.click(form.getByRole('button', { name: 'Save rate' }))
    await form.findByRole('alert')
    await userEvent.click(form.getByRole('button', { name: 'Cancel' }))
    expect(form.queryByLabelText('New amount (£)')).not.toBeInTheDocument()

    await userEvent.click(form.getByRole('button', { name: 'Set rate' }))
    expect(form.queryByRole('alert')).not.toBeInTheDocument()
    expect(form.getByLabelText('New amount (£)')).toHaveValue('3.50')
    expect(saves()).toHaveLength(0)
  })
})
