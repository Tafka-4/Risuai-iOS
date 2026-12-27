<script lang="ts">
    import { language } from "src/lang";
    import RisuLogin from "src/lib/Others/RisuLogin.svelte";
    import { loadRisuAccountBackup, loadRisuAccountData } from "src/ts/drive/accounter";
    import { DBState } from 'src/ts/stores.svelte';
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import { alertConfirm, alertError } from "src/ts/alert";
    import { forageStorage, loadInternalBackup } from "src/ts/globalApi.svelte";
    import { isTauri, isNodeServer, isSharedServer } from "src/ts/platform"
    import { unMigrationAccount } from "src/ts/storage/accountStorage";
    import { checkDriver } from "src/ts/drive/drive";
    import { LoadLocalBackup, SaveLocalBackup, SavePartialLocalBackup } from "src/ts/drive/backuplocal";
    import { selectFileByDom } from "src/ts/util";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import { exportAsDataset } from "src/ts/storage/exportAsDataset";
    import { clearSionywCredentials, isSionywActive, loginToSionyw, testSionywLogin } from "src/ts/sionyw";
    import { cleanColdStorage } from "src/ts/process/coldstorage.svelte";
    import BrowserStorageUsage from "./BrowserStorageUsage.svelte";
    import ServerPassword from "./ServerPassword.svelte";

    let legacyLoginOpen = $state(false)

    async function login() {
        // Open the popup within the click's user activation, including on mobile Safari.
        const result = await loginToSionyw()
        if (result === 'legacy') {
            legacyLoginOpen = true
        } else if (result === true) {
            try {
                await loadRisuAccountData()
            } catch (error) {
                alertError(error)
            }
        }
    }
</script>

<h2 class="mb-2 text-2xl font-bold mt-2" class:order-first={isSharedServer}>{language.account} & {language.files}</h2>

