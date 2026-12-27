import { afterEach, describe, expect, it, vi } from 'vitest'
import { startIosViewport } from './iosViewport'

const root = document.documentElement
const height = () => root.style.getPropertyValue('--risu-visual-height')
const top = () => root.style.getPropertyValue('--risu-visual-top')
let stop: () => void

function openApp() {
    vi.useFakeTimers()
    const viewport = Object.assign(new EventTarget(), { height: 840, offsetTop: 0, scale: 1 })
    vi.stubGlobal('visualViewport', viewport)
    vi.stubGlobal('innerHeight', 840)
    stop = startIosViewport(window, true)
    return viewport
}

afterEach(() => {
    stop()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
})

describe('iOS home screen viewport', () => {
    it('follows the keyboard and focus pan, then restores the full height without a stale offset', () => {
        const viewport = openApp()
        expect(height()).toBe('840px')
        viewport.height = 486
        viewport.dispatchEvent(new Event('resize'))
        viewport.offsetTop = 92
        viewport.dispatchEvent(new Event('scroll'))
        vi.advanceTimersToNextFrame()
        expect(height()).toBe('486px')
        expect(top()).toBe('92px')
        expect(root.style.getPropertyValue('--risu-obscured-height')).toBe('354px')

        viewport.height = 840
        viewport.dispatchEvent(new Event('resize'))
        vi.advanceTimersToNextFrame()
        expect(height()).toBe('840px')
        expect(top()).toBe('0px')
        expect(root.style.getPropertyValue('--risu-obscured-height')).toBe('0px')
    })

    it('tracks Safari focus pan when innerHeight shrinks before offsetTop catches up', () => {
        const viewport = openApp()
        vi.spyOn(root, 'clientHeight', 'get').mockReturnValue(714)
        vi.stubGlobal('innerHeight', 384)
        vi.stubGlobal('scrollY', 332)
        viewport.height = 384
        window.dispatchEvent(new Event('scroll'))
        vi.advanceTimersToNextFrame()
        expect(top()).toBe('330px')
        expect(height()).toBe('384px')

        viewport.offsetTop = 330
        viewport.dispatchEvent(new Event('scroll'))
        vi.advanceTimersToNextFrame()
        expect(top()).toBe('330px')

        viewport.height = 714
        viewport.dispatchEvent(new Event('resize'))
        vi.advanceTimersToNextFrame()
        expect(top()).toBe('0px')
    })

    it('reveals a clipped field on resize and focus change, without fighting manual scrolling', () => {
        const viewport = openApp()
        const panel = document.createElement('div')
        panel.style.overflowY = 'auto'
        const name = document.createElement('input')
        const notes = document.createElement('textarea')
        panel.append(name, notes)
        document.body.append(panel)
        try {
            Object.defineProperties(panel, {
                clientHeight: { get: () => viewport.height - 100 },
                scrollHeight: { value: 900 }
            })
            name.getBoundingClientRect = () => new DOMRect(0, 40 - panel.scrollTop, 200, 44)
            notes.getBoundingClientRect = () => new DOMRect(0, 400 - panel.scrollTop, 200, 100)
            notes.focus()
            vi.advanceTimersToNextFrame()
            expect(panel.scrollTop).toBe(0)

            viewport.height = 400
            viewport.dispatchEvent(new Event('resize'))
            vi.advanceTimersToNextFrame()
            expect(panel.scrollTop).toBe(200)

            panel.scrollTop = 120
            viewport.dispatchEvent(new Event('scroll'))
            vi.advanceTimersToNextFrame()
            expect(panel.scrollTop).toBe(120)

            name.focus()
            vi.advanceTimersToNextFrame()
            expect(panel.scrollTop).toBe(40)
        } finally {
            panel.remove()
        }
    })

    it('ignores pinch zoom and rubber banding, then resizes on rotation', () => {
        const viewport = openApp()
        viewport.scale = 2
        viewport.height = 420
        viewport.dispatchEvent(new Event('resize'))
        vi.advanceTimersToNextFrame()
        expect(height()).toBe('840px')
        viewport.scale = 1
        viewport.height = 390
        viewport.offsetTop = -10
        vi.stubGlobal('innerHeight', 390)
        window.dispatchEvent(new Event('resize'))
        vi.advanceTimersToNextFrame()
        expect(height()).toBe('390px')
        expect(top()).toBe('0px')
    })

    it('blocks a new WebKit pinch, but lets an already zoomed page return to normal', () => {
        const viewport = openApp()
        const pinch = () => root.dispatchEvent(new Event('gesturestart', { cancelable: true }))
        expect(pinch()).toBe(false)
        viewport.scale = 2
        expect(pinch()).toBe(true)
        viewport.scale = 1
        stop()
        expect(pinch()).toBe(true)
    })

    it('does not reapply obsolete keyboard geometry after unmount', () => {
        const viewport = openApp()
        viewport.height = 470
        viewport.dispatchEvent(new Event('resize'))
        stop()
        viewport.dispatchEvent(new Event('scroll'))
        vi.advanceTimersToNextFrame()
        expect(height()).toBe('')
        expect(root.classList.contains('risu-ios')).toBe(false)
    })
})
