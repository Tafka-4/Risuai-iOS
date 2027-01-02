import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DBState } from '../../../stores.svelte'
import { compressImage } from '../compressImage'

vi.mock(
    import('../../../stores.svelte'),
    () =>
        ({
            DBState: {
                db: {
                    imageCompression: false,
                },
            },
        }) as typeof import('../../../stores.svelte'),
)

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function setupCanvas(alpha = 255) {
    const image = { naturalWidth: 4000, naturalHeight: 2000, decode: vi.fn(async () => {}) }
    vi.stubGlobal('Image', class {
        constructor() {
            return image
        }
    })
    const createObjectURL = vi.fn(() => 'blob:source')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const canvas = document.createElement('canvas')
    const ctx = {
        canvas,
        drawImage: vi.fn(),
        getImageData: () => ({ data: new Uint8ClampedArray([12, 34, 56, alpha]) }),
    }
    const getContext = vi.fn(() => ctx)
    Object.defineProperty(canvas, 'getContext', { value: getContext })
    vi.spyOn(document, 'createElement').mockReturnValue(canvas)
    canvas.toBlob = (cb, type) => {
        const mime = type === 'image/webp' ? 'image/png' : type
        cb(new Blob([`${mime}:${canvas.width}x${canvas.height}`], { type: mime }))
    }
    return { image, canvas, createObjectURL, revokeObjectURL }
}

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('imageCompression disabled', () => {
    beforeEach(() => {
        DBState.db.imageCompression = false
    })

    test('returns original data without compression', async () => {
        const originalData = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) // PNG
        const result = await compressImage(originalData)
        expect(result).toBe(originalData)
    })
})

describe('imageCompression enabled', () => {
    beforeEach(() => {
        DBState.db.imageCompression = true
    })

    test('returns original data for Unknown type', async () => {
        const unknownData = new Uint8Array([0x00, 0x01, 0x02, 0x03])
        const result = await compressImage(unknownData)
        expect(result).toBe(unknownData)
    })

    test('returns original data for WEBP', async () => {
        const webpData = new Uint8Array([
            0x52,
            0x49,
            0x46,
            0x46, // "RIFF"
            0x00,
            0x00,
            0x00,
            0x00, // file size
            0x57,
            0x45,
            0x42,
            0x50, // "WEBP"
        ])
        const result = await compressImage(webpData)
        expect(result).toBe(webpData)
    })

    test('returns original data for AVIF', async () => {
        const avifData = new Uint8Array([
            0x00,
            0x00,
            0x00,
            0x00, // size
            0x66,
            0x74,
            0x79,
            0x70, // "ftyp"
            0x61,
            0x76,
            0x69,
            0x66, // "avif"
        ])
        const result = await compressImage(avifData)
        expect(result).toBe(avifData)
    })

    test('preserves translucent PNG pixels when WebKit cannot encode WebP', async () => {
        setupCanvas(254)
        expect(await compressImage(png)).toEqual(Buffer.from('image/png:3000x1500'))
    })

    test('keeps JPEG fallback for opaque PNGs', async () => {
        setupCanvas()
        expect(await compressImage(png)).toEqual(Buffer.from('image/jpeg:3000x1500'))
    })

    test('decodes JPEG with the correct MIME and keeps very thin images nonempty', async () => {
        const { image, createObjectURL, revokeObjectURL } = setupCanvas()
        image.naturalWidth = 1
        image.naturalHeight = 9000
        const jpeg = new Uint8Array([0xff, 0xd8, 0x00, 0x00, 0xff, 0xd9])
        expect(await compressImage(jpeg)).toEqual(Buffer.from('image/jpeg:1x3000'))
        expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/jpeg' }))
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:source')
    })

    test('rejects decode failures and releases the object URL', async () => {
        const { image, revokeObjectURL } = setupCanvas()
        image.decode.mockRejectedValueOnce(new Error('Invalid image data'))
        await expect(compressImage(png)).rejects.toThrow('Invalid image data')
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:source')
    })

    test('rejects empty encoder output instead of writing a zero-byte asset', async () => {
        const { canvas, revokeObjectURL } = setupCanvas()
        canvas.toBlob = cb => cb(null)
        await expect(compressImage(png)).rejects.toThrow(/encode/)
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:source')
    })

    test('preserves GIF animation instead of exporting a single frame', async () => {
        const gifData = Buffer.from('47494638396101000100800000000000ffffff21f90400010000002c000000000100010000020244010021f90400010000002c00000000010001000002024c01003b', 'hex')
        expect(await compressImage(gifData)).toBe(gifData)
    })

    test('keeps APNG when the animation control chunk precedes IDAT', async () => {
        const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489000000086163544c000000020000000000000000', 'hex')
        expect(await compressImage(png)).toBe(png)
    })

    test('encodes BMP as WebP when supported', async () => {
        const { canvas, createObjectURL } = setupCanvas()
        canvas.toBlob = (cb, type) => cb(new Blob([type ?? ''], { type }))
        const bmp = new Uint8Array([0x42, 0x4d, 0x00, 0x00])
        expect(await compressImage(bmp)).toEqual(Buffer.from('image/webp'))
        expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/bmp' }))
    })
})
