<script lang="ts">
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { categoryVars } from '$lib/kinds';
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
					class="flex items-start gap-3 rounded-[18px] p-4 {t.exists
						? 'bg-surface text-muted'
						: 'cat-fill cursor-pointer'}"
					style={categoryVars(t.color)}
				>
					<span class="relative mt-0.5 h-6 w-6 shrink-0">
						<input
							type="checkbox"
							name="templates"
							value={t.key}
							class="peer h-6 w-6 appearance-none rounded-lg border-2 border-current disabled:opacity-50 checked:border-[var(--cat-ink)] checked:bg-[var(--cat-ink)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current"
							checked={!t.exists && !t.sharedBy && defaults.has(t.key)}
							disabled={t.exists}
						/>
						<Icon
							name="check"
							size={18}
							class="pointer-events-none absolute top-[3px] left-[3px] text-[var(--cat)] opacity-0 peer-checked:opacity-100"
						/>
					</span>
					<ListIcon icon={t.icon} size={28} class="shrink-0" />
					<span class="min-w-0">
						<span class="block font-display text-lg leading-snug font-bold">
							{t.name}{t.exists ? ' (already added)' : ''}
						</span>
						<span class="block text-sm">{t.description}</span>
						{#if t.sharedBy && !t.exists}
							<span class="mt-1 block text-xs">
								{t.sharedBy} already shares a {t.name} list with you. Tick it to keep one of your own too.
							</span>
						{/if}
						{#if t.needsSource && !t.sourceReady}
							<span class="mt-2 block rounded-[10px] bg-bg px-2 py-1 text-xs text-warn">
								Metadata search needs an API key (see Settings → Online lookups). You can still add items by
								hand.
							</span>
						{/if}
					</span>
				</label>
			{/each}
		</div>
		<div class="sticky-actions mt-6 flex gap-3">
			<button class="btn btn-primary flex-1 shadow-lg sm:flex-none">Create selected lists</button>
			<a href="/" class="btn shadow-lg">Skip for now</a>
		</div>
	</form>
</div>
