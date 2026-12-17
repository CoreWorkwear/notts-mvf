import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'

import ForegroundAlert from './ForegroundAlert'

// The banner a push becomes when the app is already open. It must go away on
// its own, wait while someone is reading it, open the right screen, and be
// flicked away upwards without that flick also counting as a tap.

const LINEUP = { title: 'Line-up is out', body: 'XL 11s v Carlton Rovers', kind: 'lineup', teamKey: 'xl', url: '/fixtures?open=f1' }
const onDismiss = vi.fn()
const onOpen = vi.fn()
const show = (alert = LINEUP) => render(<ForegroundAlert alert={alert} onDismiss={onDismiss} onOpen={onOpen} />)
const banner = () => screen.getByRole('complementary', { name: 'Match notification' })

// jsdom (25) has neither PointerEvent nor pointer capture. Without the class,
// Testing Library sends a bare Event whose pointerId, isPrimary and clientY are
// all undefined, which no browser ever does.
class PointerEventStandIn extends MouseEvent {
  constructor(type, init = {}) {
    super(type, init)
    this.pointerId = init.pointerId ?? 0
    this.isPrimary = init.isPrimary ?? false
    // Lets a test say how long a gesture took; a real event's clock is read-only.
    if (init.at !== undefined) Object.defineProperty(this, 'timeStamp', { value: init.at })
  }
}

beforeEach(() => {
  onDismiss.mockReset()
  onOpen.mockReset()
  if (!window.PointerEvent) vi.stubGlobal('PointerEvent', PointerEventStandIn)
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('ForegroundAlert — what it shows', () => {
  test('nothing at all without an alert', () => {
    show(null)
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  })

  test('the title, the body, and where a tap goes', () => {
    show()
    expect(screen.getByRole('status')).toHaveTextContent('Line-up is outXL 11s v Carlton Rovers')
    expect(screen.getByText(/View line-up/)).toBeInTheDocument()
    expect(banner().querySelector('img')).toHaveAttribute('src', '/push-xl.png')
  })

  test.each([
    ['avail', 'Confirm availability'],
    ['match', 'View fixture'],
    ['news', 'Read club news'],
    ['training', 'View training session'],
    ['something-new', 'Open'],
  ])('a %s alert offers "%s"', (kind, text) => {
    show({ ...LINEUP, kind })
    expect(screen.getByText(new RegExp(text))).toBeInTheDocument()
  })

  test('the Community badge for a Community alert, the club crest for anything else', () => {
    const { unmount } = show({ ...LINEUP, teamKey: 'community' })
    expect(banner().querySelector('img')).toHaveAttribute('src', '/push-community.png')
    unmount()
    // teamKey comes from a push payload: only the two known squads pick a file.
    show({ ...LINEUP, teamKey: '../../evil' })
    expect(banner().querySelector('img')).toHaveAttribute('src', '/pwa-192x192.png')
  })

  test('an alert with no body shows only its title', () => {
    show({ ...LINEUP, body: '' })
    expect(screen.getByRole('status')).toHaveTextContent(/^Line-up is out$/)
  })
})

describe('ForegroundAlert — taps', () => {
  test('tapping the alert opens its url', () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: /Line-up is out/ }))
    expect(onOpen).toHaveBeenCalledWith('/fixtures?open=f1')
    expect(onDismiss).not.toHaveBeenCalled()
  })

  test('the × dismisses without opening', () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  })
})

