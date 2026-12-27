<script lang="ts">
    import { language } from 'src/lang'
    import Button from 'src/lib/UI/GUI/Button.svelte'
    import TextInput from 'src/lib/UI/GUI/TextInput.svelte'
    import { changeNodePassword } from 'src/ts/storage/nodeStorage'

    let editing = $state(false)
    let saving = $state(false)
    let changed = $state(false)
    let password = $state('')
    let repeat = $state('')
    let error = $state('')

    function close() {
        editing = false
        password = repeat = error = ''
    }

    async function submit(event: SubmitEvent) {
        event.preventDefault()
        if (saving) return
        if (password.trim().length < 12 || password.length > 256) {
            error = language.nodePasswordLength
            return
        }
        if (password !== repeat) {
            error = language.nodePasswordMismatch
            return
        }
        saving = true
        try {
            error = (await changeNodePassword(password)) ?? ''
            if (!error) {
                close()
                changed = true
            }
        } catch {
            error = language.nodePasswordFailed
        } finally {
            saving = false
        }
    }
</script>

{#if editing}
    <form class="mt-2 flex flex-col gap-3 rounded-md bg-darkbg p-3" method="post" onsubmit={submit} oninput={() => error = ''}>
        <h3 class="text-lg font-bold">{language.changeNodePassword}</h3>
        <p class="text-sm text-textcolor2">{language.nodePasswordHint}</p>
        <label class="flex flex-col gap-1">
            {language.nodePasswordNew}
            <TextInput id="node-new-password" hideText fullwidth disabled={saving} bind:value={password} className="min-h-11 text-base" />
        </label>
        {#if error !== language.nodePasswordLength}
            <p class="text-sm text-textcolor2">{language.nodePasswordLength}</p>
        {/if}
        <label class="flex flex-col gap-1">
            {language.nodePasswordRepeat}
            <TextInput id="node-confirm-password" hideText fullwidth disabled={saving} bind:value={repeat} className="min-h-11 text-base" />
        </label>
        {#if error}
            <p role="alert" class="text-draculared">{error}</p>
        {/if}
        <div class="flex flex-wrap gap-2">
            <Button disabled={saving} className="min-h-11">{language.changeNodePassword}</Button>
            <button type="button" class="min-h-11 rounded-control border border-borderc px-4 hover:bg-selected" disabled={saving} onclick={close}>{language.cancel}</button>
        </div>
    </form>
{:else}
    <Button className="mt-2 min-h-11" onclick={() => { editing = true; changed = false }}>
        {language.changeNodePassword}
    </Button>
    {#if changed}
        <p role="status" class="mt-2 text-textcolor">{language.nodePasswordChanged}</p>
    {/if}
{/if}
