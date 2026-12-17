import { describe, test, expect, vi } from 'vitest'
import {
  mediaObjectPath, mediaBaseUrl, withThumb, ownPhotoPaths, flatPlayerPath, purgePlayerMedia, orphanedPlayerObjects,
} from './media.js'

const BASE = 'https://vgeosccpwsdosbcnpcve.supabase.co/storage/v1/object/public/media/'
const ME = 'a0000002-0000-0000-0000-000000000002'
const OTHER = 'a0000003-0000-0000-0000-000000000003'

describe('mediaObjectPath', () => {
  test('reads the object path out of a public media URL, ignoring the rendition fragment', () => {
    expect(mediaObjectPath(BASE + `players/${ME}/abc.webp#mvf=256,512`)).toBe(`players/${ME}/abc.webp`)
    expect(mediaObjectPath(BASE + 'crest/abc.png')).toBe('crest/abc.png')
  })

  test('anything that is not a clean public media URL is null', () => {
    for (const bad of [null, undefined, '', 'players/x.jpg', 'http://x.supabase.co/storage/v1/object/public/media/a.jpg',
      'https://x.supabase.co/storage/v1/object/sign/media/a.jpg', BASE, BASE + 'players//a.jpg',
      BASE + 'players/..%2Fcrest/a.png', BASE + 'players/a%5Cb.jpg', BASE + 'players/%zz.jpg']) {
      expect(mediaObjectPath(bad), String(bad)).toBeNull()
    }
  })

  test('a dot-segment URL resolves to the object the browser would really load', () => {
    // The URL parser collapses %2e%2e, so this IS the crest, and is treated as it.
    expect(mediaObjectPath(BASE + `players/${ME}/%2e%2e/%2e%2e/crest/a.png`)).toBe('crest/a.png')
    expect(ownPhotoPaths(BASE + `players/${ME}/%2e%2e/%2e%2e/crest/a.png`, ME)).toEqual([])
  })

  test('mediaBaseUrl drops the fragment so it matches what another row would hold', () => {
    expect(mediaBaseUrl(BASE + 'players/abc.jpg#mvf=256,512')).toBe(BASE + 'players/abc.jpg')
    expect(mediaBaseUrl('https://elsewhere.example/a.jpg')).toBeNull()
  })
})

describe('withThumb', () => {
  test('pairs an object with the thumbnail uploaded beside it', () => {
    expect(withThumb('players/x/abc.webp')).toEqual(['players/x/abc.webp', 'players/x/abc-thumb.webp'])
  })
  test('a thumbnail, or a name with no extension, stands alone', () => {
    expect(withThumb('players/x/abc-thumb.webp')).toEqual(['players/x/abc-thumb.webp'])
    expect(withThumb('players/x.y/abc')).toEqual(['players/x.y/abc'])
  })
})

describe('ownPhotoPaths', () => {
  test("a photo in the profile's own folder may go, thumbnail included", () => {
    expect(ownPhotoPaths(BASE + `players/${ME}/abc.webp#mvf=256,512`, ME))
      .toEqual([`players/${ME}/abc.webp`, `players/${ME}/abc-thumb.webp`])
  })

  test("nothing outside the profile's own folder is ever offered up", () => {
    // photo_url is self-editable to any object in the bucket, so pointing your
    // own row at somebody else's photo (or the crest) must not get it deleted.
    expect(ownPhotoPaths(BASE + `players/${OTHER}/abc.webp`, ME)).toEqual([])
    expect(ownPhotoPaths(BASE + 'players/abc.jpg', ME)).toEqual([])
    expect(ownPhotoPaths(BASE + 'crest/abc.png', ME)).toEqual([])
    expect(ownPhotoPaths(BASE + `players/${ME}/deeper/abc.webp`, ME)).toEqual([])
    expect(ownPhotoPaths(BASE + `players/${ME}/abc.webp`, 'not-a-uuid')).toEqual([])
    expect(ownPhotoPaths(null, ME)).toEqual([])
  })
})

test('flatPlayerPath recognises only the older players/<file> layout', () => {
  expect(flatPlayerPath(BASE + 'players/abc.jpg')).toBe('players/abc.jpg')
  expect(flatPlayerPath(BASE + `players/${ME}/abc.jpg`)).toBeNull()
  expect(flatPlayerPath(BASE + 'photos/abc.jpg')).toBeNull()
})

