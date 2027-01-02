import localforage from "localforage";
import { isSharedServer } from "../../platform";
import { sharedInlays } from "../../storage/sharedInlays";
import { v4 } from "uuid";
import { getImageType } from "src/ts/media";
import { canvasToBlob, withImageCanvas, withImageSource } from "../../media/compressImage/canvas";
import { getDatabase, type InlayImageFormat, type InlayImageQuality } from "../../storage/database.svelte";
import { getModelInfo, LLMFlags, LLMFormat } from "src/ts/model/modellist";
import { asBuffer } from "../../util";
import {
    dataUriToUint8Array,
    extractMetadataFromBytes,
    extractStealthMetadataFromPixels,
    hasMetadata,
    injectMetadataIntoImage,
    type ExtractedImageMetadata,
} from "./inlayMetadata";

const INLAY_QUALITY_MAP: Record<InlayImageQuality, number> = {
    low: 0.75,
    balanced: 0.85,
    high: 0.92,
}

// NovelAI embeds stealth metadata in alpha LSBs, leaving opaque pixels at 254 or 255
const STEALTH_ALPHA_MIN = 254

export type InlayAsset = {
    /** Creation timestamp */
    created?: number
    data: string | Blob
    /** File extension */
    ext: string
    height?: number
    name: string
    type: 'image' | 'video' | 'audio' | 'signature'
    width?: number
}

const inlayImageExts = [
    'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif'
]

const inlayAudioExts = [
    'wav', 'mp3', 'ogg', 'flac'
]

const inlayVideoExts = [
    'webm', 'mp4', 'mkv'
]

const inlayStorage: {
    setItem(id: string, asset: InlayAsset): Promise<unknown>
    getItem(id: string): Promise<InlayAsset | null>
    removeItem(id: string): Promise<void>
    iterate(visit: (asset: InlayAsset, id: string) => void): Promise<void>
} = isSharedServer ? sharedInlays : localforage.createInstance({
    name: 'inlay',
    storeName: 'inlay'
})

export async function postInlayAsset(img: {
    name:string,
    data:Uint8Array
}) {
    const extension = img.name.split('.').at(-1)?.toLowerCase()

    if(inlayImageExts.includes(extension)){
        return createInlayFromData(img.data, img.name)
    }

    const now = Date.now()

    if(inlayAudioExts.includes(extension)){
        const audioBlob = new Blob([asBuffer(img.data)], {type: `audio/${extension}`})
        const imgid = v4()

        await inlayStorage.setItem(imgid, {
            created: now,
            name: img.name,
            data: audioBlob,
            ext: extension,
            type: 'audio'
        })

        return `${imgid}`
    }

    if(inlayVideoExts.includes(extension)){
        const videoBlob = new Blob([asBuffer(img.data)], {type: `video/${extension}`})
        const imgid = v4()

        await inlayStorage.setItem(imgid, {
            created: now,
            name: img.name,
            data: videoBlob,
            ext: extension,
            type: 'video'
        })

        return `${imgid}`
    }

    return null
}

export async function writeInlayImage(
    imgObj:HTMLImageElement,
    arg:{name?:string, ext?:string, id?:string, sourceData?:Uint8Array | string} = {}
) {
    try {
        await imgObj.decode()
    } catch (cause) {
        throw new Error('Failed to decode inlay image data', { cause })
    }

    const { naturalWidth, naturalHeight } = imgObj
    const maxPixels = 1024 * 1024
    const currentPixels = naturalWidth * naturalHeight
    const wasResized = currentPixels > maxPixels
    const scale = wasResized ? Math.sqrt(maxPixels / currentPixels) : 1
    const drawWidth = Math.max(1, Math.floor(naturalWidth * scale))
    const drawHeight = Math.max(1, Math.floor(naturalHeight * scale))
    const source = arg.sourceData ?? imgObj.src
    const { imageBlob, actualFormat } = await withImageCanvas(imgObj, drawWidth, drawHeight, ctx =>
        encodeInlayImage(ctx, source, wasResized)
    )

    const imgid = arg.id ?? v4()
    await inlayStorage.setItem(imgid, {
        created: Date.now(),
        name: arg.name ?? imgid,
        data: imageBlob,
        ext: actualFormat,
        height: drawHeight,
        width: drawWidth,
        type: 'image'
    })

    return imgid
}

