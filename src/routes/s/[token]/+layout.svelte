<script lang="ts">
	let { children } = $props();
</script>

<svelte:head>
	<meta name="robots" content="noindex, nofollow" />
	<meta name="referrer" content="no-referrer" />
</svelte:head>

<!-- A standalone page: none of the signed-in app's navigation, and nothing to click that changes anything.
     The pages set their own width, so their color block can reach the screen edges. -->
<div class="flex min-h-dvh flex-col" data-sveltekit-preload-data="off">
	<main class="flex-1">{@render children()}</main>
	<footer class="mx-auto mt-12 mb-6 w-full max-w-5xl px-4 text-center text-xs text-muted">
		<p class="border-t border-border pt-4">Made with The Whatever Tracker</p>
	</footer>
</div>
