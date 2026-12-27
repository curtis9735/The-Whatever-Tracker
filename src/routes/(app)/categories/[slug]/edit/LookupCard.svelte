<script lang="ts">
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { backupKind, PROVIDER_LABELS } from '$lib/kinds';
	import type { PageData } from './$types';

	/** What the list holds decides where new items are looked up. The ticked boxes submit with the main form. */
	let {
		picked = $bindable(),
		nameDraft,
		kinds,
		logSources,
		savedKinds
	}: {
		/** Ticked sources (search kinds and logging extras share the providerKinds field) */
		picked: string[];
		/** The name as typed */
		nameDraft: string;
		kinds: PageData['kinds'];
		logSources: PageData['logSources'];
		/** The sources saved on the list, to decide whether the pickers start open */
		savedKinds: string[];
	} = $props();

	// Extras only make sense for some lists (setlists for music artists); keep any that are on
	const extras = $derived(logSources.filter((s) => s.forKinds.some((k) => picked.includes(k))));
	// An extra can't stay on once the kind it belongs to is unticked
	$effect(() => {
		const stale = logSources.filter((s) => picked.includes(s.key) && !extras.includes(s));
		if (stale.length) picked = picked.filter((k) => !stale.some((s) => s.key === k));
	});
	// "Looks up: Movies, TV shows" or "Off"; the pickers are open while nothing is set yet
	const lookupSummary = $derived.by(() => {
		const names = kinds.filter((k) => !k.hidden && picked.includes(k.key)).map((k) => k.label);
		return names.length ? `Looks up: ${names.join(', ')}` : 'Off';
	});
	/** "MusicBrainz or last.fm" where a free source backs this one up */
	function sourceNames(key: string, provider: string) {
		const backup = backupKind(key)?.split(':')[0];
		return (backup ? `${PROVIDER_LABELS[backup]} or ` : '') + PROVIDER_LABELS[provider];
	}
	let lookupOpen = $state(untrack(() => !kinds.some((k) => savedKinds.includes(k.key))));
</script>

<section class="card space-y-4 p-4 sm:p-5">
	<details bind:open={lookupOpen}>
		<summary class="flex cursor-pointer list-none items-center gap-3">
			<span class="min-w-0 flex-1">
				<h2 class="font-display text-xl font-bold">Fill in details automatically</h2>
				<span class="block text-sm text-muted">{lookupSummary}</span>
			</span>
			<span class="btn btn-sm">{lookupOpen ? 'Hide' : 'Edit'}</span>
		</summary>
		<div class="mt-4 space-y-4">
			<p class="text-sm text-muted">
				Pick what {nameDraft || 'this list'} holds. When you add something, it's looked up online so the picture
				and details fill themselves in, and the search bar suggests matches for this list.
			</p>

			<fieldset>
				<legend class="sr-only">What this list holds</legend>
				<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
					{#each kinds.filter((k) => !k.hidden) as k (k.key)}
						{@render choice(k.key, k.icon, k.label, k.provider, k.gives, k.enabled)}
					{/each}
				</div>
				<p class="hint">
					{#if picked.some((k) => kinds.some((x) => x.key === k))}
						Tick more than one for a mixed list, like movies and TV shows together.
					{:else}
						Nothing ticked: you fill in the details yourself. That's right for things like whiskey, cheese or
						cats.
					{/if}
				</p>
			</fieldset>

			{#if extras.length}
				<fieldset>
					<legend class="text-sm font-bold text-muted mb-2">Add to each log</legend>
					<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
						{#each extras as s (s.key)}
							{@render choice(s.key, '', s.label, s.provider, s.gives, s.enabled)}
						{/each}
					</div>
				</fieldset>
			{/if}
		</div>
	</details>
</section>

{#snippet choice(key: string, icon: string, label: string, provider: string, gives: string, enabled: boolean)}
	<label
		class="flex cursor-pointer items-start gap-3 rounded-2xl bg-bg p-3 hover:bg-surface-2 has-[:checked]:ring-2 has-[:checked]:ring-accent has-[:checked]:ring-inset"
	>
		<input
			type="checkbox"
			name="providerKinds"
			value={key}
			bind:group={picked}
			class="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
		/>
		{#if icon}
			<ListIcon {icon} size={20} class="shrink-0" />
		{:else}
			<!-- The logging extras have no list icon of their own -->
			<Icon name="ticket" size={20} class="shrink-0" />
		{/if}
		<span class="min-w-0 flex-1">
			<span class="block text-sm font-medium">{label}</span>
			<span class="block text-xs text-muted">{gives}</span>
			<span class="mt-1 block text-xs">
				<span class="text-muted">from {sourceNames(key, provider)}</span>
				{#if !enabled}
					·
					<a class="font-medium underline" href="/settings#integrations">
						{page.data.user?.isAdmin ? `set up ${sourceNames(key, provider)} first` : 'not set up yet'}
					</a>
				{/if}
			</span>
		</span>
	</label>
{/snippet}
