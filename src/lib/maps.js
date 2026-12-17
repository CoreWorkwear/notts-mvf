// Map + directions URL builders. Keyless: OpenStreetMap for the embed, a
// universal Google Maps directions link that hands off to the device's maps app.

// A small bounding box around a point → OSM's keyless embeddable map, with a
// marker on the venue. delta ~0.004° ≈ a few streets (a tight pitch-level zoom).
export function osmEmbedUrl(lat, lng, delta = 0.004) {
  if (lat == null || lng == null) return null
  const w = (lng - delta).toFixed(5)
  const s = (lat - delta).toFixed(5)
  const e = (lng + delta).toFixed(5)
  const n = (lat + delta).toFixed(5)
  return `https://www.openstreetmap.org/export/embed.html?bbox=${w}%2C${s}%2C${e}%2C${n}&layer=mapnik&marker=${lat}%2C${lng}`
}

// "Get directions" — opens the maps app to a route to the venue. Prefer exact
// coords; otherwise route to the typed address/venue. The universal Google Maps
// URL resolves to Apple/Google Maps on the relevant device.
export function directionsUrl({ lat, lng, address, venue } = {}) {
  if (lat != null && lng != null) {
    return `https://www.google.com/maps/dir/?api=1&destination=${lat}%2C${lng}`
  }
  const q = (address || venue || '').trim()
  if (!q) return null
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}`
}

// A plain "view on map" link (search by coords or address) for when there's no
// embed (e.g. coords missing).
export function mapSearchUrl({ lat, lng, address, venue } = {}) {
  if (lat != null && lng != null) return `https://www.google.com/maps/search/?api=1&query=${lat}%2C${lng}`
  const q = (address || venue || '').trim()
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : null
}

// what3words link for a typed "///filled.count.soap" (the slashes are how the
// address is written, not part of it). The value is whatever a manager typed,
// so it goes in as ONE encoded path segment: a stray "?", "#" or "/" cannot
// turn it into a different page on that site. Null when there is nothing left.
export function w3wUrl(words) {
  const clean = typeof words === 'string' ? words.trim().replace(/^\/+/, '').trim() : ''
  return clean ? `https://what3words.com/${encodeURIComponent(clean)}` : null
}

