// Which Storage objects sit behind a player's photo (plain ESM, vitest-tested).
// Shared by admin-delete-player (Deno), the app (src/lib/storage.js) and
// scripts/sweep-player-photos.mjs, so all three agree on what "this player's
// files" means.
//
// The media bucket is PUBLIC: a file stays downloadable at its URL for as long
// as the object exists, whatever happens to the row that pointed at it. Before
// this module nothing ever removed an object, so deleting a player, or a
// player swapping their photo, left the old headshot on the internet for good.
//
// Two layouts exist in the bucket:
//   players/<profile id>/<uuid>.<ext>   every self-upload, and every manager
//                                       upload from here on (PlayerForm)
//   players/<uuid>.<ext>                older manager uploads ("flat")
// A profile's own folder is unambiguous, so anything in it may go with the
// profile. A flat file carries no owner in its name, and photo_url is a column
// a member can point at any object in the bucket, so a flat file is only
// removed once nothing else references it.

const PUBLIC_PREFIX = '/storage/v1/object/public/media/'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The object path inside the media bucket that a public URL points at, or null.
// The "#mvf=256,512" fragment (src/lib/storage.js) never reaches Storage.
export function mediaObjectPath(url) {
  if (typeof url !== 'string' || url === '') return null
  let parsed
  try { parsed = new URL(url) } catch { return null }
  if (parsed.protocol !== 'https:' || !parsed.pathname.startsWith(PUBLIC_PREFIX)) return null
  let path
  try { path = decodeURIComponent(parsed.pathname.slice(PUBLIC_PREFIX.length)) } catch { return null }
  const parts = path.split('/')
  // No empty, dot or backslash segments: a path that is not exactly what
  // Storage would store is not one we hand to remove().
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part.includes('\\'))) return null
  return path
}

// The same URL without its fragment or query: what another row would hold if
// it pointed at the same object.
export function mediaBaseUrl(url) {
  return mediaObjectPath(url) ? url.split(/[?#]/)[0] : null
}

// The object and the thumbnail uploaded beside it. The thumbnail is listed
// whether or not the URL advertises one: removing a path that is not there is
// a no-op, and a thumbnail left behind is still a photo of the player.
export function withThumb(path) {
  const dot = path.lastIndexOf('.')
  if (dot <= path.lastIndexOf('/') || path.slice(0, dot).endsWith('-thumb')) return [path]
  return [path, path.slice(0, dot) + '-thumb' + path.slice(dot)]
}

// Paths a profile may remove when ITS photo changes: only inside its own
// folder. Empty for anything else (a flat file, the crest, another player's
// folder), which is left for the delete function or the sweep to judge.
export function ownPhotoPaths(url, profileId) {
  const path = mediaObjectPath(url)
  if (!path || !UUID.test(profileId ?? '')) return []
  return path.startsWith(`players/${profileId}/`) && path.split('/').length === 3 ? withThumb(path) : []
}

// A flat players/<file> path behind a URL, or null.
export function flatPlayerPath(url) {
  const path = mediaObjectPath(url)
  return path && path.startsWith('players/') && path.split('/').length === 2 ? path : null
}

// After a profile is deleted: remove everything in its folder, and its flat
// photo if no other row still uses it. Never throws and never blocks the
// delete: the profile is already gone, so a failure here is reported, logged
// and left for scripts/sweep-player-photos.mjs.
//   list(folder)        → { data: [{ name }], error }
//   remove(paths)       → { error }
//   isReferenced(base)  → boolean; a throw counts as "yes", so the file stays
export async function purgePlayerMedia({ profileId, photoUrl, list, remove, isReferenced }) {
  if (!UUID.test(profileId ?? '')) return { ok: false, removed: 0, reason: 'bad_profile_id' }
  const folder = `players/${profileId}`
  const paths = new Set()
  let ok = true
  let reason = null

  try {
    const { data, error } = await list(folder)
    if (error) throw error
    for (const item of data ?? []) {
      // A folder entry has no id; only files are removed.
      if (typeof item?.name === 'string' && item.name && item.id !== null) paths.add(`${folder}/${item.name}`)
    }
  } catch { ok = false; reason = 'list_failed' }

  for (const path of ownPhotoPaths(photoUrl, profileId)) paths.add(path)

  const flat = flatPlayerPath(photoUrl)
  if (flat) {
    let referenced = true
    try { referenced = (await isReferenced(mediaBaseUrl(photoUrl))) !== false } catch { referenced = true }
    if (!referenced) for (const path of withThumb(flat)) paths.add(path)
  }

  if (!paths.size) return { ok, removed: 0, reason }
  try {
    const { error } = await remove([...paths])
    if (error) throw error
  } catch { return { ok: false, removed: 0, reason: 'remove_failed' } }
  return { ok, removed: paths.size, reason }
}

// For the sweep: objects under players/ that no profile's photo_url points at.
//   objectPaths  every object path under players/ (files only)
//   photoUrls    every profiles.photo_url in the database
export function orphanedPlayerObjects(objectPaths, photoUrls) {
  const kept = new Set()
  for (const url of photoUrls ?? []) {
    const path = mediaObjectPath(url)
    if (path) for (const each of withThumb(path)) kept.add(each)
  }
  return [...new Set(objectPaths ?? [])]
    .filter((path) => typeof path === 'string' && path.startsWith('players/') && !kept.has(path))
    .sort()
}
