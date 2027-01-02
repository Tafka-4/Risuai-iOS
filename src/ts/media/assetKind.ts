// Older cards may omit the extension or store an entire filename in its place.
export function assetKind([name, path, extension]: [string, string, string]) {
    const ext = extension?.split('.').pop()?.toLowerCase()
    const type = !ext || ext === 'unknown'
        ? (name?.includes('.') ? name : path)?.split('.').pop()?.toLowerCase()
        : ext
    switch (type) {
        case 'mp4': case 'webm': case 'mov': case 'm4v': case 'avi': case 'mkv':
            return 'video'
        case 'mp3': case 'wav': case 'ogg': case 'flac': case 'm4a':
            return 'audio'
        case 'ttf': case 'otf': case 'woff': case 'woff2': case 'css': case 'js': case 'lua': case 'onnx':
            return null
        default:
            return 'img'
    }
}
