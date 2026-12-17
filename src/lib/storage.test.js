import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({ uploads: [], removed: [], updates: [], updateError: null, removeError: null, logged: [] }))
vi.mock('./supabase', () => ({
  supabase: {
    storage: {
      from: () => ({
        upload: async (path, body, options) => { h.uploads.push({ path, body, options }); return { error: null } },
        getPublicUrl: (path) => ({ data: { publicUrl: 'https://vgeosccpwsdosbcnpcve.supabase.co/storage/v1/object/public/media/' + path } }),
        remove: async (paths) => { h.removed.push(paths); return { error: h.removeError } },
      }),
    },
    from: (table) => ({
      update: (payload) => ({ eq: async (column, value) => { h.updates.push({ table, payload, column, value }); return { error: h.updateError } } }),
    }),
  },
}))
vi.mock('./logger', () => ({ logError: (...args) => { h.logged.push(args) } }))

import { uploadMedia, removeReplacedPhoto, saveProfilePhoto, UNREADABLE_PHOTO } from './storage'

const BASE = 'https://vgeosccpwsdosbcnpcve.supabase.co/storage/v1/object/public/media/'
const ME = 'a0000002-0000-0000-0000-000000000002'
const OTHER = 'a0000003-0000-0000-0000-000000000003'
// A stand-in for a phone photo: the bytes that would carry EXIF (GPS, device).
const original = () => new File(['EXIF-GPS-52.95,-1.15'], 'IMG_0001.jpg', { type: 'image/jpeg' })

// jsdom has no image decoder or canvas encoder; these stand in for the browser's.
function fakeBrowser({ decode = async () => {}, blobType = 'image/webp', width = 800, height = 600 } = {}) {
  vi.stubGlobal('Image', class { constructor() { this.width = width; this.height = height } decode() { return decode() } })
  URL.createObjectURL = () => 'blob:picked'
  URL.revokeObjectURL = () => {}
  vi.spyOn(document, 'createElement').mockImplementation(() => ({
    getContext: () => ({ drawImage() {} }),
    toBlob(done) { done(blobType ? new Blob(['redrawn-pixels'], { type: blobType }) : null) },
  }))
}

beforeEach(() => { h.uploads.length = 0; h.removed.length = 0; h.updates.length = 0; h.logged.length = 0; h.updateError = null; h.removeError = null })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('uploadMedia strips the original file', () => {
  test('uploads the canvas redraw, never the picked file', async () => {
    fakeBrowser()
    const file = original()
    const url = await uploadMedia(file, `players/${ME}`, { maxDim: 512 })
    expect(h.uploads).toHaveLength(2)
    for (const upload of h.uploads) {
      expect(upload.body).not.toBe(file)
      expect(upload.options.contentType).toBe('image/webp')
    }
    expect(h.uploads[0].path).toMatch(new RegExp(`^players/${ME}/[0-9a-f-]{36}\\.webp$`))
    expect(url).toMatch(/#mvf=256,512$/)
  })

  // The bug: when the redraw threw, the ORIGINAL file went up instead, EXIF
  // and all, into a bucket anyone can read.
  test('when the photo cannot be decoded, nothing is uploaded at all', async () => {
    fakeBrowser({ decode: async () => { throw new Error('decode failed') } })
    await expect(uploadMedia(original(), `players/${ME}`)).rejects.toThrow(UNREADABLE_PHOTO)
    expect(h.uploads).toEqual([])
  })

  test('when the canvas cannot encode it, nothing is uploaded at all', async () => {
    fakeBrowser({ blobType: null })
    await expect(uploadMedia(original(), `players/${ME}`)).rejects.toThrow(UNREADABLE_PHOTO)
    expect(h.uploads).toEqual([])
  })

  test('a browser with no WebP encoder uploads the PNG redraw', async () => {
    fakeBrowser({ blobType: 'image/png', width: 200, height: 200 })
    const url = await uploadMedia(original(), 'opponents', { maxDim: 256 })
    expect(h.uploads).toHaveLength(1)
    expect(h.uploads[0].path).toMatch(/^opponents\/[0-9a-f-]{36}\.png$/)
    expect(url).not.toContain('#mvf=')
  })
})

describe('a replaced photo is removed from the public bucket', () => {
  test('saving a new photo removes the old one and its thumbnail', async () => {
    const result = await saveProfilePhoto(ME, BASE + `players/${ME}/new.webp#mvf=256,512`, BASE + `players/${ME}/old.webp#mvf=256,512`)
    expect(result).toEqual({ error: null })
    expect(h.updates).toEqual([{ table: 'profiles', payload: { photo_url: BASE + `players/${ME}/new.webp#mvf=256,512` }, column: 'id', value: ME }])
    expect(h.removed).toEqual([[`players/${ME}/old.webp`, `players/${ME}/old-thumb.webp`]])
  })

  test('a first photo has nothing to clear', async () => {
    await saveProfilePhoto(ME, BASE + `players/${ME}/new.webp`, null)
    expect(h.removed).toEqual([])
  })

  test('if the save fails, the unused upload is removed and the old photo is kept', async () => {
    h.updateError = { code: '42501', message: 'refused' }
    const result = await saveProfilePhoto(ME, BASE + `players/${ME}/new.webp`, BASE + `players/${ME}/old.webp`)
    expect(result.error).toBe(h.updateError)
    expect(h.removed).toEqual([[`players/${ME}/new.webp`, `players/${ME}/new-thumb.webp`]])
  })

  test("never removes a file outside the profile's own folder", async () => {
    await removeReplacedPhoto(BASE + `players/${OTHER}/theirs.webp`, null, ME)
    await removeReplacedPhoto(BASE + 'players/flat.jpg', null, ME)
    await removeReplacedPhoto(BASE + 'crest/club.png', null, ME)
    expect(h.removed).toEqual([])
  })

  test('re-saving the same photo removes nothing, and a failed removal is logged, not thrown', async () => {
    await removeReplacedPhoto(BASE + `players/${ME}/same.webp`, BASE + `players/${ME}/same.webp#mvf=256,512`, ME)
    expect(h.removed).toEqual([])
    h.removeError = { message: 'storage down' }
    await expect(removeReplacedPhoto(BASE + `players/${ME}/old.webp`, null, ME)).resolves.toBeUndefined()
    expect(h.logged).toHaveLength(1)
    expect(h.logged[0][0]).toBe('write')
  })
})
