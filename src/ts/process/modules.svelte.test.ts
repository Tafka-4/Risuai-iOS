import { flushSync } from 'svelte'
import { get, writable } from 'svelte/store'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { moduleBackgroundEmbedding, ReloadGUIPointer } from '../stores.svelte'
import { getModuleAssets, getModules, importLegacyModule, moduleUpdate, readModule, type RisuModule } from './modules'
import { NodeTransferError } from '../network/nodeTransfers'

const state = vi.hoisted(() => ({
    db: { modules: [] as RisuModule[], enabledModules: [] as string[] },
    saveAsset: vi.fn(async (_data: Uint8Array, _id: string, ext: string) => `assets/saved.${ext}`),
    alertError: vi.fn(),
    sleep: vi.fn()
}))

vi.mock('../stores.svelte', () => ({
    DBState: state,
    moduleBackgroundEmbedding: writable(''),
    HideIconStore: writable(false),
    ReloadGUIPointer: writable(0)
}))
vi.mock('../storage/database.svelte', () => ({
    getDatabase: () => state.db,
    getCurrentCharacter: () => undefined,
    getCurrentChat: () => undefined
}))
vi.mock('../globalApi.svelte', () => ({ saveAsset: state.saveAsset }))
vi.mock('../util', () => ({ checkPersonaBinded: () => null, sleep: state.sleep }))
vi.mock('../alert', () => ({ alertWait: vi.fn(), alertClear: vi.fn(), alertError: state.alertError }))
vi.mock('src/lang', () => ({ language: { errors: { noData: 'Invalid data' } } }))
vi.mock('../rpack/rpack_js', () => ({ decodeRPack: async (data: Uint8Array) => data }))
vi.mock('./lorebook.svelte', () => ({}))
vi.mock('../interchangeability', () => ({}))
vi.mock('../characterCards', () => ({}))

const db = $state(state.db)
state.db = db

beforeEach(() => {
    vi.clearAllMocks()
    db.enabledModules = ['scenes']
    db.modules = []
})

function scene(path: string): RisuModule {
    return {
        name: 'Scenery',
        id: 'pack',
        namespace: 'scenes',
        description: '',
        assets: [['forest', path, 'png']]
    }
}

// RPack is byte-for-byte in this fixture so tests can vary the framing independently of the codec.
function pack(module: RisuModule, ...assets: Buffer[]) {
    function block(bytes: Buffer) {
        const length = Buffer.alloc(4)
        length.writeUInt32LE(bytes.length)
        return [length, bytes]
    }
    return Buffer.concat([
        Buffer.from([111, 0]),
        ...block(Buffer.from(JSON.stringify({ type: 'risuModule', module }))),
        ...assets.flatMap((bytes) => [Buffer.from([1]), ...block(bytes)]),
        Buffer.from([0])
    ])
}

const webp = Buffer.from('RIFF\x04\x00\x00\x00WEBP')

describe('active module assets', () => {
    it('updates subscribers after an import, same-ID replacement and namespace edit even on a warm cache', async () => {
        expect(getModuleAssets()).toEqual([])
        let paths: string[] = []
        const stop = $effect.root(() => {
            $effect(() => {
                paths = getModuleAssets().map((asset) => asset[1])
            })
        })
        try {
            flushSync()
            const file = new File([pack(scene(''), webp)], 'scenes.risum')
            expect(await importLegacyModule(file)).toBe(true)
            flushSync()
            expect(paths).toEqual(['assets/saved.webp'])

            db.modules[0] = { ...scene('assets/new.png'), id: db.modules[0].id }
            expect(getModuleAssets()[0][1]).toBe('assets/new.png')
            flushSync()
            expect(paths).toEqual(['assets/new.png'])

            db.modules[0].namespace = 'other'
            flushSync()
            expect(paths).toEqual([])
            db.modules[0].namespace = 'scenes'
            flushSync()
            expect(paths).toEqual(['assets/new.png'])
        } finally {
            stop()
        }
    })

    it('keeps installation order and distinguishes hyphenated IDs from multiple enabled IDs', () => {
        db.modules = [
            scene('one'),
            { ...scene('two'), id: 'second' },
            scene('duplicate'),
            { ...scene('three'), id: 'pack-scenes', namespace: '' }
        ]
        db.enabledModules = ['pack-scenes']
        expect(getModules().map((m) => m.id)).toEqual(['pack-scenes'])
        db.enabledModules.splice(0, 1, 'pack', 'scenes')
        expect(getModuleAssets().map((asset) => asset[1])).toEqual(['one', 'two'])
    })

    it('reloads when replaced with the same ID and clears the last background when disabled', () => {
        db.modules = [{ ...scene('one'), backgroundEmbedding: '<style>.forest{color:green}</style>' }]
        moduleUpdate()
        const before = get(ReloadGUIPointer)
        db.modules[0] = { ...scene('two'), backgroundEmbedding: '<style>.lake{color:blue}</style>' }
        moduleUpdate()
        expect(get(ReloadGUIPointer)).toBeGreaterThan(before)
        expect(get(moduleBackgroundEmbedding)).toContain('.lake')
        db.enabledModules.length = 0
        moduleUpdate()
        expect(get(moduleBackgroundEmbedding)).toBe('')
    })
})

describe('legacy module framing', () => {
    it('retries a failed save at the original offset and preserves non-image extensions', async () => {
        const module = scene('')
        module.assets.push(['music', '', 'theme.mp3'])
        state.saveAsset.mockRejectedValueOnce(new Error('storage busy'))
        const result = await readModule(pack(module, webp, Buffer.from('audio')))
        expect(result.assets).toEqual([
            ['forest', 'assets/saved.webp', 'png'],
            ['music', 'assets/saved.mp3', 'theme.mp3']
        ])
        expect(state.saveAsset.mock.calls.at(-1)[0]).toEqual(webp)
    })

    it('does not retry an exhausted server limit or publish a partial module', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            const module = scene('')
            module.assets.push(['audio', '', 'mp3'])
            state.saveAsset.mockRejectedValueOnce(new NodeTransferError('HTTP: 429'))
            const file = new File([pack(module, webp, Buffer.from('music'))], 'large.risum')
            expect(await importLegacyModule(file)).toBe(false)
            expect(db.modules).toEqual([])
            expect(state.alertError).toHaveBeenCalledWith('HTTP: 429')
            expect(state.sleep).not.toHaveBeenCalled()
        } finally {
            log.mockRestore()
        }
    })

    it('accepts embedded modules without assets', async () => {
        const result = await readModule(pack({ id: 'embedded', name: 'Scripts', description: '' }))
        expect(result.name).toBe('Scripts')
    })

    it.each([
        ['early terminator', pack(scene(''))],
        ['empty payload', pack(scene(''), Buffer.alloc(0))],
        ['truncated payload', pack(scene(''), webp).subarray(0, -3)],
        ['extra payload', pack(scene(''), webp, webp)],
        ['invalid header', Buffer.from([0, 0])]
    ] as const)('does not install an incomplete module: %s', async (_, bytes) => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            expect(await importLegacyModule(new File([bytes], 'scenes.risum'))).toBe(false)
            expect(db.modules).toEqual([])
            expect(state.alertError).toHaveBeenCalledOnce()
            expect(state.sleep).not.toHaveBeenCalled()
        } finally {
            log.mockRestore()
        }
    })
})
