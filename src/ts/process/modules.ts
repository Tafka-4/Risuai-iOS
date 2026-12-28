import { language } from "src/lang"
import { alertClear, alertConfirm, alertError, alertModuleSelect, alertNormal, alertStore, alertWait } from "../alert"
import { getCurrentCharacter, getCurrentChat, getDatabase, setCurrentCharacter, type customscript, type loreBook, type triggerscript } from "../storage/database.svelte"
import { AppendableBuffer, downloadFile, forageStorage, LocalWriter, readImage, saveAsset, saveNodeAssetBatch, saveNodeAssetChunks } from "../globalApi.svelte"
import { nodeAssetBatchSize, nodeChunkSize } from "../storage/nodeStorage"
import { checkPersonaBinded, selectFileByDom, sleep } from "../util"
import { v4 } from "uuid"
import { convertExternalLorebook } from "./lorebook.svelte"
import { compressImage, getImageType } from '../media'
import { getModuleRegistry, type ModuleRegistryEntry } from './moduleRegistry.svelte'
import { decodeRPack, encodeRPack } from "../rpack/rpack_js"
import { DBState, HideIconStore, moduleBackgroundEmbedding, ReloadGUIPointer } from "../stores.svelte"
import {get} from "svelte/store"
import { convertCharacterToModule, convertModuleToCharacter } from "../interchangeability"
import { exportCharacterCard, importCharacterProcess } from "../characterCards"
import { isNodeServer, isSharedServer } from "../platform"
import { maxNodeTransfers, NodeTransferError } from "../network/nodeTransfers"

export interface MCPModule{
    url: string
}

export interface RisuModule{
    name: string
    description: string
    lorebook?: loreBook[]
    regex?: customscript[]
    cjs?: string
    trigger?: triggerscript[]
    id: string
    lowLevelAccess?: boolean
    hideIcon?: boolean
    backgroundEmbedding?:string
    assets?:[string,string,string][]
    namespace?:string
    customModuleToggle?:string
    mcp?:MCPModule
    icon?:string
}

export async function exportModule(module:RisuModule, arg:{
    alertEnd?:boolean
} = {}){
    const alertEnd = arg.alertEnd ?? true

    const char = convertModuleToCharacter(module)
    if(!char.image){
        const res = await fetch('/none.webp')
        const data = new Uint8Array(await res.arrayBuffer())
        char.image = await saveAsset(data)
        char.extentions ??= {}
        char.extentions['moduleNoneImage'] = true
    }
    const writer = new LocalWriter()
    await writer.init(module.name + '.module', ['charx'])
    await exportCharacterCard(char, 'charx', {
        spec: 'v3',
        writer
    })
    if(alertEnd){
        alertNormal(language.successExport)
    }
}

export async function exportModuleLegacy(module:RisuModule, arg:{
    alertEnd?:boolean
    saveData?:boolean
} = {}){
    const alertEnd = arg.alertEnd ?? true
    const saveData = arg.saveData ?? true
    const apb = new AppendableBuffer()
    const writeLength = (len:number) => {
        const lenbuf = Buffer.alloc(4)
        lenbuf.writeUInt32LE(len, 0)
        apb.append(lenbuf)
    }
    const writeByte = (byte:number) => {
        //byte is 0-255
        const buf = Buffer.alloc(1)
        buf.writeUInt8(byte, 0)
        apb.append(buf)
    }

    const assets = module.assets ?? []
    module = safeStructuredClone(module)
    module.assets ??= []
    module.assets = module.assets.map((asset) => {
        return [asset[0], '', asset[2]] as [string,string,string]
    })

    const mainbuf = await encodeRPack(Buffer.from(JSON.stringify({
        module: module,
        type: 'risuModule'
    }, null, 2), 'utf-8'))

    writeByte(111) //magic number
    writeByte(0) //version
    writeLength(mainbuf.length)
    apb.append(mainbuf)

    for(let i=0;i<assets.length;i++){
        const asset = assets[i]
        writeByte(1) //mark as asset
        alertStore.set({
            type: 'wait',
            msg: `Loading... (Adding Assets ${i} / ${assets.length})`
        })
        let rData = await readImage(asset[1])
        if(!rData){
            rData = new Uint8Array(0) //blank buffer
        }
        let encoded = await encodeRPack(Buffer.from(await compressImage(rData)))
        writeLength(encoded.length)
        apb.append(encoded)
    }

    writeByte(0) //end of file

    if(saveData){
        await downloadFile(module.name + '.risum', apb.buffer)
    }
    if(alertEnd){
        alertNormal(language.successExport)
    }

    return apb.buffer
}