{#if isNodeServer && !forageStorage.isAccount}
    <ServerPassword />
{/if}

<Button
    onclick={async () => {
        if(await alertConfirm(language.backupConfirm)){
            SaveLocalBackup()
        }
    }} className="mt-2">
    {language.saveBackupLocal}
</Button>

<Button
    onclick={async () => {
        if(await alertConfirm(language.backupConfirm)){
            SavePartialLocalBackup()
        }
    }} className="mt-2">
    {language.savePartialLocalBackup}
</Button>

<Button
    onclick={async () => {
        const selectedFile = (await selectFileByDom(['bin'], 'single'))[0]
        if(!selectedFile){
            return
        }

        if((await alertConfirm(language.backupLoadConfirm)) && (await alertConfirm(language.backupLoadConfirm2))){
            await LoadLocalBackup(selectedFile)
        }
    }} className="mt-2">
    {language.loadBackupLocal}
</Button>

{#if !forageStorage.isAccount}
    <Button
        onclick={async () => {
            if((await alertConfirm(language.backupLoadConfirm)) && (await alertConfirm(language.backupLoadConfirm2))){
                loadInternalBackup()
            }
        }} className="mt-2">
        {language.loadInternalBackup}
    </Button>
{:else}
    <Button
        onclick={async () => {
            loadRisuAccountBackup()
        }} className="mt-2">
        {language.loadAutoServerBackup}
    </Button>
{/if}

<Button
    onclick={async () => {
        if(await alertConfirm(language.cleanColdStorageConfirm)){
            cleanColdStorage()
        }
    }} className="mt-2">
    {language.cleanColdStorage}
</Button>

<Button
    onclick={async () => {
        if(await alertConfirm(language.backupConfirm)){
            localStorage.setItem('backup', 'save')
            
            if(isTauri || isNodeServer){
                checkDriver('savetauri')
            }
            else{
                checkDriver('save')
            }
        }
    }} className="mt-2">
    {language.savebackup}
</Button>

<Button
    onclick={async () => {
        if((await alertConfirm(language.backupLoadConfirm)) && (await alertConfirm(language.backupLoadConfirm2))){
            localStorage.setItem('backup', 'load')
            if(isTauri || isNodeServer){
                checkDriver('loadtauri')
            }
            else{
                checkDriver('load')
            }
        }
    }}
    className="mt-2">
    {language.loadbackup}
</Button>

<Button onclick={exportAsDataset} className="mt-2">
    {language.exportAsDataset}
</Button>
<BrowserStorageUsage />
<div class="bg-darkbg p-3 rounded-md mb-2 flex flex-col items-start mt-2" class:order-first={isSharedServer}>
    <div class="w-full">
        <h1 class="text-3xl font-black min-w-0">Risu Account{#if DBState.db.account}
            <button class="bg-selected p-1 text-sm font-light rounded-md hover:bg-blue-500 transition-colors float-right" onclick={async () => {
                if(!isSharedServer && (DBState.db.account.useSync || forageStorage.isAccount)){
                    // downloads the cloud data, then clears the account (and a sionyw login) and reloads
                    await unMigrationAccount()
                    return
                }
                if(isSionywActive()){
                    await clearSionywCredentials()
                }
                
                DBState.db.account = undefined
            }}>{language.logout}</button>
        {/if}
        {#if import.meta.env.DEV && DBState.db.account}
            <button class="bg-selected p-1 text-sm font-light rounded-md hover:bg-blue-500 transition-colors float-right" onclick={async () => {
                testSionywLogin()
            }}>TestSionyw</button>
        {/if}</h1>
    </div>
    {#if isSharedServer}
        <p class="text-sm text-textcolor2 my-2">{language.realmLocalAccountHint}</p>
    {/if}
    {#if DBState.db.account}
        {#if DBState.db.account.sionyw}
            <span class="text-textcolor2">Logged in with Sionyw</span>
        {/if}
        {#if DBState.db.account.sionyw && DBState.db.account.name}
            <span class="mb-4 text-textcolor2">{DBState.db.account.name}</span>
        {:else}
            <span class="mb-4 text-textcolor2">ID: {DBState.db.account.id}</span>
        {/if}
        {#if !isTauri && !isSharedServer}
            <div class="flex items-center mt-2">
                {#if DBState.db.account.useSync || forageStorage.isAccount}
                    <Check check={true} name={language.SaveDataInAccount} onChange={(v) => {
                        if(v){
                            unMigrationAccount()
                        }
                    }}/>
                {:else}
                    <Check check={false} name={language.SaveDataInAccount} onChange={(v) => {
                        if(v){
                            localStorage.setItem('dosync', 'sync')
                            location.reload()
                        }
                    }}/>
                {/if}
            </div>
        {/if}
    {:else}
        <span>{language.notLoggedIn}</span>
        <div class="flex flex-wrap gap-2 mt-2">
            {#if isSharedServer || import.meta.env.DEV}
                <button class="bg-selected p-2 min-h-11 rounded-md hover:bg-blue-500 transition-colors" onclick={login}>
                    {language.loginSionyw}
                </button>
            {/if}
            <button class="bg-selected p-2 min-h-11 rounded-md hover:bg-blue-500 transition-colors" onclick={() => legacyLoginOpen = true}>
                {isSharedServer ? language.loginRisuLegacy : 'Login'}
            </button>
        </div>
    {/if}
</div>
{#if legacyLoginOpen}
    <RisuLogin onClose={() => legacyLoginOpen = false} onLogin={async (account) => {
        legacyLoginOpen = false
        if (isSionywActive()) await clearSionywCredentials()
        DBState.db.account = account
    }} />
{/if}

<!--

    My song for dear, my old friend.

    Should old aquaintance be forgot,
    and never brought to mind?
    Should old lang syne be forgot,
    and auld lang syne?

    For auld lang syne, my dear,
    for auld lang syne,
    we'll take a cup o' kindness yet,
    for auld lang syne.

-->