async function encodeInlayImage(ctx: CanvasRenderingContext2D, source: Uint8Array | string, wasResized: boolean) {
    const { canvas } = ctx
    const { width: drawWidth, height: drawHeight } = canvas
    const db = getDatabase()
    const targetFormat: InlayImageFormat = db?.inlayImageFormat ?? 'png'
    const qualityPreset: InlayImageQuality = db?.inlayImageQuality ?? 'balanced'
    const quality = INLAY_QUALITY_MAP[qualityPreset] ?? 0.85
    const preserveMetadata = db?.inlayPreserveMetadata === true

    let metadata: ExtractedImageMetadata | null = null
    if(preserveMetadata){
        const sourceBytes = typeof source === 'string' ? dataUriToUint8Array(source) : source
        if(sourceBytes){
            metadata = extractMetadataFromBytes(sourceBytes)
        }
    }

    // JPEG is only safe if pixel readback confirms that there is no real transparency.
    let hasRealTransparency = true
    let hasStealthLikeAlpha = false

    const needsPixelInspection =
        targetFormat !== 'png' || (preserveMetadata && !wasResized && !hasMetadata(metadata))

    if(needsPixelInspection){
        try {
            const imageData = ctx.getImageData(0, 0, drawWidth, drawHeight)
            const pixels = imageData.data
            hasRealTransparency = false
            for(let i = 3; i < pixels.length; i += 4){
                const a = pixels[i]
                if(a < STEALTH_ALPHA_MIN){
                    hasRealTransparency = true
                    break
                }
                if(a === STEALTH_ALPHA_MIN){
                    hasStealthLikeAlpha = true
                }
            }

            if(preserveMetadata && !wasResized && !hasMetadata(metadata) && hasStealthLikeAlpha){
                const stealth = extractStealthMetadataFromPixels(pixels, drawWidth, drawHeight)
                if(stealth){
                    metadata = { textChunks: stealth, rawPngChunks: [] }
                }
            }

            // Flatten NAI stealth-only alpha (254/255) to opaque 255 before lossy WebP encoding
            // so encoders do not waste an alpha plane or alter dark semi-transparent pixels.
            if(targetFormat === 'webp' && !hasRealTransparency && hasStealthLikeAlpha && typeof ctx.putImageData === 'function'){
                for(let i = 3; i < pixels.length; i += 4){
                    pixels[i] = 255
                }
                ctx.putImageData(imageData, 0, 0)
            }
        } catch {
            // Fall back cleanly if canvas pixel readback is unavailable
        }
    }

    let actualFormat: InlayImageFormat = 'png'
    let imageBlob: Blob | null = null

    if(targetFormat === 'webp'){
        imageBlob = await canvasToBlob(canvas, 'image/webp', quality)
        if(imageBlob?.type === 'image/webp'){
            actualFormat = 'webp'
        }
    }

    if(targetFormat !== 'png' && actualFormat !== 'webp' && !hasRealTransparency){
        const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', quality)
        if(jpegBlob?.type === 'image/jpeg'){
            imageBlob = jpegBlob
            actualFormat = 'jpeg'
        }
    }

    // Reuse WebKit's PNG fallback rather than encoding a transparent image twice.
    imageBlob ??= await canvasToBlob(canvas, 'image/png')
    if(!imageBlob) throw new Error('Failed to encode inlay image')

    if(preserveMetadata && hasMetadata(metadata)){
        try {
            const encodedBytes = new Uint8Array(await imageBlob.arrayBuffer())
            const withMeta = injectMetadataIntoImage(
                encodedBytes,
                actualFormat,
                metadata,
                drawWidth,
                drawHeight,
            )
            if(withMeta !== encodedBytes){
                imageBlob = new Blob([asBuffer(withMeta)], { type: `image/${actualFormat}` })
            }
        } catch {
            // Keep the encoded image even if metadata injection fails
        }
    }

    return { imageBlob, actualFormat }
}

