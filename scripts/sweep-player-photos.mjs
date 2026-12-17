// One-off (and repeatable) clear-out of player photos nothing points at.
//
// The media bucket is public, and until migration 0059 / this commit nothing
// removed a Storage object: a deleted player's headshot, and every headshot a
// player had replaced, stayed downloadable at its URL. The app now removes
// them as it goes; this clears what was left behind before that, and anything
// a failed removal leaves in future (admin-delete-player logs
// `media_purge_failed` when that happens).
//
// It only ever looks under players/. A file there is an orphan when no image
// URL in the database points at it or at the full-size image it is the
// thumbnail of (the rule is orphanedPlayerObjects in
// supabase/functions/_shared/media.js, covered by its tests).
//
//   DRY RUN (default, changes nothing, lists what would go):
//     SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=... node scripts/sweep-player-photos.mjs
//   DELETE:
//     ... node scripts/sweep-player-photos.mjs --delete
//
// Needs the service-role key (it lists the bucket and reads every profile), so
// run it from your own machine and never in CI. Deleted objects cannot be
// restored: read the dry-run list first.
import { createClient } from '@supabase/supabase-js'
import { orphanedPlayerObjects } from '../supabase/functions/_shared/media.js'

const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
const doDelete = process.argv.includes('--delete')
if (!url || !key) {
  console.error('Set SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.')
  process.exit(2)
}

const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
const bucket = admin.storage.from('media')
const PAGE = 1000

// Every file under a folder, one level of sub-folders deep (players/<id>/<file>).
async function listFiles(folder, depth = 0) {
  const files = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket.list(folder, { limit: PAGE, offset })
    if (error) throw new Error(`Could not list ${folder}: ${error.message}`)
    for (const item of data ?? []) {
      if (item.id === null) {
        if (depth < 1) files.push(...await listFiles(`${folder}/${item.name}`, depth + 1))
      } else files.push(`${folder}/${item.name}`)
    }
    if ((data ?? []).length < PAGE) break
  }
  return files
}

// Every image URL the database holds. profiles.photo_url is the one that
// should point under players/, but any column that does counts as a reference:
// a file something still shows is not an orphan.
const URL_COLUMNS = [
  ['profiles', 'photo_url'], ['results', 'motm_photo_url'], ['media_assets', 'url'],
  ['sponsors', 'logo_url'], ['opponents', 'badge_url'], ['clubs', 'crest_url'],
]
async function referencedUrls() {
  const urls = []
  for (const [table, column] of URL_COLUMNS) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await admin.from(table).select(column).not(column, 'is', null).order(column).range(from, from + PAGE - 1)
      if (error) throw new Error(`Could not read ${table}.${column}: ${error.message}`)
      urls.push(...(data ?? []).map((row) => row[column]))
      if ((data ?? []).length < PAGE) break
    }
  }
  return urls
}

const [objects, urls] = await Promise.all([listFiles('players'), referencedUrls()])
const orphans = orphanedPlayerObjects(objects, urls)
console.log(`${new URL(url).host}: ${objects.length} file(s) under players/, ${urls.length} image URL(s) in the database, ${orphans.length} orphan(s).`)
for (const path of orphans) console.log('  ' + path)

if (!orphans.length) process.exit(0)
if (!doDelete) {
  console.log('\nDry run: nothing was removed. Re-run with --delete to remove the files listed above.')
  process.exit(0)
}
let removed = 0
for (let i = 0; i < orphans.length; i += 100) {
  const batch = orphans.slice(i, i + 100)
  const { error } = await bucket.remove(batch)
  if (error) { console.error(`Removal failed after ${removed} file(s): ${error.message}`); process.exit(1) }
  removed += batch.length
}
console.log(`\nRemoved ${removed} file(s).`)
