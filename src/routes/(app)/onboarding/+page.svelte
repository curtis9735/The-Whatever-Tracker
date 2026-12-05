<script lang="ts">
	import PageHeader from '$lib/components/PageHeader.svelte';
	let { data } = $props();
	const defaults = new Set(['movies', 'tv-shows', 'video-games', 'board-games', 'concerts', 'whiskey']);
</script>

<svelte:head><title>Pick your lists · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-3xl pb-24 md:pb-20">
	<div class="mb-6">
		<PageHeader
			title="What do you want to track?"
			subtitle="Pick some starting lists. Everything is editable later: rename them, change fields, or make your own from scratch."
		/>
	</div>

	<form method="POST">
		<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
			{#each data.templates as t (t.key)}
				<label
					class="card flex cursor-pointer items-start gap-3 p-4 has-[:checked]:border-accent has-[:checked]:bg-accent-soft"
				>
					<input
						type="checkbox"
						name="templates"
						value={t.key}
						class="mt-1 h-5 w-5 shrink-0 accent-[var(--accent)]"
						checked={!t.exists && !t.sharedBy && defaults.has(t.key)}
						disabled={t.exists}
					/>
					<span class="text-2xl" aria-hidden="true">{t.icon}</span>
					<span class="min-w-0">
						<span class="block font-medium">{t.name}{t.exists ? ' (already added)' : ''}</span>
						<span class="block text-sm text-muted">{t.description}</span>
						{#if t.sharedBy && !t.exists}
							<span class="mt-1 block text-xs text-muted">
								{t.sharedBy} already shares a {t.name} list with you. Tick it to keep one of your own too.
							</span>
						{/if}
						{#if t.needsSource && !t.sourceReady}
							<span class="warn-box mt-2 block px-2 py-1 text-xs">
								Metadata search needs an API key (see Settings → Online lookups). You can still add items by
								hand.
							</span>
						{/if}
					</span>
				</label>
			{/each}
		</div>
		<div
			class="sticky bottom-[calc(4.5rem+1px+env(safe-area-inset-bottom)+var(--watch-bar,0px))] mt-6 flex gap-3 md:bottom-4"
		>
			<button class="btn btn-primary flex-1 shadow-lg sm:flex-none">Create selected lists</button>
			<a href="/" class="btn shadow-lg">Skip for now</a>
		</div>
	</form>
</div>
