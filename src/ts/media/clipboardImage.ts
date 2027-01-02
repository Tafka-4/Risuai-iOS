import { withImageCanvas } from './compressImage/canvas'

// A single undecodable image must not block copying the rest of the message.
export async function clipboardImage(src: string, quality: number) {
    if (!src || !/^(?:https?:\/\/|data:image\/|blob:|\/(?!\/))/i.test(src)) return ''
    const response = await fetch(src)
    if (!response.ok) return ''
    const url = URL.createObjectURL(await response.blob())
    try {
        const img = new Image()
        img.src = url
        await img.decode()
        return await withImageCanvas(img, img.naturalWidth, img.naturalHeight, async ctx => {
            const jpeg = ctx.canvas.toDataURL('image/jpeg', quality)
            return jpeg.startsWith('data:image/') ? jpeg : ''
        })
    } finally {
        URL.revokeObjectURL(url)
    }
}