export async function readModule(source:Buffer|File, arg:{
    confirmLowLevelAccess?:boolean
} = {}):Promise<RisuModule> {
    const confirmLowLevelAccess = arg.confirmLowLevelAccess ?? true
    const readChunkBytes = 4 * 1024 * 1024
    let pos = 0
    let chunk:Uint8Array = source instanceof File ? new Uint8Array(0) : source
    let chunkStart = 0

    const readData = async (len:number) => {
        if(source instanceof File && pos + len > chunkStart + chunk.length){
            chunk = new Uint8Array(await source.slice(pos, pos + Math.max(len, readChunkBytes)).arrayBuffer())
            chunkStart = pos
        }
        const data = chunk.subarray(pos - chunkStart, pos - chunkStart + len)
        if(data.length < len){
            throw new RangeError("Unexpected end of module data")
        }
        pos += len
        return data
    }
    const readByte = async () => {
        return (await readData(1))[0]
    }
    const readLength = async () => {
        const data = await readData(4)
        return new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true)
    }

    if(await readByte() !== 111){
        throw new Error("Invalid module magic number")
    }
    if(await readByte() !== 0){
        throw new Error("Invalid module version")
    }

    const mainLen = await readLength()
    const mainData = await readData(mainLen)
    const main:{
        type:'risuModule'
        module:RisuModule
    } = JSON.parse(Buffer.from(await decodeRPack(mainData)).toString())

    const module = main.module
    if(main.type !== 'risuModule' || !module || (module.assets != null && !Array.isArray(module.assets))){
        throw new Error("Invalid module data")
    }

    const streamAssets = isNodeServer && !forageStorage.isAccount
    const maxConcurrentAssetSaves = isNodeServer ? maxNodeTransfers : 10
    const retryDelayMs = 5000
    const maxRetries = 3
    const totalAssets = module.assets?.length ?? 0
    let completed = 0

    type AssetTask = {
        index: number
        offset: number
        length: number
        data?: Uint8Array
    }

    const readAssetData = async (task: AssetTask) => {
        if (source instanceof File) {
            return new Uint8Array(await source.slice(task.offset, task.offset + task.length).arrayBuffer())
        }
        return source.subarray(task.offset, task.offset + task.length)
    }

    // Legacy exports can compress images without updating their original extension.
    function extension(index: number, bytes: Uint8Array) {
        const type = getImageType(bytes)
        const original = module.assets[index][2]
        return type === 'Unknown'
            ? (typeof original === 'string' && original.match(/(?:^|\.)([a-z0-9]+)$/i)?.[1]) || ''
            : type.toLowerCase()
    }

    async function saveBatch(batch: AssetTask[]) {
        const first = batch[0]
        // File slices belong to this import; a caller-supplied Buffer must not be mutated.
        const inPlace = source instanceof File
        if (streamAssets && first.length > nodeChunkSize) {
            module.assets[first.index][1] = await saveNodeAssetChunks(first.length, async (start, end) => {
                alertWait(`Loading... (Adding Assets ${completed} / ${totalAssets}) ${Math.floor(start * 100 / first.length)}%`)
                const bytes = await readAssetData({ index: first.index, offset: first.offset + start, length: end - start })
                return decodeRPack(bytes, inPlace)
            }, bytes => extension(first.index, bytes))
        } else if (isSharedServer) {
            const assets = await Promise.all(batch.map(async task => {
                const bytes = await decodeRPack(task.data ?? await readAssetData(task), inPlace)
                return { bytes, extension: extension(task.index, bytes) }
            }))
            const keys = await saveNodeAssetBatch(assets)
            batch.forEach((task, i) => module.assets[task.index][1] = keys[i])
        } else {
            const decoded = await decodeRPack(first.data ?? await readAssetData(first), inPlace)
            module.assets[first.index][1] = await saveAsset(decoded, '', extension(first.index, decoded))
        }
    }

    const runAssetTasks = async (tasks: AsyncIterable<AssetTask[]> | AssetTask[][]) => {
        const inFlight = new Set<Promise<void>>()
        const failed: AssetTask[][] = []
        let fatal: NodeTransferError | undefined
        const runTask = (batch: AssetTask[]) => {
            const promise = (async () => {
                try {
                    await saveBatch(batch)
                    completed += batch.length
                } catch (error) {
                    if (error instanceof NodeTransferError) {
                        fatal ??= error
                        return
                    }
                    // Keep only the position, or the data pins its whole read chunk until the retry
                    failed.push(batch.map(({ index, offset, length }) => ({ index, offset, length })))
                } finally {
                    alertWait(`Loading... (Adding Assets ${completed} / ${totalAssets})`)
                }
            })()
            inFlight.add(promise)
            promise.finally(() => inFlight.delete(promise))
        }

        try {
            for await (const task of tasks) {
                while (inFlight.size >= maxConcurrentAssetSaves) {
                    await Promise.race(inFlight)
                }
                if (fatal) break
                runTask(task)
            }
        } finally {
            await Promise.all(inFlight)
        }
        if (fatal) throw fatal
        return failed
    }

    async function* readAssetTasks(): AsyncGenerator<AssetTask[]> {
        let batch: AssetTask[] = []
        let batchBytes = 0
        for(let index = 0; index < totalAssets; index++){
            const asset = module.assets[index]
            if(!Array.isArray(asset) || typeof asset[0] !== 'string'){
                throw new Error(`Missing asset metadata for index ${index}`)
            }
            if(await readByte() !== 1){
                throw new Error(`Missing module asset at index ${index}`)
            }
            const length = await readLength()
            if(length === 0){
                throw new Error(`Empty module asset at index ${index}`)
            }
            const offset = pos
            if (batch.length && batchBytes + length > nodeChunkSize) {
                yield batch
                batch = []
                batchBytes = 0
            }
            if (streamAssets && length > nodeChunkSize) {
                if (length > (source instanceof File ? source.size : source.length) - pos) {
                    throw new RangeError('Unexpected end of module data')
                }
                pos += length
                yield [{ index, offset, length }]
            } else {
                batch.push({ index, offset, length, data: await readData(length) })
                batchBytes += length
                if (!isSharedServer || batch.length === nodeAssetBatchSize) {
                    yield batch
                    batch = []
                    batchBytes = 0
                }
            }
        }
        if(await readByte() !== 0){
            throw new Error("Invalid module terminator")
        }
        if (batch.length) yield batch
    }

    try {
        let failed = await runAssetTasks(readAssetTasks())
        let retryCount = 0
        while (failed.length > 0 && retryCount < maxRetries) {
            await sleep(retryDelayMs)
            retryCount += 1
            failed = await runAssetTasks(failed)
        }
        if (failed.length > 0) {
            throw new Error(`Failed to save ${failed.length} assets`)
        }
    } finally {
        alertClear()
    }

    module.id = v4()
    delete module.mcp
    if(confirmLowLevelAccess && module.lowLevelAccess && !(await alertConfirm(language.lowLevelAccessConfirm))){
        module.lowLevelAccess = false
    }
    return module
}