export async function createInlayFromData(data: Uint8Array | string, name?: string, id?: string) {
    const options = { name, id, sourceData: data }
    if(typeof data === 'string'){
        // Reject remote URLs so plugins can't bypass nativeFetch's URL restrictions.
        if(!data.startsWith('data:')){
            throw new Error('String input must be an image data URI')
        }
        const image = new Image()
        image.src = data
        return writeInlayImage(image, options)
    }

    return withImageSource(data, getImageType(data), image => writeInlayImage(image, options))
}

export type InlaySignature = {
    signatures: {
        type: 'function'|'text'
        content: string
    }[],
    sourceFormat: LLMFormat,
    source: string
}

export async function saveInlayedSignature(sigid:string,signature:InlaySignature){
    await inlayStorage.setItem(sigid, {
        created: Date.now(),
        name: sigid,
        data: JSON.stringify(signature),
        ext: 'json',
        type: 'signature'
    } satisfies InlayAsset)
    return sigid
}


function base64ToBlob(b64: string): Blob {
    const splitDataURI = b64.split(',');
    const byteString = atob(splitDataURI[1]);
    const mimeString = splitDataURI[0].split(':')[1].split(';')[0];

    const ab = new ArrayBuffer(byteString.length);
    const ia = new Uint8Array(ab);
    for (let i = 0; i < byteString.length; i++) {
        ia[i] = byteString.charCodeAt(i);
    }

    return new Blob([ab], { type: mimeString });
}

function blobToBase64(blob: Blob): Promise<string> {
    const reader = new FileReader();
    reader.readAsDataURL(blob);
    return new Promise<string>((resolve, reject) => {
        reader.onloadend = () => {
            resolve(reader.result as string);
        };
        reader.onerror = reject;
    });
}

// Returns with base64 data URI
export async function getInlayAsset(id: string){
    const img = await inlayStorage.getItem(id)
    if(img === null){
        return null
    }

    let data: string;
    if(img.data instanceof Blob){
        data = await blobToBase64(img.data)
    } else {
        data = img.data as string
    }

    return { ...img, data }
}

// Returns with Blob
export async function getInlayAssetBlob(id: string){
    const img = await inlayStorage.getItem(id)
    if(img === null){
        return null
    }

    let data: Blob;
    if(typeof img.data === 'string'){
        // Migrate to Blob
        data = base64ToBlob(img.data)
        setInlayAsset(id, { ...img, data })
    } else {
        data = img.data
    }

    return { ...img, data }
}

export async function listInlayAssets(): Promise<[id: string, InlayAsset][]> {
    const assets: [id: string, InlayAsset][] = []
    await inlayStorage.iterate((value, key) => {
        assets.push([key, value])
    })

    return assets
}

export async function setInlayAsset(id: string, img: InlayAsset){
    await inlayStorage.setItem(id, img)
}

export async function removeInlayAsset(id: string){
    await inlayStorage.removeItem(id)
}

export function supportsInlayImage(){
    const db = getDatabase()
    return getModelInfo(db.aiModel).flags.includes(LLMFlags.hasImageInput)
}

export async function reencodeImage(img:Uint8Array){
    const type = getImageType(img)
    if(type === 'PNG'){
        return img
    }

    return withImageSource(img, type, async image => {
        await image.decode()
        return withImageCanvas(image, image.naturalWidth, image.naturalHeight, async ctx => {
            const png = await canvasToBlob(ctx.canvas, 'image/png')
            if(!png) throw new Error('Failed to encode PNG image')
            return Buffer.from(await png.arrayBuffer())
        })
    })
}