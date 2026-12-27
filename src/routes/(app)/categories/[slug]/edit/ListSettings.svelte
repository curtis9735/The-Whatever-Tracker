<script lang="ts">
	import BackLink from '$lib/components/BackLink.svelte';
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { unsavedChanges } from '$lib/unsaved.svelte';
	import { page } from '$app/state';
	import Icon from '$lib/components/Icon.svelte';
	import IconPicker from '$lib/components/IconPicker.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { categoryVars } from '$lib/kinds';
	import { RELEASE_KINDS } from '$lib/calendar';
	import { usableView, type ListView } from '$lib/list-view';
	import DeleteListCard from './DeleteListCard.svelte';
	import FieldEditor from './FieldEditor.svelte';
	import { draftsFrom, plannedLabelsFor, rolesFrom, type FieldDraft } from './helpers';
	import LookupCard from './LookupCard.svelte';
	import MemberSettings from './MemberSettings.svelte';
	import SharingCard from './SharingCard.svelte';
	import StatusEditor from './StatusEditor.svelte';
	import ToolsCard from './ToolsCard.svelte';
	import ViewsCard from './ViewsCard.svelte';
	import WhereItShowsCard from './WhereItShowsCard.svelte';
	import type { ActionData, PageData } from './$types';

	let { data, form, onsaved }: { data: PageData; form: ActionData; onsaved: () => void } = $props();
	const c = $derived(data.category);
	/** Someone the list is shared with: they only get their own choices for it */
	const member = $derived(c.access !== 'owner');

	// Everything on this page is one form with one Save button. Statuses, sources and fields are
	// kept here until then. They start from the saved data and are not re-synced: +page.svelte
	// remounts this component after a save and whenever the saved data changes.
	const saved0 = untrack(() => data);
	let statuses = $state(saved0.category.statuses.map((s) => ({ ...s })));
	// The name as typed, so the icon picker can suggest matching icons
	let nameDraft = $state(saved0.category.name);
	// Ticked sources (search kinds and logging extras share the providerKinds field)
	let picked = $state<string[]>([...saved0.category.providerKinds]);
	let fields = $state<FieldDraft[]>(draftsFrom(saved0.fieldRows));
	// Bound, not plain checked={…}: a plain attribute is re-applied whenever anything else on the
	// page changes (adding a field, say), which would quietly undo the user's click
	let color = $state(saved0.category.color);
	let showUpNext = $state(saved0.category.showUpNext);
	let showInCalendar = $state(saved0.category.showInCalendar);
	let compareEnabled = $state(saved0.category.compareEnabled);
	let sealedScores = $state(saved0.category.sealedScores);
	let defaultView = $state<ListView>(
		usableView(
			saved0.category.defaultView,
			saved0.concerts,
			saved0.category.sharedWith > 0 && saved0.category.compareEnabled
		)
	);
	let shareRoles = $state<Record<number, string>>(rolesFrom(saved0.people));
	/** The list holds shows, movies or games, so its releases can go in the Calendar */
	const holdsReleases = $derived(picked.some((k) => RELEASE_KINDS.includes(k)));

	const plannedLabels = $derived(plannedLabelsFor(statuses));
	let justAdded = $state('');
	const saved = $derived(page.url.searchParams.get('saved') === '1');

	// --- Unsaved changes ------------------------------------------------------------------
	let formEl = $state<HTMLFormElement>();
	const unsaved = unsavedChanges(() => formEl);
	const dirty = $derived(unsaved.dirty);
	const changed = () => unsaved.check();
	let saving = $state(false);

	const title = $derived(`List settings · ${c.name}`);
</script>

<svelte:head><title>{title} · The Whatever Tracker</title></svelte:head>

