import { decompressSync } from 'fflate'
import localforage from 'localforage'
import { changeLanguage, language } from 'src/lang'
import { alertClear, alertConfirm, alertSelect, alertWait } from '../alert'
import { getUncleanablesSync } from '../globalApi.svelte'
import {
    getColdStorageBackupName,
    getPluginStorageIndexPointer,
    isValidColdStorageItem,
    listColdDataKeysFromDb,
    listPluginStorageColdKeys
} from '../process/coldstorageData'
import { isPluginStorageIndex } from '../process/pluginStorageStore'
import type { Database } from './database.svelte'
import type { NodeStorage } from './nodeStorage'
import type { InlayAsset } from '../process/files/inlays'
import { encodeInlay } from './sharedInlays'
import { OpfsStorage } from './opfsStorage'
import { decodeRisuSave, encodeRisuSave } from './risuSave'
import { saveKVSourceFromData } from './saveKV'

function bytes(value: unknown): Uint8Array | null {
    if (value == null) return null
    if (value instanceof Uint8Array) return value
    if (value instanceof ArrayBuffer) return new Uint8Array(value)
    throw new Error('Invalid local save data')
}

async function readLocalSave(databaseKey: string) {
    const forage = localforage.createInstance({ name: 'risuai' })
    let source: LocalForage | OpfsStorage = forage
    let data = await forage.getItem(databaseKey)
    // Before the OPFS migration commits, IndexedDB is still authoritative. Never run
    // the normal local startup migration or change its flags while probing for a save.
    if (
        localStorage.getItem('opfs_flag!') === 'able' &&
        navigator.storage?.getDirectory &&
        (!data || (await forage.getItem('migrated')))
    ) {
        source = new OpfsStorage()
        data = await source.getItem(databaseKey)
    }
    if (!data) return null
    const readLocal = async (key: string) => bytes(await source.getItem(key))
    const { database, kv } = await decodeRisuSave(bytes(data), { readRemote: readLocal })
    if (!database.didFirstSetup && !database.characters?.length && !Object.keys(kv).length) return null
    return { database, kv, readLocal }
}

async function copyColdStorage(db: Database, server: NodeStorage, assets: Set<string>) {
    const keys = new Set(listColdDataKeysFromDb(db))
    if (!keys.size) return
    // Browser cold data lives in raw OPFS files even when the main save uses IndexedDB.
    const directory = await navigator.storage.getDirectory()
    const index = getPluginStorageIndexPointer(db)
    const pluginKeys = new Set(listPluginStorageColdKeys(db))
    for (const key of keys) {
        const handle = await directory.getFileHandle(getColdStorageBackupName(key))
        const payload = new Uint8Array(await (await handle.getFile()).arrayBuffer())
        const value = JSON.parse(new TextDecoder().decode(decompressSync(payload)))
        if (key === index) {
            if (!isPluginStorageIndex(value)) throw new Error('Invalid local plugin storage index')
            // Only large live entries, not the index's trash, are additional dependencies.
            for (const entry of value.entries) {
                if (entry.l) {
                    keys.add(entry.l)
                    pluginKeys.add(entry.l)
                }
            }
        } else if (!isValidColdStorageItem(value, pluginKeys.has(key))) {
            throw new Error(`Invalid local cold storage item: ${key}`)
        } else if (!pluginKeys.has(key) && value?.character) {
            const characterDb = { characters: [value.character] } as Database
            for (const asset of getUncleanablesSync(characterDb, 'pure')) assets.add(asset)
        }
        await server.setItem(`coldstorage/${key}`, payload)
    }
}

/** Called only after an authenticated read found no shared database. */
export async function seedSharedStorage(server: NodeStorage, databaseKey: string): Promise<Buffer | null> {
    const local = await readLocalSave(databaseKey).catch(async (error) => {
        changeLanguage(navigator.language.split('-')[0])
        if (await alertConfirm(language.sharedSeedUnreadable)) return null
        throw error
    })
    if (!local) return null
    const { database, kv, readLocal } = local
    changeLanguage(database.language || navigator.language.split('-')[0])
    const choice = await alertSelect([language.sharedSeedCopy, language.sharedSeedSkip], language.sharedSeedPrompt)
    if (choice !== '0') return null

    // Another device might have finished setup while the prompt was open. NodeStorage
    // also checks the revision on writes, including the final publication.
    const existing = await server.getItem(databaseKey)
    if (existing !== null) return existing
    alertWait(language.sharedSeedProgress)
    try {
        const assets = new Set(getUncleanablesSync(database, 'pure', { chars: database.characters ?? [] }))
        await copyColdStorage(database, server, assets)
        for (const key of assets) {
            if (!key.startsWith('assets/')) continue
            const data = await readLocal(key)
            if (!data) throw new Error(`Missing local asset: ${key}`)
            await server.setItem(key, data)
        }

        const inlays = localforage.createInstance({ name: 'inlay', storeName: 'inlay' })
        for (const id of await inlays.keys()) {
            const asset = await inlays.getItem<InlayAsset>(id)
            if (asset) await server.setItem(`inlay/${id}`, await encodeInlay(asset))
        }

        // Only the detached decoded save is changed. Flatten remote blocks into the
        // published save and leave browser login credentials and local backups behind.
        delete database.account
        const encoded = await encodeRisuSave(database, { compression: true, kv: saveKVSourceFromData(kv) })
        await server.setItem(databaseKey, encoded)
        return Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength)
    } finally {
        alertClear()
    }
}
