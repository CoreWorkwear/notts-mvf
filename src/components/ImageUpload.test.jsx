import { useState } from 'react'
import { beforeEach, describe, test, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../lib/storage', () => ({ uploadMedia: vi.fn() }))

import { uploadMedia } from '../lib/storage'
import ImageUpload from './ImageUpload'

describe('ImageUpload — the preview follows `current`', () => {
  // FixtureForm reuses one ImageUpload for whichever opponent is picked: the
  // badge preview must switch with it, not stay on the previous opponent's.
  test('a new `current` replaces the preview; null clears it', () => {
    const { rerender, container } = render(<ImageUpload folder="opponents" current="https://cdn/a.png" onUploaded={() => {}} />)
    expect(container.querySelector('.iu-preview img')).toHaveAttribute('src', 'https://cdn/a.png')

    rerender(<ImageUpload folder="opponents" current="https://cdn/b.png" onUploaded={() => {}} />)
    expect(container.querySelector('.iu-preview img')).toHaveAttribute('src', 'https://cdn/b.png')

    rerender(<ImageUpload folder="opponents" current={null} onUploaded={() => {}} />)
    expect(container.querySelector('.iu-preview img')).toBeNull()
  })
})

// NOT-53. Storage takes a headshot only from someone signed off and active, and
// the database now refuses the photo_url of anyone set to Inactive.
describe('ImageUpload: a photo that is refused', () => {
  const REFUSED = Object.assign(new Error('new row violates row-level security policy'), { statusCode: '403' })
  const pick = (container) => userEvent.upload(container.querySelector('input[type=file]'), new File(['x'], 'me.png', { type: 'image/png' }))
  beforeEach(() => { uploadMedia.mockReset() })

  // The You page around it: the account reads Inactive only once it is read again.
  function You({ onUploaded = async () => {} }) {
    const [account, setAccount] = useState({ active: true })
    return <ImageUpload folder="players/me" account={account} onRefused={async () => setAccount({ active: false })} onUploaded={onUploaded} />
  }

  test('their own photo, refused by storage: reads the account again and says why', async () => {
    uploadMedia.mockRejectedValue(REFUSED)
    const { container } = render(<You />)
    await pick(container)
    expect(await screen.findByText(/Account inactive\. Contact your manager\./)).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/row-level security/i)
    expect(screen.getByRole('button', { name: 'Upload image' })).toBeEnabled()
  })

  test('their own photo, uploaded but refused by the profile save: the same', async () => {
    uploadMedia.mockResolvedValue('https://cdn/new.png')
    const { container } = render(<You onUploaded={async () => { throw REFUSED }} />)
    await pick(container)
    expect(await screen.findByText(/Account inactive\. Contact your manager\./)).toBeInTheDocument()
  })

  test('a photo that cannot be read keeps its own message, and the account is left alone', async () => {
    uploadMedia.mockRejectedValue(new Error("That photo couldn't be read on this phone."))
    const onRefused = vi.fn()
    const { container } = render(<ImageUpload folder="players/me" account={{ active: true }} onRefused={onRefused} onUploaded={() => {}} />)
    await pick(container)
    expect(await screen.findByText(/That photo couldn't be read on this phone\./)).toBeInTheDocument()
    expect(onRefused).not.toHaveBeenCalled()
  })

  test('everywhere else (crest, badges, sponsors) a refusal shows as it came', async () => {
    uploadMedia.mockRejectedValue(REFUSED)
    const { container } = render(<ImageUpload folder="crest" onUploaded={() => {}} />)
    await pick(container)
    expect(await screen.findByText(/new row violates row-level security policy/)).toBeInTheDocument()
  })
})
