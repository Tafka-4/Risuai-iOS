import { getImageType } from './imageType'

/** Concurrent renders of a module image share one read. A miss is not a permanent URL. */
export function createWebAssetSource(read: (path: string) => Promise<Uint8Array>) {
    const sources = new Map<string, Promise<string>>()

    async function load(path: string) {
        // A registration doesn't mean the current page is controlled (notably on first visit).
        const key = navigator.serviceWorker?.controller ? Buffer.from(path).toString('hex') : null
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
        get(path: string) {
            const cached = sources.get(path)
            if (cached) return cached
            const pending = load(path).catch((error) => {
                if (sources.get(path) === pending) sources.delete(path)
                console.error(error)
                return ''
            })
            sources.set(path, pending)
            return pending
        },
        invalidate(path: string) {
            sources.delete(path)
        }
    }
}