export async function importLegacyModule(file:File){
    try {
        const module = await readModule(file)
        DBState.db.modules.push(module)
        return true
    } catch (error) {
        console.error(error)
        alertError(error instanceof NodeTransferError ? error.message : language.errors.noData)
        return false
    }
}

export async function importModule(){
    const f = (await selectFileByDom(['json', 'lorebook', 'risum', 'charx'], 'single'))?.[0]
    if(!f){
        return
    }
    if(f.name.endsWith('.charx')){
        try {
            const char = await importCharacterProcess({
                name: f.name,
                data: f,
                returnCharacter: true
            })
            if(!char || typeof char === 'number'){
                alertError(language.errors.noData)
                return
            }
            const module = convertCharacterToModule(char)
            DBState.db.modules.push(module)
            alertNormal(language.successImport)
        } catch (error) {
            console.error(error)
            alertError(language.errors.noData)
        }
        return
    }
    if(f.name.toLowerCase().endsWith('.risum')){
        await importLegacyModule(f)
        return
    }
    try {
        const importData = JSON.parse(await f.text())
        if(importData.type === 'risuModule'){
            if(
                (!importData.name)
                || (!importData.id)
            ){
                alertError(language.errors.noData)
                return
            }
            importData.id = v4()
            delete importData.mcp

            if(importData.lowLevelAccess){
                const conf = await alertConfirm(language.lowLevelAccessConfirm)
                if(!conf){
                    return false
                }
            }
            DBState.db.modules.push(importData)
            return
        }
        // importData.type === 'risu' in conflict with HypaV3 preset exports
        // difference: record vs. array
        if(importData.type === 'risu' && importData.data && Array.isArray(importData.data)){
            const lores:loreBook[] = importData.data
            const importModule = {
                name: importData.name || 'Imported Lorebook',
                description: importData.description || 'Converted from risu lorebook',
                lorebook: lores,
                id: v4()
            }
            DBState.db.modules.push(importModule)
            return
        }
        if(importData.entries){
            const lores:loreBook[] = convertExternalLorebook(importData.entries)
            const importModule = {
                name: importData.name || 'Imported Lorebook',
                description: importData.description || 'Converted from external lorebook',
                lorebook: lores,
                id: v4()
            }
            DBState.db.modules.push(importModule)
            return
        }
        if(importData.type === 'regex'  && importData.data){
            const regexs:customscript[] = importData.data
            const importModule = {
                name: importData.name || 'Imported Regex',
                description: importData.description || 'Converted from risu regex',
                regex: regexs,
                id: v4()
            }
            DBState.db.modules.push(importModule)
            return
        }
    } catch (error) {
        console.error(error)
    }

    alertNormal(language.errors.noData)
}

