import { language } from "src/lang"
import { alertError, alertInput, waitAlert } from "../alert"
import { base64url, getKeypairStore, saveKeypairStore } from "../util"
import { isSharedServer } from "../platform"
import { NodeTransferError, nodeTransfers } from "../network/nodeTransfers"
import { writable } from "svelte/store"

const databaseKey = 'database/database.bin'
export const nodeChunkSize = 8 * 1024 ** 2
export const nodeAssetBatchSize = 48
const maxFileSize = 2 * 1024 ** 3
type ReadBlock = (start: number, end: number) =>
    { bytes: Uint8Array, key: string } | Promise<{ bytes: Uint8Array, key: string }>
export const sharedSaveStatus = writable<'online' | 'offline' | 'conflict'>('online')

function checkRevision(response: Response) {
    if (response.status === 412) {
        sharedSaveStatus.set('conflict')
        throw new NodeTransferError(language.sharedSaveConflict)
    }
}

const MAX_STORAGE_ERROR_DETAIL_LENGTH = 2000
const MAX_REMOVE_HEADER_LENGTH = 4096

function formatStorageValueSize(byteLength:number) {
    if(byteLength < 1024){
        return `${byteLength} bytes`
    }

    const units = ['KiB', 'MiB', 'GiB']
    let size = byteLength
    let unitIndex = -1
    do {
        size /= 1024
        unitIndex += 1
    } while(size >= 1024 && unitIndex < units.length - 1)

    return `${byteLength} bytes (${size.toFixed(2)} ${units[unitIndex]})`
}

function formatUnknownError(error:unknown) {
    if(error instanceof Error){
        return error.message
    }
    if(typeof error === 'string'){
        return error
    }
    try {
        return JSON.stringify(error) ?? `${error}`
    } catch {
        return `${error}`
    }
}

function normalizeStorageErrorDetail(detail:string) {
    const normalized = detail
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s+/g, '\n')
        .trim()

    if(normalized.length <= MAX_STORAGE_ERROR_DETAIL_LENGTH){
        return normalized
    }
    return normalized.slice(0, MAX_STORAGE_ERROR_DETAIL_LENGTH) + '...'
}

async function getStorageResponseErrorDetail(response:Response) {
    let responseText = ''
    try {
        responseText = await response.text()
    } catch (error) {
        return `Could not read the server response: ${formatUnknownError(error)}`
    }

    if(!responseText.trim()){
        return ''
    }

    try {
        const body = JSON.parse(responseText)
        if(body && typeof body === 'object'){
            const details = [body.error, body.code, body.message, body.details]
                .filter((value, index, values) => value != null && value !== '' && values.indexOf(value) === index)
                .map((value) => formatUnknownError(value))
            if(details.length > 0){
                return normalizeStorageErrorDetail(details.join(' | '))
            }
        }
    } catch {}

    return normalizeStorageErrorDetail(responseText)
}

function getSetItemContext(key:string, byteLength:number) {
    return `Key: ${key}\nSize: ${formatStorageValueSize(byteLength)}`
}


export class NodeStorage{

    authChecked = false
    private revision: string | null = null
    private pendingWrites = new Set<Promise<unknown>>()
    private databaseWrite?: Promise<unknown>

    // Files can transfer in parallel, but their If-Match must stay valid through
    // the last chunk. Drain prior writes before changing the revision, and let
    // later files capture the acknowledged revision only after that save.
    private async withRevision<T>(database: boolean, write: () => Promise<T>): Promise<T> {
        if (!isSharedServer) return write()
        const barrier = database && this.pendingWrites.size ? Promise.allSettled(this.pendingWrites) : this.databaseWrite
        const pending = barrier ? barrier.then(write) : write()
        this.pendingWrites.add(pending)
        if (database) this.databaseWrite = pending
        try {
            return await pending
        } finally {
            this.pendingWrites.delete(pending)
            if (this.databaseWrite === pending) this.databaseWrite = undefined
        }
    }

