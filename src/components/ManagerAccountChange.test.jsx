import { beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../lib/supabase', () => ({ supabase: { rpc } }))

import ManagerAccountChange, { pendingAccountChange } from './ManagerAccountChange'
import { todayISO } from '../lib/format'

// This form moves money on a player's account: a fine, a balance adjustment, a
// reversal, or a receipt moved to the right player. Every save carries a
// request id, and the draft is kept (in memory and in sessionStorage) until
// the server has answered, so "did that go through?" is settled by sending the
// SAME request again, never by composing a second one.

const ENTRIES = [
  { id: 'cash', kind: 'receipt', source: 'cash', occurred_on: '2026-11-01', description: 'Cash on the day', amount_pence: 500 },
  { id: 'bank', kind: 'receipt', source: 'bank', occurred_on: '2026-11-02', description: 'Bank transfer', amount_pence: 1000 },
  { id: 'card', kind: 'receipt', source: 'stripe', occurred_on: '2026-11-03', description: 'Card payment', amount_pence: 700 },
  { id: 'subs', kind: 'charge', source: null, occurred_on: '2026-11-04', description: 'Match subs', amount_pence: -500 },
  { id: 'adj', kind: 'adjustment', source: null, occurred_on: '2026-11-05', description: 'Goodwill', amount_pence: 200 },
  { id: 'undone', kind: 'charge', source: null, occurred_on: '2026-11-06', description: 'Charged twice', amount_pence: -500 },
  { id: 'undo', kind: 'reversal', linked_entry_id: 'undone', occurred_on: '2026-11-06', description: 'Reversal', amount_pence: 500 },
]
const PLAYERS = [
  { id: 'self', first_name: 'Sam', last_name: 'Self', active: true, approved: true, is_player: true },
  { id: 'jo', first_name: 'Jo', last_name: 'Right', active: true, approved: true, is_player: true },
  { id: 'gone', first_name: 'Lee', last_name: 'Left', active: false, approved: true, is_player: true },
  { id: 'new', first_name: 'Pat', last_name: 'Pending', active: true, approved: false, is_player: true },
  { id: 'fan', first_name: 'Fay', last_name: 'Fan', active: true, approved: true, is_player: false },
]

// The in-memory drafts outlive a test, so each test works on its own player.
let seq = 0
let profileId
const onClose = vi.fn()
const onSaved = vi.fn()

function show(props = {}) {
  return render(<ManagerAccountChange profileId={profileId} actorId="mgr" entries={ENTRIES} players={PLAYERS}
    onClose={onClose} onSaved={onSaved} {...props} />)
}
const optionsOf = (name) => [...screen.getByRole('combobox', { name }).options].map((o) => o.textContent)
async function fill({ amount, reason = 'Late to the meet' } = {}) {
  if (amount !== undefined) await userEvent.type(screen.getByLabelText('Amount (£)'), amount)
  if (reason) await userEvent.type(screen.getByLabelText('Reason'), reason)
}
const submit = () => userEvent.click(screen.getByRole('button', { name: /Save change|Retry change/ }))

beforeEach(() => {
  profileId = `player-${++seq}`
  sessionStorage.clear()
  rpc.mockReset().mockResolvedValue({ data: null, error: null })
  onClose.mockReset()
  onSaved.mockReset()
})

describe('ManagerAccountChange — what is sent', () => {
  test('a fine is recorded in pence against this player, dated today', async () => {
    show()
    await fill({ amount: '5.50' })
    await submit()

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(rpc).toHaveBeenCalledTimes(1)
    const [name, args] = rpc.mock.calls[0]
    expect(name).toBe('record_account_fine')
    expect(args).toMatchObject({ p_profile_id: profileId, p_amount_pence: 550, p_reason: 'Late to the meet', p_occurred_on: todayISO() })
    expect(args.p_request_id).toMatch(/^[0-9a-f-]{36}$/)
    // Answered, so nothing is left to retry.
    expect(pendingAccountChange('mgr', profileId)).toBeNull()
  })

  test('an adjustment that decreases the balance is sent negative; an increase is not', async () => {
    show()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'adjustment')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Direction' }), 'debit')
    await fill({ amount: '12' })
    await submit()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(rpc).toHaveBeenLastCalledWith('record_account_adjustment', expect.objectContaining({ p_amount_pence: -1200 }))
  })

  test('an adjustment left on "Increase balance" is positive', async () => {
    show()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'adjustment')
    await fill({ amount: '3.05' })
    await submit()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(rpc).toHaveBeenLastCalledWith('record_account_adjustment', expect.objectContaining({ p_amount_pence: 305 }))
  })

  test('a reversal names the entry, and carries no amount or player of its own', async () => {
    show()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'reversal')
    expect(screen.queryByLabelText('Amount (£)')).not.toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Original transaction' }), 'subs')
    await fill()
    await submit()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const [name, args] = rpc.mock.calls[0]
    expect(name).toBe('reverse_account_entry')
    expect(args).toMatchObject({ p_entry_id: 'subs', p_reason: 'Late to the meet' })
    expect(args).not.toHaveProperty('p_amount_pence')
    expect(args).not.toHaveProperty('p_profile_id')
  })

  test('moving a receipt names the entry and the player it should have gone to', async () => {
    show({ profileId: 'self' })
    profileId = 'self'
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'correct')
    expect(screen.getByText(/The original receipt is reversed/)).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Original transaction' }), 'bank')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Correct player' }), 'jo')
    await fill({ reason: 'Paid in under the wrong name' })
    await submit()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(rpc).toHaveBeenLastCalledWith('correct_manual_receipt_player',
      expect.objectContaining({ p_entry_id: 'bank', p_profile_id: 'jo', p_reason: 'Paid in under the wrong name' }))
  })
})

