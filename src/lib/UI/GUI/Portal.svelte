<script lang="ts">
	import { getAllContexts, mount, unmount } from "svelte";
	import PortalConsumer from "./PortalConsumer.svelte";

    interface Props {
        target?: HTMLElement;
        children: any;
    }

    // Body-level dialogs bypass the iOS safe area and visual keyboard height.
    const { target = document.querySelector<HTMLElement>('html.risu-ios #app') ?? document.body, children }: Props = $props();
	
	const context = getAllContexts();

	let instance;

	$effect(() => {
		instance = mount(PortalConsumer, { target, props: { children }, context })

		return () =>  {
			unmount(instance);
		}
	});
</script>