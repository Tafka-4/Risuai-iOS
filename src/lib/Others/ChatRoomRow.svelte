<script lang="ts">
    import { DownloadIcon, MenuIcon, PencilIcon, TrashIcon } from '@lucide/svelte'
    import { v4 } from 'uuid'
    import { language } from 'src/lang'
    import { alertChatOptions, alertConfirm, alertNormal } from 'src/ts/alert'
    import { exportChat, removeChatRoom } from 'src/ts/characters'
    import { changeChatTo, createChatCopyName } from 'src/ts/globalApi.svelte'
    import { doingChat } from 'src/ts/process/index.svelte'
    import type { character, groupChat } from 'src/ts/storage/database.svelte'
    import { DBState } from 'src/ts/stores.svelte'
    import { createMultiuserRoom } from 'src/ts/sync/multiuser'
    import TextInput from '../UI/GUI/TextInput.svelte'

    interface Props {
        chara: character | groupChat
        index: number
        editMode: boolean
        close?: () => void
    }
    let { chara, index, editMode = $bindable(), close }: Props = $props()
    const chat = $derived(chara.chats[index])
    const name = $derived(chat.name || `Chat ${index + 1}`)

    async function options() {
        const target = chat
        const choice = await alertChatOptions()
        const position = chara.chats.indexOf(target)
        if (position === -1) return
        switch (choice) {
            case 0: {
                const copy = $state.snapshot(target)
                copy.name = createChatCopyName(copy.name, 'Copy')
                copy.id = v4()
                chara.chats.unshift(copy)
                changeChatTo(0)
                break
            }
            case 1:
                if (target.bindedPersona) {
                    if (await alertConfirm(language.doYouWantToUnbindCurrentPersona)) {
                        target.bindedPersona = ''
                        alertNormal(language.personaUnbindedSuccess)
                    }
                } else if (await alertConfirm(language.doYouWantToBindCurrentPersona)) {
                    const persona = DBState.db.personas[DBState.db.selectedPersona]
                    persona.id ||= v4()
                    target.bindedPersona = persona.id
                    alertNormal(language.personaBindedSuccess)
                }
                break
            case 2:
                changeChatTo(position)
                createMultiuserRoom()
                break
        }
    }
</script>

<div data-risu-chat-idx={index} class="risu-chat-row flex min-w-0 items-center gap-1 rounded-md px-1 text-textcolor" class:risu-chats={chat.folderId != null} class:bg-selected={index === chara.chatPage}>
    {#if editMode}
        <TextInput bind:value={chat.name} className="flex-1 min-w-0 min-h-11" padding={false} />
    {:else}
        <button class="flex-1 min-w-0 min-h-11 truncate text-start px-1" title={name} aria-current={index === chara.chatPage ? 'true' : undefined} onclick={() => {
            changeChatTo(index)
            close?.()
        }}>{name}</button>
    {/if}
    {#if !close}
        <button class="grid place-items-center min-h-11 w-8 shrink-0 text-textcolor2 hover:text-textcolor" aria-label={language.chatOptions} title={language.chatOptions} onclick={options}><MenuIcon size={18} /></button>
        <button class="grid place-items-center min-h-11 w-8 shrink-0 text-textcolor2 hover:text-textcolor" aria-label={language.edit} title={language.edit} onclick={() => editMode = !editMode}><PencilIcon size={18} /></button>
    {/if}
    <button class="grid place-items-center min-h-11 w-8 shrink-0 text-textcolor2 hover:text-textcolor" aria-label={language.export} title={language.export} onclick={() => exportChat(index)}><DownloadIcon size={18} /></button>
    <button class="flex items-center justify-center gap-1 min-h-11 px-2 shrink-0 rounded-control text-sm text-draculared hover:bg-draculared/10 disabled:opacity-50" aria-label={`${language.deleteChatRoom}: ${name}`} title={language.deleteChatRoom} disabled={$doingChat} onclick={() => removeChatRoom(chat)}>
        <TrashIcon size={17} />{language.remove}
    </button>
</div>
