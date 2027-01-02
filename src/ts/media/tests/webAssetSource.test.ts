import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWebAssetSource } from '../webAssetSource'

const path = 'assets/module.png'
const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
const dataUrl = `data:image/gif;base64,${image.toString('base64')}`

afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('web asset loading', () => {
    it('shares reads but does not keep a missing image blank after it becomes available', async () => {
        vi.stubGlobal('navigator', { serviceWorker: { controller: null } })
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const read = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(image)
        const source = createWebAssetSource(read)
        expect(await Promise.all([source.get(path), source.get(path)])).toEqual(['', ''])
        expect(await source.get(path)).toBe(dataUrl)
        expect(read).toHaveBeenCalledTimes(2)
    })

    it('uses just the asset bytes on a first visit without a controlling service worker', async () => {
        vi.stubGlobal('navigator', { serviceWorker: { controller: null } })
        const fetch = vi.fn()
        vi.stubGlobal('fetch', fetch)
        const chunk = Buffer.concat([Buffer.from('header'), image, Buffer.from('other asset')])
        const source = createWebAssetSource(async () => chunk.subarray(6, 6 + image.length))
        expect(await source.get(path)).toBe(dataUrl)
        expect(fetch).not.toHaveBeenCalled()
    })

    it('keeps the image visible when the service worker cannot store it', async () => {
        vi.stubGlobal('navigator', { serviceWorker: { controller: {} } })
        vi.stubGlobal(
            'fetch',
            vi
                .fn()
                .mockResolvedValueOnce(Response.json({ able: false }))
                .mockResolvedValueOnce(new Response(null, { status: 507 }))
        )
        const read = vi.fn().mockResolvedValue(image)
        const source = createWebAssetSource(read)
        expect(await source.get(path)).toBe(dataUrl)
        expect(await source.get(path)).toBe(dataUrl)
        expect(read).toHaveBeenCalledTimes(1)
    })

    it('restores evicted worker images on the next render without duplicating simultaneous reads', async () => {
        vi.stubGlobal('navigator', { serviceWorker: { controller: {} } })
        const fetch = vi.fn()
            .mockResolvedValueOnce(Response.json({ able: true }))
            .mockResolvedValueOnce(Response.json({ able: false }))
            .mockResolvedValueOnce(Response.json({ done: true }))
        vi.stubGlobal('fetch', fetch)
        const read = vi.fn().mockResolvedValue(image)
        const source = createWebAssetSource(read)
        const url = `/sw/img/${Buffer.from(path).toString('hex')}`
        expect(await source.get(path)).toBe(url)
        expect(read).not.toHaveBeenCalled()
        expect(await Promise.all([source.get(path), source.get(path)])).toEqual([url, url])
        expect(read).toHaveBeenCalledTimes(1)
        expect(fetch.mock.calls.at(-1)[1].body).toEqual(image)
    })

    it('switches from first-visit data to worker URLs and back when control changes', async () => {
        const serviceWorker = { controller: null as object | null }
        vi.stubGlobal('navigator', { serviceWorker })
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ able: true })))
        const source = createWebAssetSource(async () => image)
        expect(await source.get(path)).toBe(dataUrl)
        serviceWorker.controller = {}
        expect(await source.get(path)).toBe(`/sw/img/${Buffer.from(path).toString('hex')}`)
        serviceWorker.controller = null
        expect(await source.get(path)).toBe(dataUrl)
    })

    it('never lets an old in-flight read repopulate an invalidated fallback', async () => {
        vi.stubGlobal('navigator', { serviceWorker: { controller: null } })
        // The project targets ES2023, before Promise.withResolvers.
        let finish: (bytes: Uint8Array) => void
        const old = new Promise<Uint8Array>(resolve => { finish = resolve })
        const read = vi.fn().mockReturnValueOnce(old).mockResolvedValue(image)
        const source = createWebAssetSource(read)
        const pending = source.get(path)
        source.invalidate(path)
        expect(await source.get(path)).toBe(dataUrl)
        finish(Uint8Array.of(1))
        await pending
        expect(await source.get(path)).toBe(dataUrl)
        expect(read).toHaveBeenCalledTimes(2)
    })

    it('uses the encoded worker URL only after registering the detected image format', async () => {
        vi.stubGlobal('navigator', { serviceWorker: { controller: {} } })
        const key = Buffer.from(path).toString('hex')
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(Response.json({ able: false }))
            .mockResolvedValueOnce(Response.json({ done: true }))
        vi.stubGlobal('fetch', fetch)
        const source = createWebAssetSource(async () => image)
        expect(await source.get(path)).toBe(`/sw/img/${key}`)
        expect(fetch).toHaveBeenCalledWith(
            `/sw/register/${key}`,
            expect.objectContaining({
                headers: { 'Content-Type': 'image/gif' },
                body: image
            })
        )
    })
})
