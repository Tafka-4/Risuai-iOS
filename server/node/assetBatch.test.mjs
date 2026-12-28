// @vitest-environment node
import { expect, test } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import assetBatch from './assetBatch.cjs'
import sharedSave from './sharedSave.cjs'

const key = data => `assets/${createHash('sha256').update(data).digest('hex')}.webp`
const disk = name => Buffer.from(name).toString('hex')
const entries = [[key('abc'), 3], [key('de'), 2]]

async function fixture(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'risu-batch-'))
    const app = express()
    const batch = assetBatch(dir, sharedSave(dir))
    app.post('/check', express.json(), batch.missing)
    app.post('/write', express.raw({ limit: '8mb' }), batch.write)
    const server = app.listen(0, '127.0.0.1')
    t.onTestFinished(async () => {
        server.close()
        await fs.rm(dir, { recursive: true, force: true })
    })
    await new Promise(resolve => server.once('listening', resolve))
    const post = (route, body, headers, revision) => fetch(`http://127.0.0.1:${server.address().port}/${route}`, {
        method: 'POST', body, headers: { 'if-match': revision, ...headers }
    })
    return {
        dir,
        check: (manifest = entries, tag = '"empty"') => post('check', JSON.stringify(manifest), { 'content-type': 'application/json' }, tag),
        write: (body, manifest = entries, tag = '"empty"') => post('write', body, {
            'content-type': 'application/octet-stream', 'x-risu-assets': JSON.stringify(manifest)
        }, tag)
    }
}

test('reports only missing or incomplete assets and stores each file at its content key', async t => {
    const { check, write, dir } = await fixture(t)
    await fs.writeFile(path.join(dir, disk(key('de'))), 'd')
    expect(await (await check()).json()).toEqual([true, true])
    expect((await write('abc', entries.slice(0, 1))).status).toBe(200)
    expect(await (await check()).json()).toEqual([false, true])
    expect(await (await write('abcde')).json()).toEqual({ saved: 2 })
    expect(await (await check()).json()).toEqual([false, false])
    for (const data of ['abc', 'de']) expect(await fs.readFile(path.join(dir, disk(key(data))), 'utf8')).toBe(data)
})

test('rejects stale revisions, bad hashes, truncated batches and trailing bytes before publication', async t => {
    const { check, write, dir } = await fixture(t)
    expect((await check(entries, '"stale"')).status).toBe(412)
    expect((await write('abcde', entries, '"stale"')).status).toBe(412)
    for (const body of ['abcd', 'abcxx', 'abcdef']) expect((await write(body)).status).toBe(400)
    expect((await check([['database/database.bin', 3]])).status).toBe(400)
    expect((await check([[key('abc'), 8 * 1024 ** 2 + 1]])).status).toBe(400)
    expect(await fs.readdir(dir)).toEqual([])
})
