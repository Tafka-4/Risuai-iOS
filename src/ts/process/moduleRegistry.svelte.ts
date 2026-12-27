import { getDatabase } from '../storage/database.svelte'
import type { RisuModule } from './modules'

export interface ModuleRegistryEntry {
    module: RisuModule
    id: string
    namespace?: string
}

// Track replacements and namespace edits without scanning every installed module on each parse.
// Keep the modules themselves reactive so consumers can also track changes to their assets.
const registry = $derived.by(() =>
    (getDatabase().modules ?? []).map((module) => ({
        module,
        id: module.id,
        namespace: module.namespace
    }))
)

export function getModuleRegistry(): ModuleRegistryEntry[] {
    return registry
}
