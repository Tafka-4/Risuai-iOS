<script lang="ts">
    import { language } from 'src/lang';
    import { hubOrigin } from 'src/ts/characterCards';
    import type { DBState } from 'src/ts/stores.svelte';

    interface Props {
        onLogin: (account: NonNullable<typeof DBState.db.account>) => void;
        onClose?: () => void;
    }

    let { onLogin, onClose }: Props = $props()
    let frame: HTMLIFrameElement

    function receiveLogin(event: MessageEvent) {
        if (event.origin !== hubOrigin || !frame || event.source !== frame.contentWindow) return
        const msg = event.data?.msg
        // The legacy service spells the success flag "vaild".
        if (msg?.data?.vaild && typeof msg.token === 'string' && msg.token && typeof msg.id === 'string') {
            onLogin({ id: msg.id, token: msg.token, data: msg.data })
        }
    }
</script>

<svelte:window onmessage={receiveLogin} />

<div class="fixed inset-0 z-50 bg-darkbg flex flex-col">
    {#if onClose}
        <button class="self-end min-h-11 px-4 hover:text-blue-500" onclick={onClose}>{language.close}</button>
    {/if}
    <iframe bind:this={frame} src={hubOrigin + '/hub/login'} title="Risu Account" referrerpolicy="no-referrer"
        sandbox="allow-forms allow-scripts allow-same-origin" class="w-full flex-1"></iframe>
</div>
