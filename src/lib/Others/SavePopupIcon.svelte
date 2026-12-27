<script lang="ts">
  import { OctagonAlert, SaveIcon } from "@lucide/svelte";
  import { alertMd } from "src/ts/alert";
  import { saving } from "src/ts/globalApi.svelte";
  import { AccountWarning } from "src/ts/storage/accountStorage";
  import { DBState } from "src/ts/stores.svelte";
  import { sharedSaveStatus } from "src/ts/storage/nodeStorage";
  import { language } from "src/lang";
  import { SaveLocalBackup } from "src/ts/drive/backuplocal";

</script>

{#if $sharedSaveStatus === 'conflict'}
  <div role="alert" class="absolute z-1000 top-2 inset-x-2 mx-auto max-w-lg rounded-lg border border-borderc bg-darkbg text-textcolor p-3 shadow-lg">
    <p>{language.sharedSaveConflict}</p>
    <div class="flex flex-wrap gap-2 mt-2">
      <button class="rounded-control bg-selected min-h-11 px-3" onclick={() => SaveLocalBackup()}>{language.saveBackupLocal}</button>
      <button class="rounded-control border border-borderc min-h-11 px-3" onclick={() => {
        if (window.confirm(language.sharedReloadConfirm)) location.reload()
      }}>{language.sharedReload}</button>
    </div>
  </div>
{:else if $sharedSaveStatus === 'offline'}
  <div role="status" class="absolute top-2 inset-x-2 mx-auto w-fit z-50 pointer-events-none rounded-md bg-darkbg text-textcolor p-2">
    {language.sharedSaveOffline}
  </div>
{:else if DBState?.db?.showSavingIcon && saving.state}
  <div
    class="absolute top-3 right-3 z-10 text-white p-2 rounded-sm bg-linear-to-br from-blue-500 to-purple-800 saving-animation pointer-events-none opacity-15"
  >
    <SaveIcon size={24} />
  </div>
{:else if $AccountWarning}
  <button class="absolute top-3 right-3 z-10 text-white bg-red-800 hover:bg-red-600 p-2 rounded-sm" onclick={() =>{
      alertMd($AccountWarning)
      $AccountWarning = ''
  }}>
      <OctagonAlert size={24} />
  </button>
{/if}