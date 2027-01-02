import type { ImageType } from '../imageType'

export async function withImageSource<T>(
    data: Uint8Array,
    type: ImageType,
    use: (image: HTMLImageElement) => Promise<T>,
): Promise<T> {
    const image = new Image()
    const mime = type === 'Unknown' ? 'application/octet-stream' : `image/${type.toLowerCase()}`
    const src = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }))
    try {
        image.src = src
        return await use(image)
    } finally {
        URL.revokeObjectURL(src)
    }
}

export async function withImageCanvas<T>(
    image: HTMLImageElement,
    width: number,
    height: number,
    encode: (ctx: CanvasRenderingContext2D) => Promise<T>,
): Promise<T> {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    try {
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Unable to get 2D context')
        ctx.drawImage(image, 0, 0, width, height)
        return await encode(ctx)
    } finally {
        // Release the backing store promptly between assets on WebKit.
        canvas.width = 0
    }
}

export function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality?: number) {
    return new Promise<Blob | null>((resolve) => {
        canvas.toBlob(blob => resolve(blob?.size ? blob : null), mime, quality)
    })
}
