import { supabase } from './supabase'
import { logError } from './logger'
// Plain ESM shared with the Edge Functions, so the app and admin-delete-player
// agree on which Storage objects belong to a player.
import { ownPhotoPaths } from '../../supabase/functions/_shared/media.js'

// What the canvas can hand back: WebP, or PNG where the browser has no WebP
// encoder. Nothing else is ever uploaded (see uploadMedia).
const extensions = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' }

export const UNREADABLE_PHOTO = "That photo couldn't be read on this phone. Try a JPEG or PNG."

async function renderAt(image, width, quality = 0.82) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = Math.max(1, Math.round(image.height * width / image.width))
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
  // Encoders without WebP support return PNG, preserving transparent badges.
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality))
  if (!blob) throw new Error('Image could not be resized')
  return blob
}

async function renditions(file, maxDim) {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const width = Math.max(1, Math.round(img.width * Math.min(1, maxDim / Math.max(img.width, img.height))))
    const full = await renderAt(img, width)
    const thumb = width > 256 ? await renderAt(img, 256) : null
    return { full, thumb, width }
  } finally { URL.revokeObjectURL(url) }
}

// Every upload is redrawn through a canvas first. That is what resizes it, and
// it is also what strips the file's metadata: a phone photo carries EXIF (GPS
// position, device, capture time) and the bucket is public. So there is NO
// fallback to sending the picked file as it is. When the redraw fails the
// upload is refused, because the original is the one thing that must not go up.
export async function uploadMedia(file, folder, { maxDim = 1200 } = {}) {
  let versions
  try { versions = await renditions(file, maxDim) }
  catch { throw new Error(UNREADABLE_PHOTO) }
  const { full, thumb, width } = versions
  const ext = extensions[full.type]
  if (!ext) throw new Error(UNREADABLE_PHOTO)
  const bucket = supabase.storage.from('media')
  const stem = folder + '/' + crypto.randomUUID()
  const path = stem + '.' + ext
  const options = { contentType: full.type, upsert: false, cacheControl: '31536000' }
  const { error } = await bucket.upload(path, full, options)
  if (error) throw error
  const original = bucket.getPublicUrl(path).data.publicUrl
  if (thumb && thumb.type === full.type) {
    try {
      const result = await bucket.upload(stem + '-thumb.' + ext, thumb, options)
      if (!result.error) return original + '#mvf=256,' + width
    } catch { /* The original is already usable on every screen. */ }
  }
  return original
}

// Remove the files behind a photo a profile no longer uses. Best effort and
// silent to the user: their new photo is already saved. Only ever touches the
// profile's own folder (ownPhotoPaths), and RLS holds a player to that too
// (media_players_folder_delete, migration 0059).
export async function removeReplacedPhoto(previousUrl, nextUrl, profileId) {
  const keep = new Set(ownPhotoPaths(nextUrl, profileId))
  const paths = ownPhotoPaths(previousUrl, profileId).filter((path) => !keep.has(path))
  if (!paths.length) return
  try {
    const { error } = await supabase.storage.from('media').remove(paths)
    if (error) throw error
  } catch (e) {
    logError('write', e, { op: 'removeReplacedPhoto', count: paths.length })
  }
}

// Point a profile at a freshly uploaded photo and clear the one it replaces.
// The bucket is public, so a replaced headshot left in place stays on the
// internet. If the save fails, the upload that never got used goes instead.
// Returns { error } like a Supabase call.
export async function saveProfilePhoto(profileId, url, previousUrl) {
  const { error } = await supabase.from('profiles').update({ photo_url: url }).eq('id', profileId)
  if (error) {
    await removeReplacedPhoto(url, null, profileId)
    return { error }
  }
  await removeReplacedPhoto(previousUrl, url, profileId)
  return { error: null }
}
