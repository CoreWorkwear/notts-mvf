import { describe, test, expect } from 'vitest'
import { osmEmbedUrl, directionsUrl, mapSearchUrl, w3wUrl } from './maps'

describe('osmEmbedUrl', () => {
  test('builds a bbox + marker around the point', () => {
    const u = osmEmbedUrl(52.95, -1.15)
    expect(u).toContain('openstreetmap.org/export/embed.html')
    expect(u).toContain('marker=52.95%2C-1.15')
    expect(u).toContain('bbox=-1.15400%2C52.94600%2C-1.14600%2C52.95400')
  })
  test('null when coords are missing', () => {
    expect(osmEmbedUrl(null, -1.15)).toBeNull()
    expect(osmEmbedUrl(52.95, null)).toBeNull()
  })
})

describe('directionsUrl', () => {
  test('routes to exact coords when present', () => {
    expect(directionsUrl({ lat: 52.95, lng: -1.15 })).toBe('https://www.google.com/maps/dir/?api=1&destination=52.95%2C-1.15')
  })
  test('falls back to the address, then venue', () => {
    expect(directionsUrl({ address: 'Stoke Lane, Gedling' })).toContain('destination=Stoke%20Lane%2C%20Gedling')
    expect(directionsUrl({ venue: 'Forest Rec' })).toContain('destination=Forest%20Rec')
  })
  test('null with nothing to go on', () => {
    expect(directionsUrl({})).toBeNull()
  })
})

describe('mapSearchUrl', () => {
  test('prefers coords, else address', () => {
    expect(mapSearchUrl({ lat: 1, lng: 2 })).toContain('query=1%2C2')
    expect(mapSearchUrl({ venue: 'The Rec' })).toContain('query=The%20Rec')
    expect(mapSearchUrl({})).toBeNull()
  })
})

describe('w3wUrl', () => {
  test('links a typed three-word address, with or without its slashes', () => {
    expect(w3wUrl('///filled.count.soap')).toBe('https://what3words.com/filled.count.soap')
    expect(w3wUrl(' filled.count.soap ')).toBe('https://what3words.com/filled.count.soap')
  })

  // The fixture screen dropped the typed value straight into the path, so a
  // "?" or "/" in it chose a different page on that site.
  test('whatever was typed stays one path segment', () => {
    expect(w3wUrl('///a.b.c?utm=x#frag')).toBe('https://what3words.com/a.b.c%3Futm%3Dx%23frag')
    expect(w3wUrl('///../business/login')).toBe('https://what3words.com/..%2Fbusiness%2Flogin')
    expect(new URL(w3wUrl('///a.b.c/../../x')).pathname.split('/')).toHaveLength(2)
  })

  test('nothing typed, nothing linked', () => {
    for (const empty of [null, undefined, '', '   ', '///', 42]) expect(w3wUrl(empty)).toBeNull()
  })
})

