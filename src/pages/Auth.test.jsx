import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const auth = vi.hoisted(() => ({ signIn: null, signUp: null, sendPasswordReset: null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    signIn: (...a) => auth.signIn(...a), signUp: (...a) => auth.signUp(...a), sendPasswordReset: (...a) => auth.sendPasswordReset(...a),
    authNotice: null, clearAuthNotice: () => {},
  }),
}))
import Auth, { signUpError } from './Auth'
import { MIN_PASSWORD } from '../lib/constants'

beforeEach(() => {
  auth.signIn = vi.fn(async () => ({ error: null }))
  auth.signUp = vi.fn(async () => ({ data: { session: null }, error: null }))
  auth.sendPasswordReset = vi.fn(async () => ({ error: null }))
})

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
    // True only once signed off, and only while active (0039, 0062). "At any time" was not.
    expect(screen.getByText(/Once a manager has signed you off, you can see your details and change most of them under You, for as long as your account is active\./)).toBeInTheDocument()
    expect(screen.queryByText(/at any time/)).not.toBeInTheDocument()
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

// The screen used to print whatever Supabase Auth said. Its wording is not
// ours, changes between versions, and on sign-up it can confirm that an email
// address belongs to a member.
describe('Auth: errors are in the club voice and give nothing away', () => {
  test('a wrong password and an unknown email read exactly the same', async () => {
    auth.signIn = vi.fn(async () => ({ error: { message: 'Invalid login credentials', status: 400, code: 'invalid_credentials' } }))
    render(<Auth />)
    await userEvent.type(screen.getByLabelText('Email'), 'who@example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'not-the-password')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Wrong email or password.')).toBeInTheDocument()
    expect(screen.queryByText(/invalid login credentials/i)).not.toBeInTheDocument()
  })

  test('an Auth message we have never seen is not shown raw', async () => {
    auth.signIn = vi.fn(async () => ({ error: { message: 'Database error querying schema: relation auth.users', status: 400 } }))
    render(<Auth />)
    await userEvent.type(screen.getByLabelText('Email'), 'who@example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'whatever-it-is')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText(/Couldn't sign you in/)).toBeInTheDocument()
    expect(screen.queryByText(/auth\.users|Database error/)).not.toBeInTheDocument()
  })

  test('signing up with an address that already has an account does not say so', async () => {
    auth.signUp = vi.fn(async () => ({ data: null, error: { message: 'User already registered', status: 422, code: 'user_already_exists' } }))
    render(<Auth />)
    await userEvent.click(screen.getByRole('tab', { name: 'Join up' }))
    await userEvent.type(screen.getByLabelText('First name'), 'Joe')
    await userEvent.type(screen.getByLabelText('Surname'), 'Bloggs')
    await userEvent.type(screen.getByLabelText('Phone'), '07700900123')
    await userEvent.type(screen.getByLabelText('Email'), 'member@example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'x'.repeat(MIN_PASSWORD))
    await userEvent.click(screen.getByRole('button', { name: 'Supporter' }))
    await userEvent.click(screen.getByRole('button', { name: 'Sign up' }))
    expect(await screen.findByText(/Couldn't sign you up with those details/)).toBeInTheDocument()
    expect(screen.queryByText(/already registered|already an account/i)).not.toBeInTheDocument()
  })

  test('signUpError still passes on the things a person can act on', () => {
    expect(signUpError({ message: 'Failed to fetch' })).toMatch(/Connection failed/)
    expect(signUpError({ message: 'email rate limit exceeded', status: 429 })).toMatch(/Too many requests/)
    expect(signUpError({ message: 'Signups not allowed for this instance' })).toMatch(/Couldn't sign you up/)
  })

  test('a reset that fails says so plainly, without the raw message', async () => {
    auth.sendPasswordReset = vi.fn(async () => ({ error: { message: 'Unable to process request: smtp dial tcp 10.0.0.5:587', status: 400 } }))
    render(<Auth />)
    await userEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
    await userEvent.type(screen.getByLabelText('Email'), 'member@example.com')
    await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
    expect(await screen.findByText(/Couldn't send a reset link just now/)).toBeInTheDocument()
    expect(screen.queryByText(/smtp|Unable to process/)).not.toBeInTheDocument()
  })
})

