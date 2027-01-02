import { getImageType } from './imageType'

/** Concurrent renders of a module image share one read. A miss is not a permanent URL. */
export function createWebAssetSource(read: (path: string) => Promise<Uint8Array>) {
    const pending = new Map<string, Promise<string>>()
    // Keep first-visit fallback data bounded. A large card can contain thousands
    // of files, and base64 strings otherwise stay alive after leaving the chat.
    const fallback = new Map<string, string>()
    const maxChars = 16 * 1024 * 1024
    let chars = 0
    let controller: ServiceWorker | null

    function forget(path: string) {
        const previous = fallback.get(path)
        if (previous) {
            chars -= previous.length
            fallback.delete(path)
        }
    }

    async function load(path: string, key: string | null) {
        if (key) {
            try {
                const check = await fetch(`/sw/check/${key}`)
                if (check.ok && (await check.json()).able) return `/sw/img/${key}`
            } catch (error) {
                console.warn('Asset cache unavailable', error)
            }
        }

        const bytes = await read(path)
        if (!bytes?.byteLength) throw new Error(`File not found: ${path}`)
        // Older modules store WebP/JPEG data with .png filenames.
        const type = getImageType(bytes)
        const mime = type === 'Unknown' ? 'image/png' : `image/${type.toLowerCase()}`
        if (key) {
            try {
                const registered = await fetch(`/sw/register/${key}`, {
                    method: 'POST',
                    headers: { 'Content-Type': mime },
                    body: bytes as BodyInit
                })
                if (registered.ok && (await registered.json()).done) return `/sw/img/${key}`
            } catch (error) {
                // Cache Storage can be unavailable even though the original image is readable.
                console.warn('Could not cache asset', error)
            }
        }
        return `data:${mime};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`
    }

    return {
        get(path: string): Promise<string> {
            const current = pending.get(path)
            if (current) return current

            // The worker's cache can be evicted independently of the page (or
            // cleared in another tab). Recheck it on the next render, not for
            // every concurrent reference to the same asset.
            const worker = navigator.serviceWorker?.controller
            if (controller !== worker) {
                fallback.clear()
                chars = 0
                controller = worker
            }
            const cached = fallback.get(path)
            if (cached) return Promise.resolve(cached)
            const key = worker ? Buffer.from(path).toString('hex') : null
            const request = load(path, key).then(url => {
                if (url.startsWith('data:') && url.length <= maxChars && controller === worker && pending.get(path) === request) {
                    while (chars + url.length > maxChars) forget(fallback.keys().next().value)
                    fallback.set(path, url)
                    chars += url.length
                }
                return url
            }, error => {
                console.error(error)
                return ''
            }).finally(() => {
                if (pending.get(path) === request) pending.delete(path)
            })
            pending.set(path, request)
            return request
        },
        invalidate(path: string) {
            pending.delete(path)
            forget(path)
        }
    }
}
