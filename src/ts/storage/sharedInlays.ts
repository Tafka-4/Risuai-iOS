import { pack, unpack } from 'msgpackr/index-no-eval'
import type { InlayAsset } from '../process/files/inlays'

const prefix = 'inlay/'

// Keep audio/video binary, and preserve text signatures and older data URIs verbatim.
export async function encodeInlay(asset: InlayAsset) {
    if (typeof asset.data === 'string') return pack(asset)
    return pack({ ...asset, mime: asset.data.type, data: new Uint8Array(await asset.data.arrayBuffer()) })
}

function decodeInlay(bytes: Uint8Array): InlayAsset {
    const { data, mime, ...meta } = unpack(bytes)
    return { ...meta, data: typeof data === 'string' ? data : new Blob([data], { type: mime }) }
}

export const sharedInlays = {
    async setItem(id: string, asset: InlayAsset) {
        const { forageStorage } = await import('../globalApi.svelte')
        await forageStorage.setItem(prefix + id, await encodeInlay(asset))
    },
    async getItem(id: string) {
        const { forageStorage } = await import('../globalApi.svelte')
        const bytes = await forageStorage.getItem(prefix + id)
        return bytes ? decodeInlay(bytes) : null
    },
    async removeItem(id: string) {
        const { forageStorage } = await import('../globalApi.svelte')
        await forageStorage.removeItem(prefix + id)
    },
    async iterate(visit: (asset: InlayAsset, id: string) => void) {
        const { forageStorage } = await import('../globalApi.svelte')
        for (const key of await forageStorage.keys()) {
            if (!key.startsWith(prefix)) continue
            const asset = await this.getItem(key.slice(prefix.length))
            if (asset) visit(asset, key.slice(prefix.length))
        }
    }
}