describe('ManagerAccountChange — what can be chosen', () => {
  test('a reversal offers cash and bank receipts, charges and adjustments; never a card payment or anything already reversed', async () => {
    show()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'reversal')
    const offered = optionsOf('Original transaction').slice(1).join(' | ')
    expect(offered).toContain('Cash on the day')
    expect(offered).toContain('Bank transfer')
    expect(offered).toContain('Match subs')
    expect(offered).toContain('Goodwill')
    expect(offered).not.toContain('Card payment') // Stripe refunds its own
    expect(offered).not.toContain('Charged twice') // already reversed
    expect(offered).not.toContain('Reversal') // a reversal is not itself reversible
    expect(offered).toContain('£5.00')
  })

  test('only a manual receipt can be moved to another player', async () => {
    show()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'correct')
    expect(optionsOf('Original transaction')).toEqual([
      'Choose a transaction',
      expect.stringContaining('Cash on the day'),
      expect.stringContaining('Bank transfer'),
    ])
  })

  test('the receipt can only go to another signed-off, active player', async () => {
    show({ profileId: 'self' })
    profileId = 'self'
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'correct')
    expect(optionsOf('Correct player')).toEqual(['Choose a player', 'Jo Right'])
  })

  test('with nothing eligible the list says so', async () => {
    show({ entries: [ENTRIES[2]] })
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'reversal')
    expect(optionsOf('Original transaction')).toEqual(['No eligible transactions'])
  })

  test('switching action clears the chosen transaction and any error', async () => {
    show()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'reversal')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Original transaction' }), 'subs')
    fireEvent.submit(screen.getByRole('button', { name: 'Save change' }).closest('form'))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'correct')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Original transaction' })).toHaveValue('')
  })
})

describe('ManagerAccountChange — nothing is sent until the form makes sense', () => {
  const refusedLocally = async () => {
    expect(await screen.findByRole('alert')).toHaveTextContent('Complete the transaction, amount, date and reason fields shown above.')
    expect(rpc).not.toHaveBeenCalled()
    expect(pendingAccountChange('mgr', profileId)).toBeNull()
  }

  test.each([
    ['more than two decimal places', '1.234'],
    ['not a number', 'a fiver'],
    ['nil', '0'],
    ['negative', '-5'],
    ['more than the ledger can hold', '99999999999'],
  ])('amount: %s', async (_, amount) => {
    show()
    await fill({ amount })
    await submit()
    await refusedLocally()
  })

  test('a reason of only spaces', async () => {
    show()
    await userEvent.type(screen.getByLabelText('Amount (£)'), '5')
    await userEvent.type(screen.getByLabelText('Reason'), '   ')
    await submit()
    await refusedLocally()
  })

  test('no date', async () => {
    show()
    await fill({ amount: '5' })
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '' } })
    fireEvent.submit(screen.getByRole('button', { name: 'Save change' }).closest('form'))
    await refusedLocally()
  })

  test('a reversal with no transaction chosen', async () => {
    show()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'reversal')
    await fill()
    fireEvent.submit(screen.getByRole('button', { name: 'Save change' }).closest('form'))
    await refusedLocally()
  })

  test('a moved receipt with no player chosen', async () => {
    show()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'correct')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Original transaction' }), 'cash')
    await fill()
    fireEvent.submit(screen.getByRole('button', { name: 'Save change' }).closest('form'))
    await refusedLocally()
  })
})