    private writeCondition() {
        return this.revision ? { 'if-match': this.revision } : {}
    }

    // The caller commits a revision only after decoding and applying its snapshot.
    async refreshDatabase(apply: (bytes: Uint8Array, stillCurrent: () => boolean) => Promise<boolean>) {
        const revision = this.revision
        if (!revision || this.pendingWrites.size) return
        const { response, data } = await this.read(databaseKey, revision)
        if (response.status === 304) return
        if (!response.ok) throw new Error(`Database refresh: HTTP ${response.status}`)
        const bytes = new Uint8Array(data)
        if (!bytes.length) throw new Error('Shared database is missing')
        const stillCurrent = () => this.revision === revision && !this.pendingWrites.size
        if (stillCurrent() && await apply(bytes, stillCurrent)) {
            this.revision = response.headers.get('etag')
        }
    }
    JSONStringlifyAndbase64Url(obj:any){
        return base64url(Buffer.from(JSON.stringify(obj), 'utf-8'))
    }

    async createAuth(passwordProof?: string){
        // Browsers only expose crypto.subtle in secure contexts (HTTPS or localhost)
        if(!globalThis.crypto?.subtle){
            throw new Error(
                `Web Crypto API is not available because ${location.origin} is not a secure context. ` +
                `Open the node server through HTTPS or http://localhost instead of a plain HTTP address.`
            )
        }
        const keyPair = await this.getKeyPair()
        const date = Math.floor(Date.now() / 1000)
        
        const header = {
            alg: "ES256",
            typ: "JWT",   
        }
        const payload = {
            iat: date,
            exp: date + 5 * 60, //5 minutes expiration
            passwordProof,
            pub: await crypto.subtle.exportKey('jwk', keyPair.publicKey)
        }
        const sig = await crypto.subtle.sign(
            {
                name: "ECDSA",
                hash: "SHA-256"
            },
            keyPair.privateKey,
            Buffer.from(
                this.JSONStringlifyAndbase64Url(header) + "." + this.JSONStringlifyAndbase64Url(payload)
            )
        )
        const sigString = base64url(new Uint8Array(sig))
        return this.JSONStringlifyAndbase64Url(header) + "." + this.JSONStringlifyAndbase64Url(payload) + "." + sigString
    }