{#if member}
	<MemberSettings
		category={c}
		{form}
		bind:showUpNext
		bind:showInCalendar
		bind:defaultView
		{plannedLabels}
		{holdsReleases}
		concerts={data.concerts}
		compare={data.category.sharedWith > 0 && compareEnabled}
	/>
{:else}
	<div class="mx-auto max-w-3xl space-y-8">
		<div>
			<BackLink href="/c/{c.slug}" class="mb-3">
				<ListIcon icon={c.icon} size={16} />
				{c.name}
			</BackLink>
			<!-- Wears the color as picked, so a new one can be seen before saving -->
			<div
				class="cat-fill flex items-center justify-between gap-4 rounded-[18px] px-5 py-4"
				style={categoryVars(color)}
			>
				<h1 class="font-display text-3xl font-extrabold tracking-tight">List settings</h1>
				<ListIcon icon={c.icon} size={40} class="shrink-0" />
			</div>
			{#if data.isNew}
				<p class="mt-1 text-sm text-muted">
					Your list is ready. Add the fields you want to track for each item below, then press Save.
				</p>
			{/if}
		</div>

		{#if saved && !dirty}<p class="ok-box" role="status">Saved.</p>{/if}

		<form
			method="POST"
			action="?/save"
			id="list-settings-form"
			class="space-y-8"
			bind:this={formEl}
			use:enhance={() => {
				saving = true;
				unsaved.markSaving();
				return async ({ result, update }) => {
					await update({ reset: false });
					saving = false;
					unsaved.doneSaving();
					// A save that went through answers with a redirect; a refusal keeps the edits on screen
					if (result.type === 'redirect') onsaved();
				};
			}}
		>
			<section class="card space-y-5 p-4 sm:p-5">
				<h2 class="font-display text-xl font-bold">Basics</h2>
				<div class="flex gap-3">
					<div class="w-20" onclick={changed} role="presentation">
						<label class="label" for="icon">Icon</label>
						{#key c.id}
							<!-- The starting icon: following `c` would undo an unsaved pick on every reload -->
							<IconPicker name="icon" value={saved0.category.icon} hint={nameDraft} />
						{/key}
					</div>
					<div class="flex-1">
						<label class="label" for="name">Name</label>
						<input class="input" id="name" name="name" bind:value={nameDraft} required maxlength="60" />
					</div>
				</div>

				<fieldset>
					<legend class="label">Color</legend>
					<div class="grid grid-cols-6 gap-3 p-1 sm:grid-cols-12 sm:gap-2">
						{#each data.colors as [name] (name)}
							<label class="cursor-pointer">
								<input type="radio" name="color" value={name} bind:group={color} class="peer sr-only" />
								<span
									class="cat-fill flex h-11 w-full items-center justify-center rounded-[14px] ring-offset-2 ring-offset-surface peer-checked:ring-2 peer-checked:ring-fg peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-fg peer-checked:[&>svg]:opacity-100"
									style={categoryVars(name)}
									title={name}
								>
									<Icon name="check" size={22} class="opacity-0" />
								</span>
							</label>
						{/each}
					</div>
				</fieldset>

				<StatusEditor bind:statuses onchange={changed} />
			</section>

			<ViewsCard
				sharedWith={data.category.sharedWith}
				bind:compareEnabled
				bind:defaultView
				concerts={data.concerts}
			/>

			<WhereItShowsCard bind:showUpNext bind:showInCalendar {plannedLabels} {holdsReleases} />

			<LookupCard
				bind:picked
				{nameDraft}
				kinds={data.kinds}
				logSources={data.logSources}
				savedKinds={data.category.providerKinds}
			/>

			<FieldEditor bind:fields bind:justAdded {dirty} onchange={changed} />
		</form>

		<SharingCard
			people={data.people}
			sharedWith={data.category.sharedWith}
			bind:sealedScores
			bind:shareRoles
			isAdmin={data.user.isAdmin}
			shareLink={data.shareLink}
			shareMessage={form?.shareMessage}
			onchange={changed}
		/>

		<ToolsCard slug={c.slug} />

		<DeleteListCard
			name={c.name}
			itemCount={data.itemCount}
			sharedWith={c.sharedWith}
			message={form?.deleteMessage}
		/>

		<!-- One Save for the whole page, always in reach -->
		<div class="sticky-actions z-10">
			<div class="card flex flex-wrap items-center gap-3 bg-bg p-3 shadow-lg">
				<button class="btn btn-primary" form="list-settings-form" disabled={saving}
					>{saving ? 'Saving…' : 'Save settings'}</button
				>
				{#if form?.message}
					<p class="text-sm text-danger" role="alert">{form.message}</p>
				{:else if dirty}
					<p class="text-sm text-muted">You have unsaved changes.</p>
				{:else if saved}
					<p class="text-sm text-ok" role="status">All changes saved.</p>
				{/if}
			</div>
		</div>
	</div>
{/if}
