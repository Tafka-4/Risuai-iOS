// @vitest-environment node
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import sharedSave from './sharedSave.cjs'

test('concurrent devices cannot overwrite the winning save, its files or its backup', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'risu-save-'))
    t.onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))
    let store = sharedSave(dir)
    const asset = Buffer.from('assets/avatar').toString('hex')
    const app = express()
    app.use(express.raw({ type: '*/*' }))
    app.get('/', (req, res) => store.read(req, res))
    app.post('/', (req, res) => store.write(req, res, store.databaseKey, req.body))
    app.post('/asset', (req, res) => store.write(req, res, asset, req.body))
    app.delete('/asset', (req, res) => store.remove(req, res, [asset]))
    const server = app.listen(0, '127.0.0.1')
    t.onTestFinished(() => server.close())
    await new Promise((resolve) => server.once('listening', resolve))
    const url = `http://127.0.0.1:${server.address().port}/`
    const put = (tag, body, suffix = '') => fetch(url + suffix, { method: 'POST', headers: { 'if-match': tag }, body })
    const empty = await fetch(url)
    assert.equal(await empty.text(), '')
    const first = (await put(empty.headers.get('etag'), 'first')).headers.get('etag')
    assert.equal((await put(first, 'image', 'asset')).status, 200)
    const writes = await Promise.all([put(first, 'phone'), put(first, 'desktop')])
    assert.deepEqual(writes.map((r) => r.status).sort(), [200, 412])
    const winner = writes[0].ok ? 'phone' : 'desktop'
    const tag = writes.find((r) => r.ok).headers.get('etag')
    assert.equal((await put(first, winner)).status, 200)
    assert.equal((await put(first, 'stale image', 'asset')).status, 412)
    assert.equal((await fetch(url + 'asset', { method: 'DELETE', headers: { 'if-match': first } })).status, 412)
    assert.equal(await fs.readFile(path.join(dir, asset), 'utf8'), 'image')
    store = sharedSave(dir)
    assert.equal((await fetch(url, { headers: { 'if-none-match': tag } })).status, 304)
    assert.equal(await (await fetch(url)).text(), winner)
    const backup = (await fs.readdir(dir)).find((name) =>
        Buffer.from(name, 'hex').toString().startsWith('database/dbbackup-')
    )
    assert.equal(await fs.readFile(path.join(dir, backup), 'utf8'), 'first')
})
