<script lang="ts">
	import Icon from '$lib/components/Icon.svelte';
	import type { ListView } from '$lib/list-view';

	let {
		defaultView = $bindable(),
		concerts,
		compare
	}: {
		defaultView: ListView;
		/** The list has a Shows view */
		concerts: boolean;
		/** The list is shared and has the Compare view turned on */
		compare: boolean;
	} = $props();

	const views = $derived([
		{ value: 'grid', label: 'Grid', icon: 'grid' },
		{ value: 'list', label: 'List', icon: 'list' },
		...(concerts ? [{ value: 'shows', label: 'Shows', icon: 'ticket' }] : []),
		...(compare ? [{ value: 'compare', label: 'Compare', icon: 'users' }] : [])
	] as const);
</script>

<fieldset class="space-y-2 border-t border-border pt-4">
	<legend class="sr-only">Default view</legend>
	<div>
		<p class="text-sm font-medium">Default view</p>
		<p class="text-xs text-muted">
			How this list looks when you open it. You can still switch at the top of the list.
		</p>
	</div>
	<div class="inline-flex overflow-hidden rounded-lg border border-border">
		{#each views as v, i (v.value)}
			<label
				class="flex cursor-pointer items-center gap-1.5 px-3 py-1.5 text-sm hover:bg-surface-2 has-[:checked]:bg-accent-soft has-[:checked]:text-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-accent {i >
				0
					? 'border-l border-border'
					: ''}"
			>
				<input type="radio" name="defaultView" value={v.value} bind:group={defaultView} class="sr-only" />
				<Icon name={v.icon} size={16} />
				{v.label}
			</label>
		{/each}
	</div>
</fieldset>
