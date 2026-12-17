import { describe, test, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ signIn: vi.fn(), signUp: vi.fn(), sendPasswordReset: vi.fn(), authNotice: null, clearAuthNotice: vi.fn() }),
}))
import Auth from './Auth'

// The Join form takes a name, email and phone number from someone the club has
// never met. It said nothing about what happens to them.
describe('Auth: what the club does with your details', () => {
  test('the Join form says who sees your contact details, before the button that sends them', async () => {
    render(<Auth />)
    await userEvent.click(screen.getByRole('tab', { name: 'Join up' }))
    const lead = screen.getByText(/only shown to you and the club's managers/i)
    const submit = screen.getByRole('button', { name: 'Join the squad' })
    expect(lead.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('the fuller explanation covers who sees what, subs and leaving', async () => {
    render(<Auth />)
    await userEvent.click(screen.getByRole('tab', { name: 'Join up' }))
    expect(screen.getByText('How your details are used')).toBeInTheDocument()
    for (const heading of ['What the club keeps', 'Who sees it', 'Subs', 'Where it is held', 'Leaving', 'Your details, your say']) {
      expect(screen.getByText(heading)).toBeInTheDocument()
    }
    expect(screen.getByText(/Ask a manager to delete your account/)).toBeInTheDocument()
  })

  test('signing in, where nothing new is collected, does not carry it', () => {
    render(<Auth />)
    expect(screen.queryByText('How your details are used')).not.toBeInTheDocument()
  })

  test('club vocabulary: Manager and players, never the older terms', async () => {
    render(<Auth />)
    await userEvent.click(screen.getByRole('tab', { name: 'Join up' }))
    const text = document.body.textContent
    expect(text).not.toMatch(/gaffer|the lads|roster|soccer/i)
  })
})
