<script lang="ts">
	import BackLink from '$lib/components/BackLink.svelte';
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import IconPicker from '$lib/components/IconPicker.svelte';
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

	let { data, form } = $props();
	const c = $derived(data.category);
	/** Someone the list is shared with: they only get their own choices for it */
	const member = $derived(c.access !== 'owner');

	// Everything on this page is one form with one Save button. Statuses, sources and fields are
	// kept here until then, and reset whenever the saved data changes.
	// svelte-ignore state_referenced_locally
	let statuses = $state(data.category.statuses.map((s) => ({ ...s })));
	// The name as typed, so the icon picker can suggest matching icons
	// svelte-ignore state_referenced_locally
	let nameDraft = $state(data.category.name);
	// Ticked sources (search kinds and logging extras share the providerKinds field)
	// svelte-ignore state_referenced_locally
	let picked = $state<string[]>([...data.category.providerKinds]);
	// svelte-ignore state_referenced_locally
	let fields = $state<FieldDraft[]>(draftsFrom(data.fieldRows));
	// Bound, not plain checked={…}: a plain attribute is re-applied whenever anything else on the
	// page changes (adding a field, say), which would quietly undo the user's click
	// svelte-ignore state_referenced_locally
	let color = $state(data.category.color);
	// svelte-ignore state_referenced_locally
	let showUpNext = $state(data.category.showUpNext);
	// svelte-ignore state_referenced_locally
	let showInCalendar = $state(data.category.showInCalendar);
	// svelte-ignore state_referenced_locally
	let compareEnabled = $state(data.category.compareEnabled);
	// svelte-ignore state_referenced_locally
	let defaultView = $state<ListView>(
		usableView(
			data.category.defaultView,
			data.concerts,
			data.category.sharedWith > 0 && data.category.compareEnabled
		)
	);
	// svelte-ignore state_referenced_locally
	let shareRoles = $state<Record<number, string>>(rolesFrom(data.people));
	/** The list holds shows, movies or games, so its releases can go in the Calendar */
	const holdsReleases = $derived(picked.some((k) => RELEASE_KINDS.includes(k)));
	$effect(() => {
		statuses = data.category.statuses.map((s) => ({ ...s }));
		nameDraft = data.category.name;
		picked = [...data.category.providerKinds];
		fields = draftsFrom(data.fieldRows);
		color = data.category.color;
		showUpNext = data.category.showUpNext;
		showInCalendar = data.category.showInCalendar;
		compareEnabled = data.category.compareEnabled;
		defaultView = usableView(
			data.category.defaultView,
			data.concerts,
			data.category.sharedWith > 0 && data.category.compareEnabled
		);
		shareRoles = rolesFrom(data.people);
	});

	const plannedLabels = $derived(plannedLabelsFor(statuses));
	let justAdded = $state('');
	const saved = $derived(page.url.searchParams.get('saved') === '1');

	// --- Unsaved changes ------------------------------------------------------------------
	let formEl = $state<HTMLFormElement>();
	let baseline = '';
	let dirty = $state(false);
	let saving = $state(false);
	const snapshot = () =>
		formEl ? JSON.stringify([...new FormData(formEl)].map(([k, v]) => [k, String(v)])) : '';

	/** Compares the form with what was last saved (after the DOM has caught up). */
	async function changed() {
		await tick();
		dirty = snapshot() !== baseline;
	}
	$effect(() => {
		void data.category;
		void data.fieldRows;
		void data.people;
		tick().then(() => {
			baseline = snapshot();
			dirty = false;
			justAdded = '';
		});
	});

	beforeNavigate((nav) => {
		if (!dirty || saving) return;
		if (nav.willUnload)
			nav.cancel(); // the browser asks "Leave site?"
		else if (!confirm('You have unsaved changes. Leave without saving them?')) nav.cancel();
	});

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
			<BackLink href="/c/{c.slug}" class="mb-3"
				>{c.icon}
				{c.name}</BackLink
			>
			<h1 class="text-2xl font-semibold tracking-tight">List settings</h1>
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
			oninput={changed}
			onchange={changed}
			use:enhance={() => {
				saving = true;
				return async ({ update }) => {
					await update({ reset: false });
					saving = false;
					changed();
				};
			}}
		>
			<section class="card space-y-5 p-4 sm:p-5">
				<h2 class="font-semibold">Basics</h2>
				<div class="flex gap-3">
					<div class="w-20" onclick={changed} role="presentation">
						<label class="label" for="icon">Icon</label>
						{#key c.id}
							<IconPicker name="icon" value={c.icon} hint={nameDraft} />
						{/key}
					</div>
					<div class="flex-1">
						<label class="label" for="name">Name</label>
						<input class="input" id="name" name="name" bind:value={nameDraft} required maxlength="60" />
					</div>
				</div>

				<fieldset>
					<legend class="label">Color</legend>
					<div class="flex flex-wrap gap-2">
						{#each data.colors as [name, hex] (name)}
							<label class="cursor-pointer">
								<input type="radio" name="color" value={name} bind:group={color} class="peer sr-only" />
								<span
									class="block h-8 w-8 rounded-full ring-offset-2 ring-offset-surface peer-checked:ring-2 peer-checked:ring-fg peer-focus-visible:ring-2 peer-focus-visible:ring-accent"
									style="background: {hex}"
									title={name}
								></span>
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
			<div class="card flex flex-wrap items-center gap-3 p-3 shadow-lg">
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
