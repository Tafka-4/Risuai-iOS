// Match an empty tag on its own, never through the end of the next tag.
export const assetRegex = /{{(raw|path|img|image|video|audio|bgm|bg|emotion|asset|video-img|source)::(.*?)}}/gis

// File pickers and imported cards can use different Unicode forms for the same name.
export function normalizeAssetName(name: string) {
    return name.trim().normalize('NFC').toLowerCase()
}
