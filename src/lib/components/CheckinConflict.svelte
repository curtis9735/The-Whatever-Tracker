<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { WatchConflictInfo } from '$lib/watching-ui.svelte';

	// Shown when checking in while something else is still running: what that is, the two ways to
	// go on (given by the caller) and "Never mind"

	let {
		conflict,
		onclose,
		children
	}: { conflict: WatchConflictInfo; onclose: () => void; children: Snippet } = $props();
</script>

<!-- Its own background and text color: this can open on a solid color block -->
<div
	class="order-last basis-full rounded-2xl border border-border bg-bg p-3 text-left text-sm text-fg"
	role="alert"
>
	<p>
		{`You're watching ${conflict.title}${conflict.label ? ` · ${conflict.label}` : ''}.`}
	</p>
	<div class="mt-2 flex flex-wrap gap-2">
		{@render children()}
		<button type="button" class="btn btn-ghost btn-sm" onclick={onclose}>Never mind</button>
	</div>
</div>
