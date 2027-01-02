<script lang="ts">
    import { PlusIcon } from "@lucide/svelte";
    import { type character, type groupChat } from "src/ts/storage/database.svelte";
    import { saveAsset } from "src/ts/globalApi.svelte";
    import AssetPreview from "../Others/AssetPreview.svelte";
    import { assetKind } from "src/ts/media/assetKind";
    import { selectMultipleFile } from "src/ts/util";
    interface Props {
        currentCharacter: character|groupChat;
        onSelect: (additionalAsset:[string,string,string])=>void;
    }

    const { currentCharacter, onSelect }: Props = $props();
</script>
{#if currentCharacter.type ==='character'}
    <button class="hover:text-green-500 bg-textcolor2 flex justify-center items-center w-16 h-16 m-1 rounded-md" onclick={async () => {
        if(currentCharacter.type === 'character'){
            const da = await selectMultipleFile(['png', 'webp', 'mp4', 'mp3', 'gif', 'jpg', 'jpeg', 'avif', 'webm', 'wav'])
            currentCharacter.additionalAssets = currentCharacter.additionalAssets ?? []
            if(!da){
                return
            }
            for(const f of da){
                const img = f.data
                const name = f.name
                const extension = name.split('.').pop().toLowerCase()
                const imgp = await saveAsset(img,'',extension)
                currentCharacter.additionalAssets.push([name, imgp, extension])
            }
        }
    }}>
        <PlusIcon />
    </button>
    {#if currentCharacter.additionalAssets}
        {#each currentCharacter.additionalAssets as additionalAsset}
            {#if assetKind(additionalAsset)}
                <button onclick={() => onSelect(additionalAsset)} aria-label={additionalAsset[0]}>
                    <AssetPreview asset={additionalAsset} compact />
                </button>
            {/if}
        {/each}
    {/if}
{/if}