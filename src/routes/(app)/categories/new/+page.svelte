<script lang="ts">
	import IconPicker from '$lib/components/IconPicker.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { suggestIcons } from '$lib/icons';
	import { categoryVars } from '$lib/kinds';

	let { data, form } = $props();

	let name = $state('');
	let icon = $state('📦');
	const suggestions = $derived(suggestIcons(name, 8));
</script>

<svelte:head><title>New list · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-3xl">
	<h1 class="mb-5 font-display text-3xl font-extrabold tracking-tight">New list</h1>
	{#if form?.message}<p class="error-box mb-4" role="alert">{form.message}</p>{/if}

	<section class="card mb-8 p-4">
		<h2 class="mb-1 font-display text-xl font-bold">Start from scratch</h2>
		<p class="mb-4 text-sm text-muted">
			Anything at all: perfumes, hikes, coffee beans, ramen shops. You'll add your own fields next.
		</p>
		<form method="POST" action="?/blank">
			<div class="flex gap-2">
				<div class="w-16 shrink-0">
					<IconPicker name="icon" id="new-icon" bind:value={icon} hint={name} />
				</div>
				<input
					class="input min-w-0 flex-1"
					name="name"
					bind:value={name}
					placeholder="e.g. Coffee beans"
					required
					maxlength="60"
					aria-label="List name"
				/>
				<button class="btn btn-primary">Create</button>
			</div>
			{#if suggestions.length}
				<div class="mt-3 flex flex-wrap items-center gap-1">
					<span class="mr-1 text-xs text-muted">Suggested icons:</span>
					{#each suggestions as s (s.emoji)}
						<button
							type="button"
							class="flex h-10 w-10 items-center justify-center rounded-[10px] text-xl hover:bg-surface-2 {icon ===
							s.emoji
								? 'bg-bg ring-2 ring-accent'
								: ''}"
							onclick={() => (icon = s.emoji)}
							title={s.name}
							aria-label="Use {s.name} icon"
							aria-pressed={icon === s.emoji}
						>
							<ListIcon icon={s.emoji} size={22} />
						</button>
					{/each}
				</div>
			{/if}
		</form>
	</section>

	<h2 class="mb-3 font-display text-xl font-bold">Or use a template</h2>
	<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
		{#each data.templates as t (t.key)}
			<form method="POST" action="?/template">
				<input type="hidden" name="template" value={t.key} />
				<button
					class="cat-fill flex h-full w-full items-start gap-3 rounded-[18px] p-4 text-left hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
					style={categoryVars(t.color)}
				>
					<ListIcon icon={t.icon} size={28} class="shrink-0" />
					<span class="min-w-0">
						<span class="block font-display text-lg leading-snug font-bold">{t.name}</span>
						<span class="block text-sm">{t.description}</span>
					</span>
				</button>
			</form>
		{/each}
	</div>
</div>
