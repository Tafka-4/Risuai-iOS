// @vitest-environment node
import { test, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import sharedSave from './sharedSave.cjs'
import storageWrite from './storageWrite.cjs'

const key = Buffer.from('assets/large').toString('hex')
const limit = 2 * 1024 ** 3

async function fixture(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'risu-write-'))
    const file = path.join(directory, key)
    await fs.writeFile(file, 'original')
    const store = sharedSave(directory)
    let write = storageWrite(directory, store)
    const app = express()
    app.post('/', (req, res, next) => {
        res.locals.deviceKey = req.headers.device
        write(req, res).catch(next)
    })
    const server = app.listen(0, '127.0.0.1')
    t.onTestFinished(async () => {
        server.close()
        await fs.rm(directory, { recursive: true, force: true })
    })
    await new Promise((resolve) => server.once('listening', resolve))
    const id = randomUUID()
    const post = (body, extra) => fetch(`http://127.0.0.1:${server.address().port}/`, {
        method: 'POST', headers: { 'content-type': 'application/octet-stream', 'if-match': '"empty"', device: 'one', ...extra }, body
    })
    const part = (range, body, extra) => post(body, { 'content-range': `bytes ${range}`, 'upload-id': id, ...extra })
    return {
        part, file, directory,
        publishDB: () => post('new save', { 'file-path': store.databaseKey }),
        restart: () => { write = storageWrite(directory, store) }
    }
}

test('publishes only ordered bytes from the original device, preserving the previous file until completion', async t => {
    const { part, file } = await fixture(t)
    expect((await part('0-2/7', 'abc')).status).toBe(202)
    expect((await part('4-6/7', 'def', { 'file-path': key })).status).toBe(409)
    expect((await part('3-6/7', 'defg', { 'file-path': key, device: 'two' })).status).toBe(409)
    expect((await part('3-6/7', 'def', { 'file-path': key })).status).toBe(400)
    expect(await fs.readFile(file, 'utf8')).toBe('original')
    expect((await part('3-6/7', 'defg', { 'file-path': key })).status).toBe(200)
    expect(await fs.readFile(file, 'utf8')).toBe('abcdefg')
})

test('rechecks the shared save revision at publication, not just at the first chunk', async t => {
    const { part, file, publishDB } = await fixture(t)
    expect((await part('0-2/5', 'abc')).status).toBe(202)
    expect((await publishDB()).status).toBe(200)
    expect((await part('3-4/5', 'de', { 'file-path': key })).status).toBe(412)
    expect(await fs.readFile(file, 'utf8')).toBe('original')
})

test('admits exactly 2 GiB, refuses larger totals, and reclaims interrupted partial files on startup', async t => {
    const { part, directory, file, restart } = await fixture(t)
    expect((await part(`0-0/${limit + 1}`, 'a')).status).toBe(413)
    expect((await part(`0-0/${limit}`, 'a')).status).toBe(202)
    restart()
    expect(await fs.readdir(directory)).toEqual([key])
    expect((await part(`1-1/${limit}`, 'b')).status).toBe(409)
    expect(await fs.readFile(file, 'utf8')).toBe('original')
})
