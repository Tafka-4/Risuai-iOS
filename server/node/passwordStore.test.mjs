import { afterEach, beforeEach, expect, it } from 'vitest'
import { hash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import passwordStore from './passwordStore.cjs'

const digest = (value) => hash('sha256', value)
const original = 'initial password fixture'
const replacement = 'updated password fixture'
let directory

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'risu-password-'))
})

afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('preserves the changing browser from a legacy installation and requires the new password elsewhere after restart', async () => {
    writeFileSync(join(directory, '__password'), digest(original))
    writeFileSync(join(directory, '__known_public_key_hashes.json'), JSON.stringify(['desktop', 'phone']))
    const store = passwordStore(directory)
    expect(store.knows('phone')).toBe(true)
    const proof = digest(store.challenge + replacement)
    expect(await store.change('desktop', proof, replacement)).toBe('success')
    expect(store.knows('phone')).toBe(false)
    const restarted = passwordStore(directory)
    expect(restarted.knows('desktop')).toBe(true)
    expect(restarted.knows('phone')).toBe(false)
    expect(await restarted.login(digest(original), 'phone')).toBe(false)
    expect(await restarted.login(digest(replacement), 'phone')).toBe(true)
    expect(passwordStore(directory).knows('phone')).toBe(true)
})

it('keeps access unchanged on invalid input, a missing signed confirmation, or a different device', async () => {
    const store = passwordStore(directory)
    await store.setup(digest(original))
    await store.login(digest(original), 'desktop')
    const sign = (value) => digest(store.challenge + value)
    expect(await store.change('unknown', sign(replacement), replacement)).toBe('unauthorized')
    expect(await store.change('desktop', undefined, replacement)).toBe('unauthorized')
    expect(await store.change('desktop', sign(original), replacement)).toBe('unauthorized')
    for (const invalid of ['', ' '.repeat(12), 'x'.repeat(11), 'x'.repeat(257)]) {
        expect(await store.change('desktop', sign(invalid), invalid)).toBe('invalid')
    }
    expect(await store.change('desktop', sign(original), original)).toBe('unchanged')
    expect(await passwordStore(directory).login(digest(original), 'phone')).toBe(true)
})

it('commits only one of two competing changes and rejects stale confirmations', async () => {
    const store = passwordStore(directory)
    await store.setup(digest(original))
    await store.login(digest(original), 'desktop')
    await store.login(digest(original), 'phone')
    const passwords = ['a'.repeat(12), 'b'.repeat(256)]
    const keys = ['desktop', 'phone']
    const proofs = passwords.map((p) => digest(store.challenge + p))
    const outcomes = await Promise.all(passwords.map((p, i) => store.change(keys[i], proofs[i], p)))
    expect([...outcomes].sort()).toEqual(['success', 'unauthorized'])
    const winner = outcomes.indexOf('success')
    expect(await store.change(keys[winner], proofs[winner], passwords[winner])).toBe('unauthorized')
    const restarted = passwordStore(directory)
    expect(restarted.knows(keys[1 - winner])).toBe(false)
    expect(await restarted.login(digest(passwords[winner]), 'new-device')).toBe(true)
})
