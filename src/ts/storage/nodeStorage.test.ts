import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('src/lang', () => ({
    language: { sharedSaveConflict: 'Conflict' }
}))

vi.mock('../platform', () => ({ isSharedServer: true }))

vi.mock('../alert', () => ({
    alertError: vi.fn(),
    alertInput: vi.fn(),
    waitAlert: vi.fn()
}))

vi.mock('../util', () => ({
    base64url: vi.fn(),
    getKeypairStore: vi.fn(),
    saveKeypairStore: vi.fn()
}))

import { NodeStorage } from './nodeStorage'

describe('NodeStorage.setItem', () => {
    const fetchMock = vi.fn()
    let storage:NodeStorage

    beforeEach(() => {
        fetchMock.mockReset()
        vi.stubGlobal('fetch', fetchMock)
        storage = new NodeStorage()
        vi.spyOn(storage as any, 'checkAuth').mockResolvedValue(undefined)
        vi.spyOn(storage, 'createAuth').mockResolvedValue('test-auth')
    })

    afterEach(() => {
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
    })

    it('keeps stale writes fenced if an edit interrupts a remote refresh', async () => {
        const db = 'database/database.bin'
        fetchMock
            .mockResolvedValueOnce(new Response('one', { headers: { etag: '"1"' } }))
            .mockResolvedValueOnce(new Response('two', { headers: { etag: '"2"' } }))
            .mockResolvedValueOnce(new Response(null, { status: 412 }))
        await storage.getItem(db)
        await storage.refreshDatabase(async () => false)
        await expect(storage.setItem(db, new Uint8Array([3]))).rejects.toThrow('Conflict')
        expect(fetchMock.mock.calls[2][1].headers['if-match']).toBe('"1"')
    })

    it('uses the applied snapshot revision for the next write and its result for polling', async () => {
        const db = 'database/database.bin'
        fetchMock
            .mockResolvedValueOnce(new Response('one', { headers: { etag: '"1"' } }))
            .mockResolvedValueOnce(new Response('two', { headers: { etag: '"2"' } }))
            .mockResolvedValueOnce(new Response('{"success":true}', { headers: { etag: '"3"' } }))
            .mockResolvedValueOnce(new Response(null, { status: 304 }))
        await storage.getItem(db)
        await storage.refreshDatabase(async bytes => new TextDecoder().decode(bytes) === 'two')
        await storage.setItem(db, new Uint8Array([3]))
        expect(fetchMock.mock.calls[2][1].headers['if-match']).toBe('"2"')
        const apply = vi.fn()
        await storage.refreshDatabase(apply)
        expect(fetchMock.mock.calls[3][1].headers['if-none-match']).toBe('"3"')
        expect(apply).not.toHaveBeenCalled()
    })

    it('keeps the exact upload and write precondition but signs again after a 429', async () => {
        const body = new Uint8Array([7, 9, 11])
        fetchMock
            .mockResolvedValueOnce(new Response('initial', { headers: { etag: '"1"' } }))
            .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '1' } }))
            .mockResolvedValueOnce(new Response(null, { status: 412 }))
        vi.mocked(storage.createAuth).mockImplementation(async () => String(Date.now()))
        await storage.getItem('database/database.bin')
        await expect(storage.setItem('assets/song.mp3', body)).rejects.toThrow('Conflict')
        const [, first, retry] = fetchMock.mock.calls
        expect(fetchMock).toHaveBeenCalledTimes(3)
        expect(retry[1].body).toEqual(body)
        expect(retry[1].headers['if-match']).toBe('"1"')
        expect(Number(retry[1].headers['risu-auth']) - Number(first[1].headers['risu-auth'])).toBeGreaterThanOrEqual(1000)
    })

    it('includes storage context and JSON server details for HTTP errors', async () => {
        fetchMock.mockResolvedValue(new Response(JSON.stringify({
            error: 'Failed to write storage item',
            code: 'ENOSPC',
            message: "ENOSPC: no space left on device, open './save/64617461626173652f64617461626173652e62696e'"
        }), {
            status: 507,
            statusText: 'Insufficient Storage',
            headers: {
                'content-type': 'application/json'
            }
        }))

        await expect(storage.setItem('database/database.bin', new Uint8Array(2048))).rejects.toThrow(
            'Node storage setItem failed.\n' +
            'Key: database/database.bin\n' +
            'Size: 2048 bytes (2.00 KiB)\n' +
            'HTTP: 507 Insufficient Storage\n' +
            'Server: Failed to write storage item | ENOSPC | ' +
            "ENOSPC: no space left on device, open './save/64617461626173652f64617461626173652e62696e'"
        )
    })

    it('includes structured server details for payload limit errors', async () => {
        fetchMock.mockResolvedValue(new Response(JSON.stringify({
            error: 'Storage payload is too large',
            code: 'PAYLOAD_TOO_LARGE',
            message: 'Storage writes are limited to 100 MiB.'
        }), {
            status: 413,
            statusText: 'Payload Too Large',
            headers: {
                'content-type': 'application/json'
            }
        }))

        await expect(storage.setItem('assets/example', new Uint8Array(3))).rejects.toThrow(
            'HTTP: 413 Payload Too Large\n' +
            'Server: Storage payload is too large | PAYLOAD_TOO_LARGE | Storage writes are limited to 100 MiB.'
        )
    })

    it('extracts useful text from an HTML error response', async () => {
        fetchMock.mockResolvedValue(new Response(
            '<!DOCTYPE html><html><body><pre>PayloadTooLargeError: request entity too large<br>at parser</pre></body></html>',
            {
                status: 413,
                statusText: 'Payload Too Large',
                headers: {
                    'content-type': 'text/html'
                }
            }
        ))

        await expect(storage.setItem('assets/example', new Uint8Array(3))).rejects.toThrow(
            'HTTP: 413 Payload Too Large\nServer: PayloadTooLargeError: request entity too large\nat parser'
        )
    })

    it('distinguishes network failures from HTTP failures', async () => {
        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

        await expect(storage.setItem('database/database.bin', new Uint8Array(3))).rejects.toThrow(
            'Node storage setItem request failed.\n' +
            'Key: database/database.bin\n' +
            'Size: 3 bytes\n' +
            'Cause: Failed to fetch'
        )
    })
})

describe('NodeStorage.createAuth', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
    })

    it('explains the secure context requirement when Web Crypto is unavailable', async () => {
        vi.stubGlobal('crypto', {})
        const storage = new NodeStorage()

        await expect(storage.createAuth()).rejects.toThrow('is not a secure context')
    })
})
