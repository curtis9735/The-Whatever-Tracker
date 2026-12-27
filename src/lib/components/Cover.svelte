<script lang="ts">
	import type { Snippet } from 'svelte';

	// A cover, or what the caller shows without one. Covers can be links to other sites, so one that fails to
	// load gets the same fallback. The box around it (size, color, badges) is the caller's.
	let {
		src,
		class: cls,
		loading,
		children
	}: {
		src: string | null | undefined;
		class: string;
		loading?: 'lazy';
		children?: Snippet;
	} = $props();

	// Back to false whenever the cover changes, so a new one gets its own try
	let broken = $derived.by(() => {
		void src;
		return false;
	});
</script>

<!-- An image that fails before the page hydrates is covered too: Svelte replays its error event (see the
     script-src hash in svelte.config.js) -->
{#if src && !broken}
	<img {loading} {src} alt="" class={cls} onerror={() => (broken = true)} />
{:else}
	{@render children?.()}
{/if}
