import { DBState } from '../../stores.svelte'
import { getImageType } from '../imageType'
import { doLossyCompression } from './lossyCompression'

function isAnimatedPng(data: Uint8Array) {
    // APNG's animation control chunk must precede the first IDAT.
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    for (let pos = 8; pos + 12 <= data.length; pos += 12 + view.getUint32(pos)) {
        const chunk = view.getUint32(pos + 4)
        if (chunk === 0x6163544c) return true // acTL
        if (chunk === 0x49444154) break // IDAT
    }
    return false
}

export async function compressImage(data: Uint8Array) {
    if (!DBState.db.imageCompression) {
        return data
    }

    const type = getImageType(data)
    // Canvas loses animation. Leave GIF, APNG and the already-compressed WebP/AVIF untouched.
    if (type === 'JPEG' || type === 'BMP' || (type === 'PNG' && !isAnimatedPng(data))) {
        return doLossyCompression(data, type)
    }

    return data
}