    async getProxyAuth() {
        await this.checkAuth()
        const auth = await this.createAuth()
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('risuauth', auth)
        }
        return auth
    }

    async getKeyPair():Promise<CryptoKeyPair>{
        
        const storedKey = await getKeypairStore('node')

        if(storedKey){
            return storedKey
        }

        const keyPair = await crypto.subtle.generateKey(
            {
                name: "ECDSA",
                namedCurve: "P-256"
            },
            false,
            ["sign", "verify"],
        );

        await saveKeypairStore('node', keyPair)

        return keyPair

    }

    // A password rotation revokes other browsers. Re-register in place instead
    // of reloading the tab and losing an unsaved draft or a pending write.
    private async storageRequest(url: string, options: RequestInit, foreground = true) {
        await this.checkAuth()
        // Keep the original body and revision preconditions. Sign only when the
        // queue admits this attempt: large imports can outlive a device token.
        const send = () => nodeTransfers.run(async () => fetch(url, {
            ...options,
            headers: { ...options.headers, 'risu-auth': await this.createAuth() }
        }), async response => ({
            response,
            data: url === '/api/read' && response.ok ? await response.arrayBuffer() : null
        }), foreground)
        const result = await send()
        if (result.response.status !== 401) return result
        this.authChecked = false
        await this.checkAuth()
        return send()
    }

    importRealm(id: string): Promise<{ cardData: string, moduleData?: string, assets: Record<string, string> } | null> {
        return this.withRevision(false, async () => {
            const { response } = await this.storageRequest('/api/realm/import', {
                method: 'POST',
                headers: { ...this.writeCondition(), 'content-type': 'application/json' },
                body: JSON.stringify({ id })
            })
            checkRevision(response)
            if (response.status === 204) return null
            if (!response.ok) {
                throw new NodeTransferError(`Realm: HTTP ${response.status} ${await getStorageResponseErrorDetail(response)}`)
            }
            return response.json()
        })
    }

    // Probe and publish under the same revision. Limit the manifest to 48 entries
    // so it fits through the proxy without base64-encoding the binary payload.
    saveAssets(files: Map<string, Uint8Array>) {
        return this.withRevision(false, async () => {
            const condition = this.writeCondition()
            const manifest = Array.from(files, ([key, bytes]) => [key, bytes.byteLength] as const)
            const post = async (path: string, body: BodyInit, headers: Record<string, string>) => {
                const { response } = await this.storageRequest('/api/assets/' + path, {
                    method: 'POST', body, headers: { ...condition, ...headers }
                })
                checkRevision(response)
                if (!response.ok) {
                    const Failure = response.status < 500 || response.status === 507 ? NodeTransferError : Error
                    throw new Failure(`Asset ${path}: HTTP ${response.status} ${await getStorageResponseErrorDetail(response)}`)
                }
                return response.json()
            }
            const needed = await post('missing', JSON.stringify(manifest), { 'content-type': 'application/json' })
            if (!Array.isArray(needed) || needed.length !== manifest.length || needed.some(value => typeof value !== 'boolean')) {
                throw new NodeTransferError('Invalid asset availability response')
            }
            const missing = manifest.filter((_, i) => needed[i])
            if (!missing.length) return
            const body = new Blob(missing.map(([key]) => files.get(key) as BlobPart))
            const result = await post('write', body, {
                'content-type': 'application/octet-stream',
                'x-risu-assets': JSON.stringify(missing)
            })
            if (result.saved !== missing.length) throw new NodeTransferError('Incomplete asset batch')
        })
    }

    setItem(key:string, value:Uint8Array) {
        return this.withRevision(key === databaseKey, async () => {
            if (value.byteLength <= nodeChunkSize) {
                return this.writePart(key, value, this.writeCondition())
            }
            await this.writeChunks(value.byteLength, (start, end) => ({
                bytes: value.subarray(start, end),
                key
            }))
        })
    }

    // A streamed RISUM asset's content-addressed key is known only after the last block.
    uploadChunks(total: number, read: ReadBlock) {
        return this.withRevision(false, () => this.writeChunks(total, read))
    }

    private async writeChunks(total: number, read: ReadBlock) {
        if (total > maxFileSize) throw new NodeTransferError(language.nodeFileTooLarge)
        const id = crypto.randomUUID()
        const condition = this.writeCondition()
        let block = await read(0, Math.min(total, nodeChunkSize))
        for (let start = 0; start < total; start += nodeChunkSize) {
            const end = Math.min(total, start + nodeChunkSize)
            if (block.bytes.length !== end - start) throw new NodeTransferError('Incomplete upload block')
            const final = end === total
            const sending = this.writePart(final ? block.key : null, block.bytes, {
                ...condition,
                'upload-id': id,
                'content-range': `bytes ${start}-${end - 1}/${total}`
            }, end)
            if (final) {
                await sending
                return block.key
            }
            // Prepare one block ahead, never send out of order or release the
            // revision while a failed read's preceding request is still running.
            const [sent, next] = await Promise.allSettled([
                sending,
                Promise.resolve().then(() => read(end, Math.min(end + nodeChunkSize, total)))
            ])
            if (sent.status === 'rejected') throw sent.reason
            if (next.status === 'rejected') throw next.reason
            block = next.value
        }
    }

    private async writePart(key: string | null, value: Uint8Array, headers: Record<string, string>, end?: number) {
        const context = getSetItemContext(key ?? 'partial upload', value.byteLength)
        let response:Response
        try {
            const result = await this.storageRequest('/api/write', {
                method: "POST",
                body: value as any,
                headers: {
                    ...headers,
                    'content-type': 'application/octet-stream',
                    ...(key && { 'file-path': Buffer.from(key, 'utf-8').toString('hex') })
                }
            })
            response = result.response
        } catch (error) {
            throw new Error(`Node storage setItem request failed.\n${context}\nCause: ${formatUnknownError(error)}`)
        }

        checkRevision(response)
        if(!response.ok){
            const responseDetail = await getStorageResponseErrorDetail(response)
            const httpStatus = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`
            const WriteError = response.status < 500 || response.status === 507 ? NodeTransferError : Error
            throw new WriteError(
                `Node storage setItem failed.\n${context}\nHTTP: ${httpStatus}` +
                (responseDetail ? `\nServer: ${responseDetail}` : '')
            )
        }

        let data:any
        try {
            data = await response.json()
        } catch (error) {
            throw new Error(`Node storage setItem received an invalid response.\n${context}\nCause: ${formatUnknownError(error)}`)
        }
        if(data.error){
            throw new Error(`Node storage setItem failed.\n${context}\nServer: ${formatUnknownError(data.error)}`)
        }
        if (key === null ? response.status !== 202 || data.received !== end : data.success !== true) {
            throw new NodeTransferError('Server did not confirm the storage write')
        }
        if (isSharedServer && key === databaseKey) this.revision = response.headers.get('etag')
    }

    private async read(key: string, revision?: string) {
        return this.storageRequest('/api/read', {
            method: "GET",
            cache: 'no-store',
            headers: {
                ...(revision ? { 'if-none-match': revision } : {}),
                'file-path': Buffer.from(key, 'utf-8').toString('hex')
            }
        }, key === databaseKey)
    }

    async getItem(key:string):Promise<Buffer> {
        const { response, data } = await this.read(key)
        if (!response.ok) throw new Error(`Node storage getItem: HTTP ${response.status}`)
        if (isSharedServer && key === databaseKey) this.revision = response.headers.get('etag')
        return data.byteLength ? Buffer.from(data) : null
    }
    async keys():Promise<string[]>{
        const { response: da } = await this.storageRequest('/api/list', { method: "GET" })
        if(da.status < 200 || da.status >= 300){
            throw "listItem Error"
        }
        const data = await da.json()
        if(data.error){
            throw data.error
        }
        return data.content
    }
    removeItem(key:string|string[]){
        return this.withRevision(false, () => this.removeFiles(key))
    }

    private async removeFiles(key:string|string[]){
        const keys = Array.isArray(key) ? key : [key]
        if(keys.length === 0){
            return
        }
        const chunks:string[] = []
        for(const item of keys){
            const encodedKey = Buffer.from(item, 'utf-8').toString('hex')
            const lastIndex = chunks.length - 1
            if(lastIndex >= 0 && chunks[lastIndex].length + 2 + encodedKey.length <= MAX_REMOVE_HEADER_LENGTH){
                chunks[lastIndex] += '$$' + encodedKey
            }
            else{
                chunks.push(encodedKey)
            }
        }
        for(const chunk of chunks){
            const { response: da } = await this.storageRequest('/api/remove', {
                method: "GET",
                headers: {
                    ...this.writeCondition(),
                    'file-path': chunk
                }
            })
            checkRevision(da)
            if(da.status < 200 || da.status >= 300){
                throw "removeItem Error"
            }
            const data = await da.json()
            if(data.error){
                throw data.error
            }
        }
    }

    private authenticating?: Promise<void>

    private async checkAuth() {
        if (this.authChecked) return
        this.authenticating ??= this.authenticate().finally(() => { this.authenticating = undefined })
        await this.authenticating
    }

    private async authenticate() {
        const test = await fetch('/api/test_auth', {
            headers: { 'risu-auth': await this.createAuth() }
        })
        if (!test.ok) throw new Error(`Server authentication failed (${test.status})`)
        const { status } = await test.json()
        if (status === 'unset') {
            const setupToken = new URLSearchParams(location.hash.slice(1)).get('setup')
            if (!setupToken) {
                alertError(language.nodeSetupLinkRequired)
                await waitAlert()
                throw language.nodeSetupLinkRequired
            }
            const password = await promptPassword(language.setNodePassword)
            const setup = await fetch('/api/set_password', {
                method: 'POST',
                body: JSON.stringify({ password, setupToken }),
                headers: { 'content-type': 'application/json' }
            })
            if (setup.ok) {
                history.replaceState(null, '', location.pathname + location.search)
                // First-time setup sets the password; login registers this device.
                this.authChecked = await this.loginWithPassword(password)
                if (this.authChecked) return
            } else {
                const body = await setup.text()
                // If another tab won the setup race, use the normal login prompt.
                if (body !== 'already set') {
                    let message = `Password setup failed (${setup.status})`
                    try {
                        message = JSON.parse(body)?.error || message
                    } catch {}
                    alertError(message)
                    await waitAlert()
                    throw message
                }
            }
        }
        if (status !== 'success') {
            while (!await this.loginWithPassword(await promptPassword(language.inputNodePassword))) {
                // An incorrect password can be retried without reloading the application.
            }
        }
        this.authChecked = true
    }

    private async loginWithPassword(password:string){
        const keypair = await this.getKeyPair()
        const publicKey = await crypto.subtle.exportKey('jwk', keypair.publicKey)

        const s = await fetch('/api/login',{
            method: "POST",
            body: JSON.stringify({
                password: password,
                publicKey: publicKey
            }),
            headers: {
                'content-type': 'application/json'
            }
        })
        if(s.status < 200 || s.status >= 300){
            let message = `Login failed (${s.status})`
            try {
                const body = await s.json()
                if(body?.error){
                    message = body.error
                }
            } catch {}
            alertError(message)
            await waitAlert()
            if (s.status === 400) return false
            throw message
        }
        return true
    }

    listItem = this.keys
}

const sharedNodeStorage = new NodeStorage()

export async function getNodeServerProxyAuth() {
    return await sharedNodeStorage.getProxyAuth()
}

export async function changeNodePassword(newPassword: string) {
    const challengeResponse = await fetch('/api/password_challenge', {
        cache: 'no-store',
        headers: { 'risu-auth': await sharedNodeStorage.createAuth() }
    })
    if (challengeResponse.status === 401) return language.nodePasswordReauth
    if (!challengeResponse.ok) return language.nodePasswordFailed
    const { challenge } = await challengeResponse.json()
    const proof = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(challenge + newPassword))
    const response = await fetch('/api/change_password', {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'risu-auth': await sharedNodeStorage.createAuth(Buffer.from(proof).toString('hex'))
        },
        body: JSON.stringify({ newPassword })
    })
    if (response.status === 401) return language.nodePasswordReauth
    if (response.status === 429) return language.nodePasswordRateLimit
    const { status } = await response.json()
    if (response.ok && status === 'success') return null
    if (status === 'unchanged') return language.nodePasswordUnchanged
    if (status === 'invalid') return language.nodePasswordLength
    return language.nodePasswordFailed
}

async function promptPassword(label: string) {
    let input: string
    do {
        input = await alertInput(label, undefined, undefined, true)
    } while (!input)
    return digestPassword(input)
}

async function digestPassword(message:string) {
    const response = await fetch('/api/crypto', {
        body: JSON.stringify({
            data: message
        }),
        headers: {
            'content-type': 'application/json'
        },
        method: "POST"
    })

    if(response.status < 200 || response.status >= 300){
        let message = `Password crypto failed (${response.status})`
        try {
            const body = await response.json()
            if(body?.error){
                message = body.error
            }
        } catch {}
        throw message
    }
    const crypt = await response.text()
    
    return crypt;
}
