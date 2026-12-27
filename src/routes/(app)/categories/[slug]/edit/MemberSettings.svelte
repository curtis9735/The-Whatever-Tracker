<script lang="ts">
	import { enhance } from '$app/forms';
	import BackLink from '$lib/components/BackLink.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { categoryVars } from '$lib/kinds';
	import type { ListView } from '$lib/list-view';
	import type { PageData } from './$types';
	import DefaultViewControl from './DefaultViewControl.svelte';

	/** A list someone shared with the viewer: who it's from, their own choices, and leaving it */
	let {
		category: c,
		form,
		showUpNext = $bindable(),
		showInCalendar = $bindable(),
		defaultView = $bindable(),
		plannedLabels,
		holdsReleases,
		concerts,
		compare
	}: {
		category: PageData['category'];
		form: { mineSaved?: boolean; leaveMessage?: string } | null | undefined;
		showUpNext: boolean;
		showInCalendar: boolean;
		defaultView: ListView;
		plannedLabels: string;
		holdsReleases: boolean;
		concerts: boolean;
		compare: boolean;
	} = $props();

	let savingMine = $state(false);
</script>

<div class="mx-auto max-w-3xl space-y-8">
	<div>
		<BackLink href="/c/{c.slug}" class="mb-3">
			<ListIcon icon={c.icon} size={16} />
			{c.name}
		</BackLink>
		<h1 class="font-display text-3xl font-extrabold tracking-tight">List settings</h1>
	</div>

	<section class="cat-fill flex items-center gap-4 rounded-[18px] p-4 sm:p-5" style={categoryVars(c.color)}>
		<ListIcon icon={c.icon} size={36} class="shrink-0" />
		<div class="min-w-0">
			<p class="truncate font-display text-xl font-bold">{c.name}</p>
			<p class="text-sm">Shared with you by {c.ownerName}</p>
			<p class="text-sm">
				{c.access === 'edit' ? 'You can edit its items' : 'You can view it and keep your own progress'}
			</p>
		</div>
	</section>

	<form
		method="POST"
		action="?/mine"
		class="card space-y-4 p-4 sm:p-5"
		use:enhance={() => {
			savingMine = true;
			return async ({ update }) => {
				await update({ reset: false });
				savingMine = false;
			};
		}}
	>
		<div>
			<h2 class="font-display text-xl font-bold">Just for you</h2>
			<p class="mt-1 text-sm text-muted">These only change what you see.</p>
		</div>
		<label class="flex items-start gap-3 text-sm">
			<input
				type="checkbox"
				name="showUpNext"
				bind:checked={showUpNext}
				class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
			/>
			<span>
				<span class="font-medium">Show in Up next on the home page</span>
				<span class="block text-xs text-muted">
					Things you’ve started appear there, followed by {plannedLabels
						? `items you mark ${plannedLabels}`
						: 'items in a planned status'}.
				</span>
			</span>
		</label>
		{#if holdsReleases}
			<input type="hidden" name="calendar_setting" value="1" />
			<label class="flex items-start gap-3 text-sm">
				<input
					type="checkbox"
					name="showInCalendar"
					bind:checked={showInCalendar}
					class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
				/>
				<span>
					<span class="font-medium">Show releases in the Calendar</span>
					<span class="block text-xs text-muted">
						New episodes, movie and game release dates for what's in this list.
					</span>
				</span>
			</label>
		{/if}
		<DefaultViewControl bind:defaultView {concerts} {compare} />
		<div class="flex flex-wrap items-center gap-3">
			<button class="btn btn-primary" disabled={savingMine}>{savingMine ? 'Saving…' : 'Save'}</button>
			{#if form?.mineSaved}<p class="ok-box" role="status">Saved.</p>{/if}
		</div>
	</form>

	<section class="card p-4 sm:p-5">
		<h2 class="font-display text-xl font-bold text-danger">Leave this list</h2>
		<p class="mb-3 text-sm text-muted">
			You'll stop seeing it. Your ratings and logs are kept, and come back if {c.ownerName} shares it again.
		</p>
		{#if form?.leaveMessage}<p class="error-box mb-3" role="alert">{form.leaveMessage}</p>{/if}
		<form
			method="POST"
			action="?/leave"
			onsubmit={(e) => {
				if (!confirm(`Leave ${c.name}? You will stop seeing this list.`)) e.preventDefault();
			}}
		>
			<button class="btn btn-danger">Leave list</button>
		</form>
	</section>
</div>