describe('ForegroundAlert — going away on its own', () => {
  test('dismisses itself after nine seconds, not before', () => {
    vi.useFakeTimers()
    show()
    act(() => { vi.advanceTimersByTime(8999) })
    expect(onDismiss).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  test('waits while it has focus, and starts the nine seconds again once focus leaves', () => {
    vi.useFakeTimers()
    show()
    const open = screen.getByRole('button', { name: /Line-up is out/ })
    act(() => { vi.advanceTimersByTime(5000) })
    act(() => { open.focus() })
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(onDismiss).not.toHaveBeenCalled()

    // Moving between its own two buttons is still reading it.
    act(() => { screen.getByRole('button', { name: 'Dismiss notification' }).focus() })
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(onDismiss).not.toHaveBeenCalled()

    act(() => { screen.getByRole('button', { name: 'Dismiss notification' }).blur() })
    act(() => { vi.advanceTimersByTime(8999) })
    expect(onDismiss).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  test('an alert that is taken away cancels its timer', () => {
    vi.useFakeTimers()
    const { rerender } = show()
    rerender(<ForegroundAlert alert={null} onDismiss={onDismiss} onOpen={onOpen} />)
    act(() => { vi.advanceTimersByTime(20_000) })
    expect(onDismiss).not.toHaveBeenCalled()
  })
})

describe('ForegroundAlert — the upward flick', () => {
  const down = (el, y, extra = {}) => fireEvent.pointerDown(el, { pointerId: 1, isPrimary: true, button: 0, clientX: 100, clientY: y, ...extra })
  const move = (el, y, extra = {}) => fireEvent.pointerMove(el, { pointerId: 1, isPrimary: true, clientX: 100, clientY: y, ...extra })
  const up = (el, y, extra = {}) => fireEvent.pointerUp(el, { pointerId: 1, isPrimary: true, clientX: 100, clientY: y, ...extra })

  test('a flick up dismisses, and the click the browser sends after it opens nothing', () => {
    show()
    const open = screen.getByRole('button', { name: /Line-up is out/ })
    down(open, 100)
    move(open, 60)
    up(open, 60)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    fireEvent.click(open, { detail: 1 })
    expect(onOpen).not.toHaveBeenCalled()
  })

  // Two ways to dismiss: far enough (over 28px) at any speed, or a short quick
  // flick (over 10px at more than 0.36px a millisecond).
  test.each([
    ['a slow drag past 28px', 40, 1000, true],
    ['a slow drag that stops short of it', 20, 1000, false],
    ['a short quick flick', 20, 20, true],
    ['a quick twitch of under 10px', 9, 5, false],
  ])('%s', (_, distance, ms, dismissed) => {
    show()
    const open = screen.getByRole('button', { name: /Line-up is out/ })
    down(open, 100, { at: 1000 })
    move(open, 100 - distance, { at: 1000 + ms })
    up(open, 100 - distance, { at: 1000 + ms })
    expect(onDismiss).toHaveBeenCalledTimes(dismissed ? 1 : 0)
  })

  test('a keyboard or screen-reader activation still opens after a flick was started', () => {
    show()
    const open = screen.getByRole('button', { name: /Line-up is out/ })
    down(open, 100)
    move(open, 60)
    fireEvent.pointerCancel(open, { pointerId: 1, clientX: 100, clientY: 60 })
    expect(onDismiss).not.toHaveBeenCalled()
    fireEvent.click(open, { detail: 0 })
    expect(onOpen).toHaveBeenCalledWith('/fixtures?open=f1')
  })

  test('a press that barely moves is a tap: nothing is dismissed and the click goes through', () => {
    show()
    const open = screen.getByRole('button', { name: /Line-up is out/ })
    down(open, 100)
    move(open, 97)
    up(open, 97)
    expect(onDismiss).not.toHaveBeenCalled()
    fireEvent.click(open, { detail: 1 })
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  test('a drag downwards is not a dismissal', () => {
    show()
    const open = screen.getByRole('button', { name: /Line-up is out/ })
    down(open, 100)
    move(open, 160)
    up(open, 160)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  test('a second finger and the right mouse button are ignored', () => {
    show()
    const open = screen.getByRole('button', { name: /Line-up is out/ })
    down(open, 100, { isPrimary: false })
    move(open, 40, { isPrimary: false })
    up(open, 40, { isPrimary: false })
    down(open, 100, { button: 2 })
    up(open, 40)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  test('another pointer cannot finish a flick it did not start', () => {
    show()
    const open = screen.getByRole('button', { name: /Line-up is out/ })
    down(open, 100)
    move(open, 40, { pointerId: 2 })
    up(open, 40, { pointerId: 2 })
    expect(onDismiss).not.toHaveBeenCalled()
    up(open, 40)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
