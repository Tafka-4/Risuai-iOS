import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('src/lang', () => ({
    language: { sharedSaveConflict: 'Conflict', nodeFileTooLarge: 'File exceeds 2 GiB' }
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

import { NodeStorage, nodeChunkSize } from './nodeStorage'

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

    it('keeps a Realm upload on one revision and starts later files on the acknowledged autosave', async () => {
        const db = 'database/database.bin'
        const encode = (name: string) => Buffer.from(name).toString('hex')
        let revision = '"initial"'
        const published: string[] = []
        fetchMock.mockImplementation(async (url, { headers }) => {
            if (url === '/api/read') return new Response('snapshot', { headers: { etag: revision } })
            if (headers['if-match'] !== revision) return new Response(null, { status: 412 })
            const key = headers['file-path']
            if (!key) return Response.json({ received: nodeChunkSize }, { status: 202 })
            published.push(key)
            if (key === encode(db)) revision = '"saved"'
            return Response.json({ success: true }, { headers: { etag: revision } })
        })
        await storage.getItem(db)
        const upload = storage.setItem('assets/portrait', new Uint8Array(nodeChunkSize + 1))
        const save = storage.setItem(db, new Uint8Array([2]))
        const file = storage.setItem('assets/expression', new Uint8Array([3]))
        const removal = storage.removeItem('database/dbbackup-1.bin')
        await Promise.all([upload, save, file, removal])
        expect(published).toEqual(['assets/portrait', db, 'assets/expression', 'database/dbbackup-1.bin'].map(encode))
    })

    it('does not apply a remote save while a streaming asset is still being prepared', async () => {
        const db = 'database/database.bin'
        fetchMock.mockResolvedValueOnce(new Response('save', { headers: { etag: '"1"' } }))
        await storage.getItem(db)
        const apply = vi.fn().mockResolvedValue(true)
        fetchMock.mockImplementation(async (url) => url === '/api/read'
            ? new Response('other device', { headers: { etag: '"2"' } })
            : new Response(null, { status: 412 }))
        const upload = storage.uploadChunks(1, async () => {
            await Promise.resolve()
            await storage.refreshDatabase(apply)
            return { key: 'assets/sprite', bytes: new Uint8Array([1]) }
        })
        await expect(upload).rejects.toThrow('Conflict')
        expect(apply).not.toHaveBeenCalled()
        expect(fetchMock.mock.calls.at(-1)[1].headers['if-match']).toBe('"1"')
        await storage.refreshDatabase(apply)
        expect(apply).toHaveBeenCalledOnce()
    })

    it('uploads only the missing RISUM assets and keeps the same save revision for both requests', async () => {
        const files = new Map([
            ['assets/one.png', Uint8Array.of(1, 2)],
            ['assets/two.mp3', Uint8Array.of(3, 4, 5)]
        ])
        fetchMock.mockResolvedValueOnce(new Response('db', { headers: { etag: '"1"' } }))
            .mockResolvedValueOnce(Response.json([false, true]))
            .mockResolvedValueOnce(Response.json({ saved: 1 }))
            .mockResolvedValueOnce(Response.json([false, false]))
        await storage.getItem('database/database.bin')
        await storage.saveAssets(files)
        await storage.saveAssets(files)
        const upload = fetchMock.mock.calls[2][1]
        expect(JSON.parse(upload.headers['x-risu-assets'])).toEqual([['assets/two.mp3', 3]])
        expect(upload.body.size).toBe(3)
        expect(upload.headers['if-match']).toBe('"1"')
        expect(fetchMock.mock.calls[1][1].headers['if-match']).toBe('"1"')
        expect(fetchMock).toHaveBeenCalledTimes(4)
    })

    it('never treats an unacknowledged asset batch as a completed import', async () => {
        const files = new Map([['assets/one.png', Uint8Array.of(1, 2)]])
        fetchMock.mockResolvedValueOnce(Response.json([]))
            .mockResolvedValueOnce(Response.json([true]))
            .mockResolvedValueOnce(Response.json({ saved: 0 }))
        await expect(storage.saveAssets(files)).rejects.toThrow('Invalid asset availability')
        await expect(storage.saveAssets(files)).rejects.toThrow('Incomplete asset batch')
    })

    it('writes a multi-part value in order and publishes the key only at the final byte', async () => {
        const bytes = new Uint8Array(nodeChunkSize + 1)
        bytes[0] = 31
        bytes[nodeChunkSize] = 44
        fetchMock
            .mockResolvedValueOnce(Response.json({ received: nodeChunkSize }, { status: 202 }))
            .mockResolvedValueOnce(Response.json({ success: true }))
        await storage.setItem('assets/large', bytes)
        const [first, last] = fetchMock.mock.calls.map(call => call[1])
        expect(first.headers['file-path']).toBeUndefined()
        expect(first.headers['content-range']).toBe(`bytes 0-${nodeChunkSize - 1}/${bytes.length}`)
        expect(first.headers['upload-id']).toBe(last.headers['upload-id'])
        expect(first.body[0]).toBe(31)
        expect(last.headers['file-path']).toBe(Buffer.from('assets/large').toString('hex'))
        expect(last.headers['content-range']).toBe(`bytes ${nodeChunkSize}-${nodeChunkSize}/${bytes.length}`)
        expect(last.body).toEqual(new Uint8Array([44]))
    })

    it('rejects an oversized file before decoding the first block', async () => {
        const read = vi.fn()
        await expect(storage.uploadChunks(2 * 1024 ** 3 + 1, read)).rejects.toThrow('File exceeds 2 GiB')
        expect(read).not.toHaveBeenCalled()
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('does not send the rest of an upload when the server acknowledged a different offset', async () => {
        fetchMock.mockResolvedValueOnce(Response.json({ received: 42 }, { status: 202 }))
        await expect(storage.setItem('assets/large', new Uint8Array(nodeChunkSize + 1))).rejects.toThrow('did not confirm')
        expect(fetchMock).toHaveBeenCalledTimes(1)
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
            message: 'Storage writes are limited to 2 GiB per file.'
        }), {
            status: 413,
            statusText: 'Payload Too Large',
            headers: {
                'content-type': 'application/json'
            }
        }))

        await expect(storage.setItem('assets/example', new Uint8Array(3))).rejects.toThrow(
            'HTTP: 413 Payload Too Large\n' +
            'Server: Storage payload is too large | PAYLOAD_TOO_LARGE | Storage writes are limited to 2 GiB per file.'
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
