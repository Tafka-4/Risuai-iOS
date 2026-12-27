import { get, writable } from 'svelte/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { alertStore } from './stores.svelte'

vi.mock('./stores.svelte', () => ({ alertStore: writable({ type: 'none', msg: '' }) }))
vi.mock('./storage/database.svelte', () => ({}))
vi.mock('../lang', () => ({ language: {} }))
vi.mock('./util', () => ({ sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)) }))

beforeEach(() => {
    vi.useFakeTimers()
    alertStore.set({ type: 'none', msg: '' })
})

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    localStorage.removeItem('tos4')
})

async function configuredAlert(value: string | undefined, server = false) {
    vi.stubEnv('VITE_RISU_LEGAL_CONFIGURED', value)
    vi.stubGlobal('__RISU_LEGAL_CONFIGURED__', server)
    // Platform flags are captured at module load, so each case needs a fresh import.
    vi.resetModules()
    return (await import('./alert')).alertTOS
}

describe('terms of service', () => {
    it.each([undefined, 'FALSE'])('does not prompt or use previous consent when configuration is %s', async (value) => {
        const ask = await configuredAlert(value)
        localStorage.setItem('tos4', 'true')
        expect(await ask()).toBe(false)
        expect(get(alertStore).type).toBe('none')
    })

    it('records an explicit acceptance and skips the prompt on the next request', async () => {
        const ask = await configuredAlert('TRUE')
        const result = ask()
        expect(get(alertStore).type).toBe('tos')
        expect(localStorage.getItem('tos4')).toBeNull()
        alertStore.set({ type: 'none', msg: 'yes' })
        await vi.advanceTimersByTimeAsync(10)
        expect(await result).toBe(true)
        expect(await ask()).toBe(true)
        expect(get(alertStore).type).toBe('none')
    })

    it('honors runtime configuration but does not remember a refusal as acceptance', async () => {
        const ask = await configuredAlert(undefined, true)
        const result = ask()
        expect(get(alertStore).type).toBe('tos')
        alertStore.set({ type: 'none', msg: 'no' })
        await vi.advanceTimersByTimeAsync(10)
        expect(await result).toBe(false)
        expect(localStorage.getItem('tos4')).toBeNull()
    })
})
