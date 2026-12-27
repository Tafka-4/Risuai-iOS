<script lang="ts">
    import { TrashIcon } from '@lucide/svelte'
    import { language } from 'src/lang'
    import { removeChar } from 'src/ts/characters'
    import { doingChat } from 'src/ts/process/index.svelte'
    import type { character, groupChat } from 'src/ts/storage/database.svelte'

    let { chara, compact = false }: { chara: character | groupChat; compact?: boolean } = $props()
    const label = $derived(chara.type === 'group' ? language.removeGroup : language.removeCharacter)
</script>

{#if chara.chaId !== '§temp' && chara.chaId !== '§playground' && !chara.trashTime}
    <button class="flex items-center justify-center gap-1.5 px-2 min-h-11 shrink-0 text-sm rounded-control text-draculared hover:bg-draculared/10 disabled:opacity-50"
        class:border={!compact} class:border-draculared={!compact} class:mb-2={!compact}
        aria-label={`${label}: ${chara.name || 'Unnamed'}`} title={label} disabled={$doingChat}
        onclick={() => removeChar(chara.chaId, chara.name || 'Unnamed')}>
        <TrashIcon size={17} />{compact ? language.remove : label}
    </button>
{/if}
