<script lang="ts">
	import Icon from './Icon.svelte';
	import { listIconName } from '$lib/list-icons';

	// A list's emoji, drawn as a line icon in the text color when we have one. Decoration only: the list's
	// name is always next to it.
	let { icon, size = 20, class: cls = '' }: { icon: string; size?: number; class?: string } = $props();

	const name = $derived(listIconName(icon));
	// Thinner lines as the icon grows, so large ones don't look heavy
	const stroke = $derived(size >= 40 ? 2 : 2.2);
</script>

{#if name}
	<Icon {name} {size} {stroke} class="shrink-0 {cls}" />
{:else}
	<span
		class="inline-flex shrink-0 items-center justify-center leading-none {cls}"
		style="width: {size}px; height: {size}px; font-size: {size * 0.88}px"
		aria-hidden="true">{icon}</span
	>
{/if}
