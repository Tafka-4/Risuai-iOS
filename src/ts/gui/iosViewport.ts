import { IOS_REST_OFFSET, isIosSafariBrowser, startIosScrollRest } from './iosScrollRest'

// Safari may pan before the shell shrinks. Reveal the field in its own panels
// after layout, without scrolling the document or the chat behind a fixed modal.
function revealFocusedField(win: Window) {
    const field = win.document.activeElement
    if (!field?.matches('input:not([readonly]), textarea:not([readonly]), [contenteditable="true"]')) return

    for (let panel = field.parentElement; panel && panel.id !== 'app'; panel = panel.parentElement) {
        const style = win.getComputedStyle(panel)
        if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && panel.scrollHeight > panel.clientHeight) {
            const rect = field.getBoundingClientRect()
            const top = panel.getBoundingClientRect().top + panel.clientTop
            const bottom = top + panel.clientHeight
            const above = rect.top - top
            const below = rect.bottom - bottom
            // Leave an oversized editor alone if it already spans the panel.
            if (above < 0 && below < 0) panel.scrollTop += Math.max(above, below)
            if (above > 0 && below > 0) panel.scrollTop += Math.min(above, below)
        }
        if (style.position === 'fixed') break
    }
}

/** Keep the fixed app shell in the visible part of the layout viewport, not behind the keyboard. */
export function startIosViewport(win: Window, standalone: boolean) {
    const root = win.document.documentElement
    const { userAgent, maxTouchPoints } = win.navigator
    root.classList.add('risu-ios')
    const stopRest = isIosSafariBrowser(userAgent, maxTouchPoints, standalone)
        ? startIosScrollRest(win, root)
        : undefined

    const viewport = win.visualViewport
    // WebKit zooms small controls on focus and has its own pinch gesture, even
    // when the scroll container disallows pinch-zoom via touch-action.
    const meta = win.document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    const originalContent = meta?.content
    if (meta) meta.content = `${originalContent}, maximum-scale=1`
    const onGesture = (event: Event) => {
        if (!viewport || viewport.scale === 1) event.preventDefault()
    }
    root.addEventListener('gesturestart', onGesture, { passive: false })

    let frame: number | undefined
    let previousHeight = 0
    let focusChanged = false
    const update = () => {
        frame = undefined
        // If the browser overrides the zoom restriction, don't reflow while magnified.
        if (!viewport || viewport.scale !== 1 || viewport.height <= 0) return

        // Safari can shrink innerHeight to the keyboard viewport while the fixed
        // containing block stays full height. Its scroll event also precedes offsetTop.
        const layoutHeight = Math.max(root.clientHeight, win.innerHeight)
        const obscured = Math.max(0, layoutHeight - viewport.height)
        const pan = Math.max(viewport.offsetTop, win.scrollY - (stopRest ? IOS_REST_OFFSET : 0))
        const top = Math.max(0, Math.min(pan, obscured))
        root.style.setProperty('--risu-visual-height', `${viewport.height}px`)
        root.style.setProperty('--risu-visual-top', `${top}px`)
        root.style.setProperty('--risu-obscured-height', `${obscured}px`)
        if (focusChanged || viewport.height !== previousHeight) revealFocusedField(win)
        previousHeight = viewport.height
        focusChanged = false
    }
    const schedule = () => {
        frame ??= win.requestAnimationFrame(update)
    }
    const onFocus = () => {
        focusChanged = true
        schedule()
    }
    if (viewport) {
        update()
        root.addEventListener('focusin', onFocus)
        viewport.addEventListener('resize', schedule)
        viewport.addEventListener('scroll', schedule)
        win.addEventListener('resize', schedule)
        win.addEventListener('scroll', schedule, { passive: true })
        win.addEventListener('pageshow', schedule)
    }

    return () => {
        stopRest?.()
        root.removeEventListener('gesturestart', onGesture)
        root.removeEventListener('focusin', onFocus)
        if (meta) meta.content = originalContent
        viewport?.removeEventListener('resize', schedule)
        viewport?.removeEventListener('scroll', schedule)
        win.removeEventListener('resize', schedule)
        win.removeEventListener('scroll', schedule)
        win.removeEventListener('pageshow', schedule)
        if (frame !== undefined) win.cancelAnimationFrame(frame)
        root.classList.remove('risu-ios')
        root.style.removeProperty('--risu-visual-height')
        root.style.removeProperty('--risu-visual-top')
        root.style.removeProperty('--risu-obscured-height')
    }
}
