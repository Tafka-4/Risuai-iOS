<script lang="ts">
    import { type character, type groupChat } from "src/ts/storage/database.svelte";
    import { DBState } from 'src/ts/stores.svelte';
    import BarIcon from "../SideBars/BarIcon.svelte";
    import { addCharacter, changeChar, getCharImage, restoreCharacter } from "src/ts/characters";
    import DeleteCharacterButton from "../Others/DeleteCharacterButton.svelte";
    import { language } from "src/lang";
    import { MobileSearch } from "src/ts/stores.svelte";
    import { ArrowLeft, MessageSquareIcon, PlusIcon, TrashIcon, Undo2Icon } from "@lucide/svelte";

    interface Props {
        endGrid?: () => void;
        search?: string;
        hideTrash?: boolean;
    }

    const agoFormatter = new Intl.RelativeTimeFormat(navigator.languages, { style: 'short' });

    let {endGrid = () => {}, search, hideTrash = false}: Props = $props();
    let normalizedSearch = $derived(normalizeSearch(search ?? $MobileSearch));
    let viewingTrash = $state(false)
    const trashCount = $derived(DBState.db.characters.reduce((count, char) => char.trashTime ? count + 1 : count, 0))

    function normalizeSearch(value:string){
        return value.replace(/ /g,"").toLocaleLowerCase();
    }

    function makeAgoText(time:number){
        if(time === 0){
            return "Unknown";
        }
        const diff = Date.now() - time;
        if(diff < 3600000){
            const min = Math.floor(diff / 60000);
            return agoFormatter.format(-min, 'minute');
        }
        if(diff < 86400000){
            const hour = Math.floor(diff / 3600000);
            return agoFormatter.format(-hour, 'hour');
        }
        if(diff < 604800000){
            const day = Math.floor(diff / 86400000);
            return agoFormatter.format(-day, 'day');
        }
        if(diff < 2592000000){
            const week = Math.floor(diff / 604800000);
            return agoFormatter.format(-week, 'week');
        }
        if(diff < 31536000000){
            const month = Math.floor(diff / 2592000000);
            return agoFormatter.format(-month, 'month');
        }
        const year = Math.floor(diff / 31536000000);
        return agoFormatter.format(-year, 'year');
    }

    function sortChar(char: (character|groupChat)[]) {
        return char.map((c, i) => ({ c, i })).filter(({ c }) => {
            return !!c.trashTime === viewingTrash && c.chaId !== '§temp' && c.chaId !== '§playground';
        }).map(({ c, i }) => {
            return {
                name: c.name || "Unnamed",
                image: c.image,
                chats: c.chats.length,
                i: i,
                interaction: c.lastInteraction || 0,
                agoText: makeAgoText(c.lastInteraction || 0),
            }
        }).sort((a, b) => {
            if (a.interaction === b.interaction) {
                return a.name.localeCompare(b.name);
            }
            return b.interaction - a.interaction;
        });
    }
</script>
<div class="flex flex-col items-center w-full overflow-y-auto h-full pb-16">
    {#if !hideTrash && (trashCount || viewingTrash)}
        <button class="flex items-center gap-2 min-h-11 self-end text-sm text-textcolor2 hover:text-textcolor px-3" onclick={() => viewingTrash = !viewingTrash}>
            {#if viewingTrash}
                <ArrowLeft size={17} />{language.character}
            {:else}
                <TrashIcon size={17} />{language.trash} ({trashCount})
            {/if}
        </button>
        {#if viewingTrash}
            <p class="text-sm text-textcolor2 px-3 pb-3">{language.trashRestoreInfo}</p>
        {/if}
    {/if}
    {#each sortChar(DBState.db.characters) as char, i}
        {#if normalizeSearch(char.name).includes(normalizedSearch)}
            {@const entry = DBState.db.characters[char.i]}
            {@const open = () => { changeChar(char.i); endGrid() }}
            <div class="flex items-center p-2 border-t-darkborderc gap-2 w-full" class:border-t={i !== 0}>
                {#if viewingTrash}
                    <span class="min-w-0 flex-1 truncate">{char.name}</span>
                    <button class="min-h-11 flex items-center gap-2 px-3 rounded-control hover:bg-selected" aria-label={`${language.restoreFromTrash}: ${char.name}`} onclick={() => {
                        restoreCharacter(entry.chaId)
                        if (!trashCount) viewingTrash = false
                    }}>
                        <Undo2Icon size={18} />{language.restoreFromTrash}
                    </button>
                {:else}
                    <BarIcon onClick={open} additionalStyle={getCharImage(char.image, 'css')} />
                    <button class="flex flex-1 min-w-0 min-h-11 flex-col justify-center items-start text-start" onclick={open}>
                        <span class="truncate max-w-full">{char.name}</span>
                        <span class="text-sm text-textcolor2 flex items-center w-full flex-wrap">
                            <span class="mr-1">{char.chats}</span>
                            <MessageSquareIcon size={14} />
                            <span class="mx-1">|</span>
                            <span>{char.agoText}</span>
                        </span>
                    </button>
                    <DeleteCharacterButton chara={entry} compact />
                {/if}
            </div>
        {/if}
    {/each}
</div>

{#if !viewingTrash}
    <button class="p-4 rounded-full absolute bottom-2 right-2 bg-borderc" onclick={() => addCharacter()}>
        <PlusIcon size={24} />
    </button>
{/if}
