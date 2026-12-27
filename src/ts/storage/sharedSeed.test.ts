// @vitest-environment happy-dom

import { compressSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { languageKorean } from 'src/lang/ko'
import { AutoStorage } from './autoStorage'
import type { Database } from './database.svelte'
import { decodeRisuSave, encodeRisuSave } from './risuSave'
import { saveKVSourceFromData, type SaveKVData } from './saveKV'

const mocks = vi.hoisted(() => ({
    forage: new Map<string, unknown>(),
    opfs: new Map<string, Uint8Array>(),
    cold: new Map<string, Uint8Array>(),
    server: new Map<string, Uint8Array>(),
    select: vi.fn(),
    confirm: vi.fn()
}))

vi.mock('src/ts/platform', () => ({ isSharedServer: true, isNodeServer: true, isTauri: false }))
vi.mock('../polyfill', () => ({ safeStructuredClone: structuredClone }))
vi.mock('../sionyw', () => ({ isSionywActive: vi.fn() }))
vi.mock('../alert', () => ({
    alertSelect: mocks.select,
    alertConfirm: mocks.confirm,
    alertWait: vi.fn(),
    alertClear: vi.fn()
}))
vi.mock('../globalApi.svelte', () => ({
    getUncleanablesSync: (db: Database) => [db.userIcon, ...(db.characters ?? []).map((c) => c.image)].filter(Boolean)
}))
vi.mock('./database.svelte', () => ({ presetTemplate: { name: 'Default' } }))
vi.mock('./accountStorage', () => ({ AccountStorage: class {} }))
vi.mock('./nodeStorage', () => ({
    NodeStorage: class {
        async getItem(key: string) {
            return mocks.server.get(key) ?? null
        }
        async setItem(key: string, data: Uint8Array) {
            mocks.server.set(key, data)
        }
    }
}))
vi.mock('./opfsStorage', () => ({
    OpfsStorage: class {
        async getItem(key: string) {
            return mocks.opfs.get(key) ?? null
        }
    }
}))
vi.mock('localforage', () => ({
    default: {
        createInstance: ({ name }: { name: string }) => ({
            keys: async () => (name === 'inlay' ? ['voice'] : [...mocks.forage.keys()]),
            getItem: async (key: string) =>
                name === 'risuai'
                    ? (mocks.forage.get(key) ?? null)
                    : { name: 'voice', ext: 'wav', data: new Blob(['sample'], { type: 'audio/wav' }), type: 'audio' }
        })
    }
}))

const dbKey = 'database/database.bin'
const kv: SaveKVData = { prefs: { version: 1, entries: [{ k: 'view', v: 'list' }] } }

async function save(overrides: Partial<Database> = {}) {
    const db = {
        didFirstSetup: true,
        language: 'ko',
        characters: [],
        botPresets: [{ name: 'Preset' }],
        plugins: [],
        loadouts: [],
        modules: [],
        pluginCustomStorage: {},
        ...overrides
    } as Database
    return await encodeRisuSave(db, { kv: saveKVSourceFromData(kv) })
}

beforeEach(() => {
    localStorage.clear()
    for (const map of [mocks.forage, mocks.opfs, mocks.cold, mocks.server]) map.clear()
    mocks.select.mockReset().mockResolvedValue('0')
    mocks.confirm.mockReset().mockResolvedValue(false)
    vi.stubGlobal('safeStructuredClone', (value: unknown) => JSON.parse(JSON.stringify(value)))
    vi.stubGlobal('navigator', {
        language: 'ko-KR',
        storage: {
            getDirectory: async () => ({
                getFileHandle: async (name: string) => {
                    const data = mocks.cold.get(name)
                    if (!data) throw new Error(`Missing ${name}`)
                    return { getFile: async () => ({ arrayBuffer: async () => data.buffer }) }
                }
            })
        }
    })
})

afterEach(() => vi.unstubAllGlobals())

describe('shared server startup', () => {
    it('ignores existing account sync preferences and never seeds over an existing server', async () => {
        localStorage.setItem('accountst', 'able')
        localStorage.setItem('dosync', 'sync')
        mocks.forage.set(dbKey, await save())
        const existing = await save({ language: 'en' })
        mocks.server.set(dbKey, existing)
        const storage = new AutoStorage()
        expect(await storage.getItem(dbKey)).toBe(existing)
        expect(await storage.checkAccountSync()).toBe(false)
        expect(storage.isAccount).toBe(false)
        expect(mocks.select).not.toHaveBeenCalled()
    })

    it('leaves an unconfigured server available to other devices without prompting for a blank save', async () => {
        mocks.forage.set(dbKey, await encodeRisuSave({}))
        expect(await new AutoStorage().getItem(dbKey)).toBeNull()
        expect(mocks.select).not.toHaveBeenCalled()
        expect(mocks.confirm).not.toHaveBeenCalled()
        expect(mocks.server.size).toBe(0)
    })

    it('asks once in the saved language and leaves both stores unchanged when declined', async () => {
        const original = await save()
        mocks.forage.set(dbKey, original)
        mocks.select.mockResolvedValue('1')
        const storage = new AutoStorage()
        await Promise.all([storage.getItem(dbKey), storage.getItem(dbKey)])
        expect(await storage.getItem(dbKey)).toBeNull()
        expect(mocks.select).toHaveBeenCalledTimes(1)
        expect(mocks.select).toHaveBeenCalledWith(
            [languageKorean.sharedSeedCopy, languageKorean.sharedSeedSkip],
            languageKorean.sharedSeedPrompt
        )
        expect(mocks.server.size).toBe(0)
        expect(mocks.forage.get(dbKey)).toBe(original)
    })

    it('uses a save that appeared while consent was pending, without uploading local assets', async () => {
        mocks.forage.set(dbKey, await save({ userIcon: 'assets/local.png' }))
        const other = await save({ language: 'en' })
        mocks.select.mockImplementation(() => {
            mocks.server.set(dbKey, other)
            return '0'
        })
        expect(await new AutoStorage().getItem(dbKey)).toBe(other)
        expect([...mocks.server.keys()]).toEqual([dbKey])
    })

    it('copies only live cold items and assets before publishing settings and KV without the login', async () => {
        const original = await save({
            account: { token: 'local', id: 'account', data: {}, useSync: true },
            userIcon: 'assets/me.png',
            characters: [{ chaId: 'id', coldstorage: 'char', chats: [] }] as Database['characters'],
            pluginCustomStorage: { _coldpluginIndex: 'index' }
        })
        mocks.forage.set(dbKey, original)
        mocks.forage.set('assets/me.png', new Uint8Array([1]).buffer)
        mocks.forage.set('assets/char.png', new Uint8Array([2]))
        mocks.forage.set('assets/unused.png', new Uint8Array([3]))
        mocks.forage.set('database/dbbackup-1.bin', original)
        mocks.forage.set('risuauth', 'local')
        for (const [key, value] of Object.entries({
            char: { character: { image: 'assets/char.png' } },
            index: {
                type: 'risu-plugin-storage-index',
                version: 1,
                entries: [{ k: 'k', l: 'big' }],
                trash: [{ id: 'old' }]
            },
            big: 'large value'
        })) {
            mocks.cold.set(`coldstorage_${key}.json`, compressSync(new TextEncoder().encode(JSON.stringify(value))))
        }
        const result = await new AutoStorage().getItem(dbKey)
        expect([...mocks.server.keys()]).toEqual([
            'coldstorage/char',
            'coldstorage/index',
            'coldstorage/big',
            'assets/me.png',
            'assets/char.png',
            'inlay/voice',
            dbKey
        ])
        expect(mocks.server.get('coldstorage/big')).toEqual(mocks.cold.get('coldstorage_big.json'))
        expect(mocks.server.get('assets/me.png')).toEqual(new Uint8Array([1]))
        const decoded = await decodeRisuSave(result)
        expect(decoded.database.language).toBe('ko')
        expect(decoded.database.account).toBeUndefined()
        expect(decoded.kv).toEqual(kv)
        expect((await decodeRisuSave(original)).database.account.token).toBe('local')
    })

    it('reads the committed OPFS save instead of the stale IndexedDB copy', async () => {
        localStorage.setItem('opfs_flag!', 'able')
        mocks.forage.set('migrated', true)
        mocks.forage.set(dbKey, await save({ language: 'en' }))
        mocks.opfs.set(dbKey, await save({ userIcon: 'assets/opfs.png' }))
        mocks.opfs.set('assets/opfs.png', new Uint8Array([4]))
        const decoded = await decodeRisuSave(await new AutoStorage().getItem(dbKey))
        expect(decoded.database.language).toBe('ko')
        expect(mocks.server.get('assets/opfs.png')).toEqual(new Uint8Array([4]))
    })

    it('never publishes a database when referenced cold files are missing', async () => {
        mocks.forage.set(dbKey, await save({ pluginCustomStorage: { _coldpluginIndex: 'missing' } }))
        await expect(new AutoStorage().getItem(dbKey)).rejects.toThrow('coldstorage_missing.json')
        expect(mocks.server.has(dbKey)).toBe(false)
    })
})
