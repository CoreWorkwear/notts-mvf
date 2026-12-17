import { beforeEach, describe, expect, test, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The logo picker uploads to Storage; here it is a button that reports a URL.
vi.mock('./ImageUpload', () => ({
  default: ({ label, current, onUploaded }) => (
    <button type="button" data-current={current ?? ''} onClick={() => onUploaded('https://cdn/new-logo.png')}>{label}</button>
  ),
}))

import SponsorForm, { SPONSOR_TIERS } from './SponsorForm'

const ACME = { id: 's1', name: 'Acme Scaffolding', tier: 'kit', website: 'acme.example', logo_url: 'https://cdn/acme.png', active: true }
const onSave = vi.fn()
const onClose = vi.fn()

// Sheets stay mounted and are opened by the prop (CLAUDE.md), so the form is
// always rendered through `open`, the way Sponsors.jsx does it.
const show = (props = {}) => render(<SponsorForm open onClose={onClose} onSave={onSave} {...props} />)
const nameInput = () => screen.getByPlaceholderText('e.g. CoreWorkwear')

beforeEach(() => { onSave.mockReset().mockResolvedValue(undefined); onClose.mockReset() })

describe('SponsorForm — adding', () => {
  test('starts as a blank main sponsor', () => {
    show()
    expect(screen.getByRole('heading', { name: 'New sponsor' })).toBeInTheDocument()
    expect(nameInput()).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Main / team sponsor' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(SPONSOR_TIERS[0].blurb)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload logo' })).toBeInTheDocument()
    // "Showing / Hidden" only makes sense for a sponsor that already exists.
    expect(screen.queryByRole('button', { name: /Showing|Hidden/ })).not.toBeInTheDocument()
  })

  test('a sponsor with no name is not saved: the field is marked, focused and explained', async () => {
    show()
    await userEvent.type(nameInput(), '   ')
    await userEvent.click(screen.getByRole('button', { name: 'Add sponsor' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Give the sponsor a name.')
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true')
    expect(nameInput()).toHaveFocus()
    expect(onSave).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    // Typing clears the mark; dismissing clears the message.
    await userEvent.type(nameInput(), 'Acme')
    expect(nameInput()).not.toHaveAttribute('aria-invalid')
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss message' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('saves what was entered and closes', async () => {
    show()
    await userEvent.type(nameInput(), 'Acme Scaffolding')
    await userEvent.click(screen.getByRole('button', { name: 'Man of the Match' }))
    expect(screen.getByText(SPONSOR_TIERS[2].blurb)).toBeInTheDocument()
    await userEvent.type(screen.getByPlaceholderText('coreworkwear.com'), 'acme.example')
    await userEvent.click(screen.getByRole('button', { name: 'Upload logo' }))
    expect(screen.getByRole('button', { name: 'Replace logo' })).toHaveAttribute('data-current', 'https://cdn/new-logo.png')
    await userEvent.click(screen.getByRole('button', { name: 'Add sponsor' }))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onSave).toHaveBeenCalledWith({ id: undefined, name: 'Acme Scaffolding', tier: 'motm', website: 'acme.example', logo_url: 'https://cdn/new-logo.png', active: true })
  })

  test('a failed save shows the reason and leaves the sheet open with the entry intact', async () => {
    onSave.mockRejectedValue(new Error('Only a manager can do that.'))
    show()
    await userEvent.type(nameInput(), 'Acme')
    await userEvent.click(screen.getByRole('button', { name: 'Add sponsor' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Only a manager can do that.')
    expect(onClose).not.toHaveBeenCalled()
    expect(nameInput()).toHaveValue('Acme')
    expect(screen.getByRole('button', { name: 'Add sponsor' })).toBeEnabled()
  })

  test('the button is held while the save is in flight', async () => {
    let done
    onSave.mockReturnValue(new Promise((resolve) => { done = resolve }))
    show()
    await userEvent.type(nameInput(), 'Acme')
    await userEvent.click(screen.getByRole('button', { name: 'Add sponsor' }))
    expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled()
    done()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})

describe('SponsorForm — editing', () => {
  test('opens on the sponsor as stored', () => {
    show({ sponsor: ACME })
    expect(screen.getByRole('heading', { name: 'Acme Scaffolding' })).toBeInTheDocument()
    expect(screen.getByText('EDIT SPONSOR')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Kit sponsor' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByPlaceholderText('coreworkwear.com')).toHaveValue('acme.example')
    expect(screen.getByRole('button', { name: 'Replace logo' })).toHaveAttribute('data-current', 'https://cdn/acme.png')
    expect(screen.getByRole('button', { name: 'Showing ✓' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('hiding a sponsor saves active:false against its id', async () => {
    show({ sponsor: ACME })
    await userEvent.click(screen.getByRole('button', { name: 'Showing ✓' }))
    expect(screen.getByRole('button', { name: 'Hidden' })).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(screen.getByRole('button', { name: 'Save sponsor' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onSave).toHaveBeenCalledWith({ ...ACME, active: false })
  })

  test('a sponsor stored as hidden opens as hidden', () => {
    show({ sponsor: { ...ACME, active: false, website: null, logo_url: null, tier: null } })
    expect(screen.getByRole('button', { name: 'Hidden' })).toBeInTheDocument()
    expect(screen.getByPlaceholderText('coreworkwear.com')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Upload logo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Main / team sponsor' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('reopening for a different sponsor resets the fields and clears the last error', async () => {
    onSave.mockRejectedValueOnce(new Error('nope'))
    const { rerender } = show({ sponsor: ACME })
    await userEvent.click(screen.getByRole('button', { name: 'Save sponsor' }))
    await screen.findByRole('alert')

    rerender(<SponsorForm open={false} onClose={onClose} onSave={onSave} sponsor={ACME} />)
    rerender(<SponsorForm open onClose={onClose} onSave={onSave} sponsor={null} />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(nameInput()).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Add sponsor' })).toBeInTheDocument()
  })
})
