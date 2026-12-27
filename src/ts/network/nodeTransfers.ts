import { writable } from 'svelte/store'

// Node allows 2,000 requests/minute per IP, including chat and Realm traffic.
// Pace starts, not completions: a slow connection must never cause a catch-up burst.
const startInterval = 50
export const maxNodeTransfers = 4
const maxRetries = 3
const windowMs = 60_000

/** The caller must not start a second retry loop for this failure. */
export class NodeTransferError extends Error {}

function retryDelay(headers: Headers, resetMs: number) {
    const value = headers.get('retry-after')?.trim()
    if (value) {
        const ms = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
        if (Number.isFinite(ms)) return Math.max(1000, ms)
    }
    return resetMs || windowMs
}

export class NodeTransferQueue {
    readonly paused = writable(false)
    private nextStart = 0
    private active = 0
    private timer?: ReturnType<typeof setTimeout>
    private foreground: (() => void)[] = []
    private background: (() => void)[] = []

    // Only one timer owns the next slot. Recheck the deadline when it fires:
    // another in-flight request may have received a 429 in the meantime.
    private pump() {
        if (this.timer !== undefined || this.active >= maxNodeTransfers) return
        const queue = this.foreground.length ? this.foreground : this.background
        if (!queue.length) {
            this.paused.set(false)
            return
        }
        const now = Date.now()
        const delay = this.nextStart - now
        if (delay > 0) {
            if (delay >= 1000) this.paused.set(true)
            this.timer = setTimeout(() => {
                this.timer = undefined
                this.pump()
            }, Math.min(delay, windowMs))
            return
        }
        this.paused.set(false)
        this.active++
        this.nextStart = now + startInterval
        queue.shift()!()
        this.pump()
    }

    private observe(response: Response) {
        const { headers } = response
        // express-rate-limit draft 6 reports seconds until reset, not a Unix time.
        const seconds = Number(headers.get('ratelimit-reset'))
        const resetMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0
        if (response.status === 429) {
            this.nextStart = Math.max(this.nextStart, Date.now() + retryDelay(headers, resetMs) + 250)
        } else if (resetMs > 0 && headers.has('ratelimit-remaining')) {
            // Other tabs/devices may share the quota. Leave room for interactive requests.
            const reserve = Math.min(100, Math.floor(Number(headers.get('ratelimit-limit')) / 10))
            const available = Number(headers.get('ratelimit-remaining')) - reserve
            const spacing = Math.ceil(resetMs / Math.max(1, available))
            if (spacing > startInterval) this.nextStart = Math.max(this.nextStart, Date.now() + spacing)
        }
    }

    /** Only replayable storage operations and read-only Realm requests belong here. */
    async run<T>(send: () => Promise<Response>, consume: (response: Response) => T | Promise<T>, foreground = false): Promise<T> {
        for (let attempt = 0; ; attempt++) {
            await new Promise<void>((resolve) => {
                // Saves and retries must not wait behind thousands of queued preview reads.
                const queue = foreground || attempt ? this.foreground : this.background
                queue.push(resolve)
                this.pump()
            })
            try {
                const response = await send()
                this.observe(response)
                if (response.status !== 429 || attempt === maxRetries) {
                    // Hold the slot through the download, not just until headers arrive.
                    return await consume(response)
                }
                await response.body?.cancel()
            } finally {
                this.active--
                this.pump()
            }
        }
    }
}

export const nodeTransfers = new NodeTransferQueue()
