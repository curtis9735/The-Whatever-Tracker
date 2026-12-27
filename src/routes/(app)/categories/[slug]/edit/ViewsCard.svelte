<script lang="ts">
	import type { ListView } from '$lib/list-view';
	import DefaultViewControl from './DefaultViewControl.svelte';

	let {
		sharedWith,
		compareEnabled = $bindable(),
		defaultView = $bindable(),
		concerts
	}: {
		sharedWith: number;
		compareEnabled: boolean;
		defaultView: ListView;
		concerts: boolean;
	} = $props();
</script>

<section class="card space-y-4 p-4 sm:p-5">
	<h2 class="font-display text-xl font-bold">Views</h2>
	{#if sharedWith > 0}
		<input type="hidden" name="compare_setting" value="1" />
		<label class="flex items-start gap-3 text-sm">
			<input
				type="checkbox"
				name="compareEnabled"
				bind:checked={compareEnabled}
				class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
			/>
			<span>
				<span class="font-medium">Compare view</span>
				<span class="block text-xs text-muted">
					Show a Compare view of everyone's ratings on this list.
				</span>
			</span>
		</label>
	{/if}

	<DefaultViewControl bind:defaultView {concerts} compare={sharedWith > 0 && compareEnabled} />
</section>