describe('purgePlayerMedia', () => {
  const deps = (over = {}) => ({
    list: vi.fn(async () => ({ data: [{ id: '1', name: 'new.webp' }, { id: '2', name: 'new-thumb.webp' }, { id: '3', name: 'old.jpg' }], error: null })),
    remove: vi.fn(async () => ({ error: null })),
    isReferenced: vi.fn(async () => false),
    ...over,
  })

  test("removes everything in the deleted profile's folder, not just the current photo", async () => {
    const d = deps()
    const result = await purgePlayerMedia({ profileId: ME, photoUrl: BASE + `players/${ME}/new.webp#mvf=256,512`, ...d })
    expect(d.list).toHaveBeenCalledWith(`players/${ME}`)
    expect(d.remove).toHaveBeenCalledTimes(1)
    expect(d.remove.mock.calls[0][0].sort()).toEqual([`players/${ME}/new-thumb.webp`, `players/${ME}/new.webp`, `players/${ME}/old.jpg`])
    expect(result).toEqual({ ok: true, removed: 3, reason: null })
  })

  test('an older flat headshot goes too, but only when no other row uses it', async () => {
    const free = deps({ list: vi.fn(async () => ({ data: [], error: null })) })
    await purgePlayerMedia({ profileId: ME, photoUrl: BASE + 'players/abc.jpg', ...free })
    expect(free.isReferenced).toHaveBeenCalledWith(BASE + 'players/abc.jpg')
    expect(free.remove).toHaveBeenCalledWith(['players/abc.jpg', 'players/abc-thumb.jpg'])

    const shared = deps({ list: vi.fn(async () => ({ data: [], error: null })), isReferenced: vi.fn(async () => true) })
    expect(await purgePlayerMedia({ profileId: ME, photoUrl: BASE + 'players/abc.jpg', ...shared })).toEqual({ ok: true, removed: 0, reason: null })
    expect(shared.remove).not.toHaveBeenCalled()

    const unsure = deps({ list: vi.fn(async () => ({ data: [], error: null })), isReferenced: vi.fn(async () => { throw new Error('down') }) })
    await purgePlayerMedia({ profileId: ME, photoUrl: BASE + 'players/abc.jpg', ...unsure })
    expect(unsure.remove).not.toHaveBeenCalled()
  })

  test("a photo_url pointed at somebody else's folder or the crest deletes nothing of theirs", async () => {
    const d = deps({ list: vi.fn(async () => ({ data: [], error: null })) })
    await purgePlayerMedia({ profileId: ME, photoUrl: BASE + `players/${OTHER}/theirs.webp`, ...d })
    await purgePlayerMedia({ profileId: ME, photoUrl: BASE + 'crest/club.png', ...d })
    expect(d.remove).not.toHaveBeenCalled()
    expect(d.isReferenced).not.toHaveBeenCalled()
  })

  test('folder entries are skipped, and no photo at all is not an error', async () => {
    const d = deps({ list: vi.fn(async () => ({ data: [{ id: null, name: 'nested' }], error: null })) })
    expect(await purgePlayerMedia({ profileId: ME, photoUrl: null, ...d })).toEqual({ ok: true, removed: 0, reason: null })
    expect(d.remove).not.toHaveBeenCalled()
  })

  test('never throws: a failed list or remove is reported, and the known photo is still attempted', async () => {
    const noList = deps({ list: vi.fn(async () => ({ data: null, error: { message: 'boom' } })) })
    const listed = await purgePlayerMedia({ profileId: ME, photoUrl: BASE + `players/${ME}/new.webp`, ...noList })
    expect(noList.remove).toHaveBeenCalledWith([`players/${ME}/new.webp`, `players/${ME}/new-thumb.webp`])
    expect(listed).toEqual({ ok: false, removed: 2, reason: 'list_failed' })

    const noRemove = deps({ remove: vi.fn(async () => { throw new Error('boom') }) })
    expect(await purgePlayerMedia({ profileId: ME, photoUrl: null, ...noRemove })).toEqual({ ok: false, removed: 0, reason: 'remove_failed' })

    expect(await purgePlayerMedia({ profileId: 'nope', photoUrl: null, ...deps() })).toMatchObject({ ok: false, removed: 0 })
  })
})

test('orphanedPlayerObjects: files under players/ that no profile points at', () => {
  const objects = [
    `players/${ME}/current.webp`, `players/${ME}/current-thumb.webp`, `players/${ME}/replaced.jpg`,
    `players/${OTHER}/gone.webp`, 'players/flat-kept.jpg', 'players/flat-orphan.jpg', 'crest/club.png',
  ]
  const urls = [BASE + `players/${ME}/current.webp#mvf=256,512`, BASE + 'players/flat-kept.jpg', null, 'https://elsewhere.example/x.jpg']
  expect(orphanedPlayerObjects(objects, urls)).toEqual([
    `players/${OTHER}/gone.webp`, `players/${ME}/replaced.jpg`, 'players/flat-orphan.jpg',
  ].sort())
  expect(orphanedPlayerObjects([], urls)).toEqual([])
})
