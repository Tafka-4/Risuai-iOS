import { flushSync } from 'svelte'
import { get } from 'svelte/store'
import { doingChat } from '../process/index.svelte'
import { alertStore, DBState, selectedCharID } from '../stores.svelte'
import { setDatabase, type Database } from './database.svelte'
import { sharedSaveStatus, type NodeStorage } from './nodeStorage'
import { decodeRisuSave } from './risuSave'
import { saveKV } from './saveKV'

const accountKey = 'risu.shared.deviceAccount'

// The login belongs to this browser's OAuth keys, not the shared character/settings file.
export function deviceAccount(): Database['account'] {
    const value = localStorage.getItem(accountKey)
    if (!value) return undefined
    return { ...JSON.parse(value), useSync: false }
}

export function rememberDeviceAccount(account: Database['account']) {
    if (account) localStorage.setItem(accountKey, JSON.stringify(account))
    else localStorage.removeItem(accountKey)
}

/** One watcher per app lifetime. Conditional reads transfer no save bytes when up to date. */
export function startSharedSync(storage: NodeStorage, busy: () => boolean, apply: (update: () => void) => void) {
    let refreshing = false
    function canReceive() {
        return (
            !document.hidden &&
            !busy() &&
            !get(doingChat) &&
            get(alertStore).type === 'none' &&
            get(sharedSaveStatus) !== 'conflict' &&
            !document.activeElement?.matches('input, textarea:not(.text-input-area), [contenteditable=true]') &&
            !document.querySelector('[data-risu-draft]')
        )
    }

    async function refresh() {
        if (refreshing || !canReceive()) return
        refreshing = true
        try {
            await storage.refreshDatabase(async (bytes, stillCurrent) => {
                const { database, kv } = await decodeRisuSave(bytes)
                // User input or a save may have arrived during the download or decode.
                flushSync()
                if (!stillCurrent() || !canReceive()) return false
                const current = DBState.db
                const selected = current.characters[get(selectedCharID)]?.chaId
                database.account = current.account
                apply(() => {
                    saveKV.load(kv)
                    // This replacement is already persisted. The encoder will be rebuilt from it.
                    saveKV.takeDirty()
                    setDatabase(database)
                    selectedCharID.set(selected ? database.characters.findIndex((c) => c.chaId === selected) : -1)
                })
                return true
            })
            if (get(sharedSaveStatus) === 'offline' && !busy()) sharedSaveStatus.set('online')
        } catch (error) {
            if (get(sharedSaveStatus) === 'online') {
                console.warn('Could not refresh server save', error)
                sharedSaveStatus.set('offline')
            }
        } finally {
            refreshing = false
        }
    }

    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    window.setInterval(refresh, 5000)
}
