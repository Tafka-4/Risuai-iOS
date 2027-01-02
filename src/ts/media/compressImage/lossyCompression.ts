import { getImageType } from '../imageType'
import { canvasToBlob, withImageCanvas, withImageSource } from './canvas'

function isOpaque(ctx: CanvasRenderingContext2D) {
    const { width, height } = ctx.canvas
    // Check in strips instead of allocating another full-size RGBA image on iOS.
    for (let y = 0; y < height; y += 128) {
        const { data } = ctx.getImageData(0, y, width, Math.min(128, height - y))
        for (let i = 3; i < data.length; i += 4) {
            if (data[i] !== 255) return false
        }
    }
    return true
}

export async function doLossyCompression(imageData: Uint8Array, type = getImageType(imageData)): Promise<Buffer> {
    return withImageSource(imageData, type, async image => {
        await image.decode()
        const scale = Math.min(1, 3000 / Math.max(image.naturalWidth, image.naturalHeight))
        const width = Math.max(1, Math.round(image.naturalWidth * scale))
        const height = Math.max(1, Math.round(image.naturalHeight * scale))

        return withImageCanvas(image, width, height, async ctx => {
            // Keep the browser's default quality (the old out-of-range value selected it too).
            let blob = await canvasToBlob(ctx.canvas, 'image/webp')
            if (blob?.type !== 'image/webp') {
                // WebKit may already have produced PNG. Only JPEG can discard alpha.
                if (type === 'JPEG' || isOpaque(ctx)) {
                    blob = await canvasToBlob(ctx.canvas, 'image/jpeg') ?? blob
                }
                blob ??= await canvasToBlob(ctx.canvas, 'image/png')
            }
            if (!blob) throw new Error('Failed to encode image')
            return Buffer.from(await blob.arrayBuffer())
        })
    })
}
