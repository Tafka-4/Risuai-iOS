<script module lang="ts">
    // One observer for the whole list, even for cards with thousands of assets.
    const pending = new WeakMap<Element, () => void>()
    let observer: IntersectionObserver

    function whenVisible(node: HTMLElement, load: () => void) {
        if (typeof IntersectionObserver === 'undefined') {
            load()
            return
        }
        observer ??= new IntersectionObserver(entries => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue
                observer.unobserve(entry.target)
                pending.get(entry.target)?.()
                pending.delete(entry.target)
            }
        }, { rootMargin: '300px' })
        pending.set(node, load)
        observer.observe(node)
        return { destroy() {
            observer.unobserve(node)
            pending.delete(node)
        } }
    }
</script>

<script lang="ts">
    import { FileMusicIcon } from '@lucide/svelte'
    import { getFileSrc } from 'src/ts/globalApi.svelte'
    import { assetKind } from 'src/ts/media/assetKind'

    let { asset, compact = false }: { asset: [string, string, string], compact?: boolean } = $props()
    const kind = $derived(assetKind(asset))
    let visiblePath = $state('')
</script>

{#if compact && kind === 'audio'}
    <span class="w-16 h-16 m-1 rounded-md bg-darkbutton flex flex-col justify-center items-center">
        <FileMusicIcon />
        <span class="w-16 px-1 truncate">{asset[0]}</span>
    </span>
{:else if kind && asset[1]}
    {#key asset[1]}
        {@const path = asset[1]}
        <span class="block min-h-16 m-1" class:w-16={compact || kind === 'img'} use:whenVisible={() => visiblePath = path}>
            {#if visiblePath === path}
                {#await getFileSrc(asset[1]) then src}
                    {#if !src}
                        <span class="block truncate text-textcolor2">{asset[0]}</span>
                    {:else if kind === 'video'}
                        <!-- svelte-ignore a11y_media_has_caption -->
                        <video controls={!compact} preload="metadata" class={compact ? 'w-16 h-16 rounded-md' : 'mt-2 px-2 w-full rounded-md'} {src}></video>
                    {:else if kind === 'audio'}
                        <audio controls preload="metadata" class="mt-2 px-2 w-full h-16 rounded-md" loop {src}></audio>
                    {:else}
                        <img {src} class="w-16 h-16 rounded-md object-contain" decoding="async" alt={asset[0]} />
                    {/if}
                {/await}
            {/if}
        </span>
    {/key}
{/if}
