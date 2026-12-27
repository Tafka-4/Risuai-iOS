<script lang="ts">
    import { hubURL } from 'src/ts/characterCards'
    import { isNodeServer } from 'src/ts/platform'
    import { nodeTransfers } from 'src/ts/network/nodeTransfers'

    let { id, alt, className }: { id: string; alt: string; className: string } = $props()
    const url = $derived(`${hubURL}/resource/${encodeURIComponent(id)}`)
    let image = $state<HTMLImageElement>()
    let source = $state<string>()

    // A native <img src> would bypass the shared Node budget. Keep covers lazy
    // and discard pending downloads when a search replaces the results.
    $effect(() => {
        if (!isNodeServer) return
        const path = url
        const controller = new AbortController()
        const { signal } = controller
        const observer = new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting) return
            observer.disconnect()
            void nodeTransfers.run(() => fetch(path, { signal }), async response => {
                if (!response.ok) return
                const blob = await response.blob()
                if (!signal.aborted) source = URL.createObjectURL(blob)
            }).catch(error => {
                if (!signal.aborted) console.warn('Could not load Realm cover', error)
            })
        }, { rootMargin: '300px' })
        observer.observe(image)
        return () => {
            observer.disconnect()
            controller.abort()
            if (source) URL.revokeObjectURL(source)
            source = undefined
        }
    })
</script>

<img bind:this={image} class={className} {alt} loading="lazy" decoding="async" src={isNodeServer ? source : url} />
