// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { Zip, ZipDeflate } from 'fflate'
import realmImport from './realmImport.cjs'
import sharedSave from './sharedSave.cjs'

const card = JSON.stringify({ spec: 'chara_card_v3', data: { name: 'Fixture' } })
const asset = Buffer.alloc(85000, 251)
const assetKey = `assets/${createHash('sha256').update(asset).digest('hex')}.png`
const moduleData = Buffer.from([0, 1, 2, 255])

// Risu's writer prepends an optional JPEG and uses ZIP data descriptors.
function archive() {
    const chunks = [Buffer.from([255, 216, 255, 224, 0, 2, 255, 217])]
    const zip = new Zip((err, bytes) => {
        if (err) throw err
        chunks.push(bytes)
    })
    for (const [name, data] of [['card.json', Buffer.from(card)], ['module.risum', moduleData], ['assets/a', asset], ['assets/b', asset]]) {
        const entry = new ZipDeflate(name, { level: name === 'assets/a' ? 0 : 1 })
        zip.add(entry)
        entry.push(data, true)
    }
    zip.end()
    return Buffer.concat(chunks)
}

async function fixture(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'risu-realm-'))
    const shared = sharedSave(directory)
    const app = express()
    app.post('/', express.json(), realmImport(directory, shared))
    const server = app.listen(0, '127.0.0.1')
    const request = globalThis.fetch
    const upstream = vi.spyOn(globalThis, 'fetch')
    t.onTestFinished(async () => {
        upstream.mockRestore()
        server.close()
        await fs.rm(directory, { recursive: true, force: true })
    })
    await new Promise(resolve => server.once('listening', resolve))
    const post = (tag = '"empty"') => request(`http://127.0.0.1:${server.address().port}/`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'if-match': tag }, body: JSON.stringify({ id: 'fixture' })
    })
    return { post, directory, upstream }
}

function stream(data) {
    let offset = 0
    return new Response(new ReadableStream({ pull(controller) {
        if (offset >= data.length) return controller.close()
        controller.enqueue(new Uint8Array(data.subarray(offset, offset + 731)))
        offset += 731
    } }), { headers: { 'content-type': 'application/charx; charset=binary' } })
}

test('streams JPEG-prefixed CharX to hashed assets and returns only metadata and embedded module', async t => {
    const { upstream, post, directory } = await fixture(t)
    upstream.mockResolvedValueOnce(stream(archive()))
    const response = await post()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ cardData: card, moduleData: moduleData.toString('base64'), assets: { 'assets/a': assetKey, 'assets/b': assetKey } })
    const key = Buffer.from(assetKey).toString('hex')
    expect(await fs.readdir(directory)).toEqual([key])
    expect((await fs.readFile(path.join(directory, key))).equals(asset)).toBe(true)
})

test('rejects a stale revision and a broken stream without publishing any assets', async t => {
    const { upstream, post, directory } = await fixture(t)
    const data = archive()
    upstream.mockResolvedValueOnce(stream(data)).mockResolvedValueOnce(stream(data.subarray(0, 40000)))
    expect((await post('"other"')).status).toBe(412)
    expect((await post()).status).toBe(502)
    expect(await fs.readdir(directory)).toEqual([])
})

test('keeps legacy downloads in the browser and returns upstream backoff without replaying the request', async t => {
    const { upstream, post } = await fixture(t)
    upstream.mockResolvedValueOnce(new Response('image', { headers: { 'content-type': 'image/png' } }))
        .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '7' } }))
    expect((await post()).status).toBe(204)
    const limited = await post()
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('7')
    expect(upstream).toHaveBeenCalledTimes(2)
})