function getModuleById(id:string){
    const db = getDatabase()
    for(let i=0;i<db.modules.length;i++){
        if(db.modules[i].id === id){
            return db.modules[i]
        }
    }

    if(id === '$embedded'){
        const persona = checkPersonaBinded()
        if(persona && persona.embeddedModule){
            return persona.embeddedModule
        }
    }
    return null
}

let moduleCache: {
    registry: ModuleRegistryEntry[]
    ids: string[]
    modules: RisuModule[]
} | undefined
export function getModules(){
    const currentChat = getCurrentChat()
    const character = getCurrentCharacter()
    const persona = checkPersonaBinded()
    const db = getDatabase()
    let ids = db.enabledModules ?? []
    if (currentChat){
        ids = ids.concat(currentChat.modules ?? [])
    }
    if(character && character.modules){
        ids = ids.concat(character.modules)
    }
    if(persona && persona.embeddedModule){
        ids = ids.concat([persona.embeddedModule?.id])
    }
    if(db.moduleIntergration){
        const intList = db.moduleIntergration.split(',').map((s) => s.trim())
        ids = ids.concat(intList)
    }
    const registry = getModuleRegistry()
    if(moduleCache?.registry === registry && ids.length === moduleCache.ids.length && ids.every((id, i) => id === moduleCache.ids[i])){
        return moduleCache.modules
    }

    const enabled = new Set(ids)
    const seen = new Set<string>()
    const modules:RisuModule[] = []
    for(const { module, id, namespace } of registry){
        if(!seen.has(id) && (enabled.has(id) || (namespace && enabled.has(namespace)))){
            modules.push(module)
            seen.add(id)
        }
    }
    moduleCache = { registry, ids: ids.slice(), modules }
    return modules
}


export function getModuleLorebooks() {
    const modules = getModules()
    let lorebooks: loreBook[] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.lorebook) {
            lorebooks = lorebooks.concat(module.lorebook)
        }
    }
    return lorebooks
}

export function getModuleAssets() {
    const modules = getModules()
    let assets: [string,string,string][] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.assets) {
            assets = assets.concat(module.assets)
        }
    }
    return assets
}


export function getModuleTriggers() {
    const modules = getModules()
    let triggers: triggerscript[] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.trigger) {
            triggers = triggers.concat(module.trigger.map((t) => {
                t.lowLevelAccess = module.lowLevelAccess
                return t
            }))
        }
    }
    return triggers
}

export function getModuleRegexScripts() {
    const modules = getModules()
    let customscripts: customscript[] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.regex) {
            customscripts = customscripts.concat(module.regex)
        }
    }
    return customscripts
}

export function getModuleToggles() {
    const modules = getModules()
    let costomModuleToggles: string = ''
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.customModuleToggle) {
            costomModuleToggles += '\n' + module.customModuleToggle + '\n'
        }
    }
    return costomModuleToggles
}

export function getModuleMcps() {
    const modules = getModules()

    return modules.map((v) => v.mcp?.url).filter((v) => v)
}

export async function applyModule() {
    const sel = await alertModuleSelect()
    if (!sel) {
        return
    }

    const module = safeStructuredClone(getModuleById(sel))
    if (!module) {
        return
    }

    const currentChar = getCurrentCharacter()
    if (!currentChar) {
        return
    }
    if(currentChar.type === 'group'){
        return
    }

    if (module.lorebook) {
        for (const lore of module.lorebook) {
            currentChar.globalLore.push(lore)
        }
    }
    if (module.regex) {
        for (const regex of module.regex) {
            currentChar.customscript.push(regex)
        }
    }
    if (module.trigger) {
        for (const trigger of module.trigger) {
            currentChar.triggerscript.push(trigger)
        }
    }

    setCurrentCharacter(currentChar)

    alertNormal(language.successApplyModule)
}

let lastActiveModules: { module: RisuModule, id: string }[] = []

export function moduleUpdate(){
    const m = getModules()
    
    let moduleHideIcon = false
    let backgroundEmbedding = ''
    m.forEach((module) => {
        if(!module){
            return
        }

        if(module.hideIcon){
            moduleHideIcon = true
        }
        if(module.backgroundEmbedding){
            backgroundEmbedding += '\n' + module.backgroundEmbedding + '\n'
        }
    })

    moduleBackgroundEmbedding.set(backgroundEmbedding)
    HideIconStore.set(getCurrentCharacter()?.hideChatIcon || moduleHideIcon)

    if(lastActiveModules.length !== m.length || m.some((module, i) =>
        module !== lastActiveModules[i].module || module.id !== lastActiveModules[i].id
    )){
        lastActiveModules = m.map(module => ({ module, id: module.id }))
        ReloadGUIPointer.set(get(ReloadGUIPointer) + 1)
    }
}

export function refreshModules(){
    moduleCache = undefined
}