describe('ManagerAccountChange — when the answer never arrives', () => {
  test('the SAME request is kept and retried, so the fine cannot land twice', async () => {
    rpc.mockRejectedValueOnce(new TypeError('Load failed'))
    show()
    await fill({ amount: '5' })
    await submit()

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't confirm this change. Retry the same request to check and save it once.")
    expect(onSaved).not.toHaveBeenCalled()
    // The form is replaced by what is waiting, and cannot be edited into a second request.
    expect(screen.getByRole('status')).toHaveTextContent('Add a fine')
    expect(screen.getByRole('status')).toHaveTextContent('Late to the meet')
    expect(screen.queryByLabelText('Amount (£)')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()

    const first = rpc.mock.calls[0][1]
    expect(pendingAccountChange('mgr', profileId).args).toEqual(first)

    await userEvent.click(screen.getByRole('button', { name: 'Retry change' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc.mock.calls[1]).toEqual(['record_account_fine', first])
    expect(pendingAccountChange('mgr', profileId)).toBeNull()
  })

  test('closing the sheet and coming back still shows the waiting request', async () => {
    rpc.mockRejectedValueOnce(new TypeError('Load failed'))
    const first = show()
    await fill({ amount: '5' })
    await submit()
    await screen.findByRole('button', { name: 'Retry change' })
    first.unmount()

    show()
    expect(screen.getByRole('button', { name: 'Retry change' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Late to the meet')
  })

  test('a reload still shows it: the draft is read back from sessionStorage', () => {
    const draft = { operation: 'adjustment', args: { p_request_id: 'r-1', p_reason: 'Paid for the pitch', p_occurred_on: '2026-12-01', p_profile_id: profileId, p_amount_pence: 4000 } }
    sessionStorage.setItem(`mvf:account-change:mgr:${profileId}`, JSON.stringify(draft))
    expect(pendingAccountChange('mgr', profileId)).toEqual(draft)
    show()
    expect(screen.getByRole('status')).toHaveTextContent('Adjust balance')
    expect(screen.getByRole('status')).toHaveTextContent('Paid for the pitch')
  })

  test('a retry the server refuses keeps the request rather than guessing it failed', async () => {
    const draft = { operation: 'fine', args: { p_request_id: 'r-2', p_reason: 'Late', p_occurred_on: '2026-12-01', p_profile_id: profileId, p_amount_pence: 500 } }
    sessionStorage.setItem(`mvf:account-change:mgr:${profileId}`, JSON.stringify(draft))
    rpc.mockResolvedValue({ data: null, error: { code: '23505', message: 'duplicate' } })
    show()
    await userEvent.click(screen.getByRole('button', { name: 'Retry change' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't confirm this change.")
    expect(rpc).toHaveBeenCalledWith('record_account_fine', draft.args)
    expect(pendingAccountChange('mgr', profileId)).toEqual(draft)
    expect(onSaved).not.toHaveBeenCalled()
  })

  test.each([
    ['not JSON', '{nope'],
    ['an action this form does not know', JSON.stringify({ operation: 'delete_everything', args: { p_request_id: 'x' } })],
    ['no request id', JSON.stringify({ operation: 'fine', args: {} })],
    ['null', 'null'],
  ])('a stored draft that is %s is ignored', (_, stored) => {
    sessionStorage.setItem(`mvf:account-change:mgr:${profileId}`, stored)
    expect(pendingAccountChange('mgr', profileId)).toBeNull()
    show()
    expect(screen.getByRole('button', { name: 'Save change' })).toBeInTheDocument()
  })

  test('with sessionStorage refusing writes the request is still kept in memory', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    try {
      rpc.mockRejectedValueOnce(new TypeError('Load failed'))
      show()
      await fill({ amount: '5' })
      await submit()
      await screen.findByRole('button', { name: 'Retry change' })
      expect(pendingAccountChange('mgr', profileId)?.operation).toBe('fine')
    } finally {
      setItem.mockRestore()
    }
  })
})

describe('ManagerAccountChange — when the server says no', () => {
  test('a first attempt refused for permission is dropped and the form comes back', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'permission denied' } })
    show()
    await fill({ amount: '5' })
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Club accounts are unavailable or you cannot make this correction.')
    expect(screen.getByRole('button', { name: 'Save change' })).toBeInTheDocument()
    expect(screen.getByLabelText('Amount (£)')).toHaveValue('5')
    expect(pendingAccountChange('mgr', profileId)).toBeNull()
    expect(onSaved).not.toHaveBeenCalled()
  })

  test.each(['22023', '23505', 'P0002'])('a first attempt refused with %s asks for the transaction to be checked', async (code) => {
    rpc.mockResolvedValue({ data: null, error: { code, message: 'refused' } })
    show()
    await fill({ amount: '5' })
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('The change was refused. Check the transaction and try again.')
    expect(pendingAccountChange('mgr', profileId)).toBeNull()
  })

  test('any other server error is treated as unconfirmed, not as refused', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'statement timeout' } })
    show()
    await fill({ amount: '5' })
    await submit()
    expect(await screen.findByRole('button', { name: 'Retry change' })).toBeInTheDocument()
    expect(pendingAccountChange('mgr', profileId)?.operation).toBe('fine')
  })
})

describe('ManagerAccountChange — the buttons', () => {
  test('a second tap while saving sends nothing more', async () => {
    let answer
    rpc.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    show()
    await fill({ amount: '5' })
    const form = screen.getByRole('button', { name: 'Save change' }).closest('form')
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    expect(rpc).toHaveBeenCalledTimes(1)
    answer({ data: null, error: null })
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
  })

  test('Cancel closes without sending', async () => {
    show()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(rpc).not.toHaveBeenCalled()
  })
})
