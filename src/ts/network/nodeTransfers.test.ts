// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import { NodeTransferQueue } from './nodeTransfers'

beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) })
})
afterEach(() => {
    vi.useRealTimers()
})

it('paces more than a full server window of assets and leaves room for other traffic', async () => {
    const queue = new NodeTransferQueue()
    const starts: number[] = []
    const responses = Array.from({ length: 2100 }, (_, i) => queue.run(async () => {
        starts.push(Date.now())
        return new Response(String(i))
    }, r => r.text()))
    await vi.runAllTimersAsync()
    expect(await Promise.all(responses)).toEqual(Array.from({ length: 2100 }, (_, i) => String(i)))
    expect(starts.filter(time => time < starts[0] + 60_000).length).toBeLessThan(2000)
    expect(starts.slice(1).every((time, i) => time - starts[i] >= 50)).toBe(true)
})

it('holds slots through slow downloads and admits a save ahead of the preview backlog', async () => {
    const queue = new NodeTransferQueue()
    let release!: () => void
    const downloads = new Promise<void>(resolve => { release = resolve })
    const starts: string[] = []
    const request = (name: string, priority = false) => queue.run(async () => {
        starts.push(name)
        return new Response(null)
    }, () => downloads, priority)
    const pending = ['a', 'b', 'c', 'd', 'e', 'f'].map(name => request(name))
    await vi.advanceTimersByTimeAsync(3000)
    expect(starts).toEqual(['a', 'b', 'c', 'd'])
    pending.push(request('save', true))
    release()
    await vi.runAllTimersAsync()
    await Promise.all(pending)
    expect(starts.slice(4)).toEqual(['save', 'e', 'f'])
})

it.each([
    ['seconds', { 'Retry-After': '4' }, 4000],
    ['HTTP date', { 'Retry-After': 'Thu, 01 Jan 2026 00:00:06 GMT' }, 6000],
    ['reset', { 'RateLimit-Reset': '3' }, 3000],
    ['missing hints', {}, 60_000]
] as const)('pauses already queued work on a 429 (%s), then resumes without a burst', async (_, headers, delay) => {
    const queue = new NodeTransferQueue()
    const starts: number[] = []
    const send = async () => {
        starts.push(Date.now())
        return starts.length === 1 ? new Response('wait', { status: 429, headers }) : new Response('ok')
    }
    const all = Promise.all([queue.run(send, r => r.text()), queue.run(send, r => r.text())])
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(starts).toHaveLength(1)
    expect(get(queue.paused)).toBe(true)
    await vi.runAllTimersAsync()
    expect(await all).toEqual(['ok', 'ok'])
    expect(get(queue.paused)).toBe(false)
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(50)
})

it('slows down before exhaustion and does not retry a non-rate-limit error', async () => {
    const queue = new NodeTransferQueue()
    const first = queue.run(async () => new Response(null, { headers: {
        'RateLimit-Remaining': '1', 'RateLimit-Reset': '2', 'RateLimit-Limit': '2000'
    } }), r => r.status)
    const send = vi.fn(async () => new Response(null, { status: 413 }))
    const second = queue.run(send, r => r.status)
    await vi.advanceTimersByTimeAsync(1999)
    expect(send).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(await Promise.all([first, second])).toEqual([200, 413])
    expect(send).toHaveBeenCalledTimes(1)
})

it('returns the final response after bounded retries on a persistent 429', async () => {
    const queue = new NodeTransferQueue()
    const send = vi.fn(async () => new Response('busy', { status: 429 }))
    const result = queue.run(send, r => r.text())
    await vi.runAllTimersAsync()
    expect(await result).toBe('busy')
    expect(send).toHaveBeenCalledTimes(4)
})
