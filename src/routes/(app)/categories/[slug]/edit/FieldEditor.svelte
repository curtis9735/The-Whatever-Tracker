<script lang="ts">
	import Icon from '$lib/components/Icon.svelte';
	import { FIELD_TYPES } from '$lib/fields';
	import type { FieldScope, FieldType } from '$lib/types';
	import { hasChoices, typeLabel, type FieldDraft } from './helpers';

	/** Lives inside the main settings form: the hidden fields_json input submits with it */
	let {
		fields = $bindable(),
		justAdded = $bindable(),
		dirty,
		onchange
	}: {
		fields: FieldDraft[];
		/** Label of the field just added: its details start open, with a reminder to Save */
		justAdded: string;
		dirty: boolean;
		onchange: () => void;
	} = $props();

	/** Swap with the nearest field of the same kind (item or log) above or below. */
	function moveField(f: FieldDraft, dir: -1 | 1) {
		const i = fields.indexOf(f);
		let j = i + dir;
		while (j >= 0 && j < fields.length && fields[j].scope !== f.scope) j += dir;
		if (j < 0 || j >= fields.length) return;
		[fields[i], fields[j]] = [fields[j], fields[i]];
		onchange();
	}

	let newCount = 0;
	let adding = $state({
		label: '',
		type: 'text' as FieldType,
		scope: 'item' as FieldScope,
		options: '',
		unit: '',
		showOnCard: false
	});
	let addError = $state('');

	function addField() {
		const label = adding.label.trim();
		addError = '';
		if (!label) {
			addError = 'Give the field a name.';
			return;
		}
		if (hasChoices(adding.type) && !adding.options.split(',').some((o) => o.trim())) {
			addError = 'List the choices, separated by commas.';
			return;
		}
		fields.push({ uid: `new${++newCount}`, id: null, removed: false, ...adding, label });
		justAdded = label;
		adding = { label: '', type: 'text', scope: adding.scope, options: '', unit: '', showOnCard: false };
		onchange();
	}

	/** Enter in an 'Add a field' box adds the field, rather than saving the whole page without it */
	function addOnEnter(e: KeyboardEvent) {
		if (e.key !== 'Enter') return;
		e.preventDefault();
		addField();
	}

	const fieldsJson = $derived(
		JSON.stringify(
			fields.map(({ id, scope, type, label, unit, options, showOnCard, removed }) => ({
				id,
				scope,
				type,
				label,
				unit,
				options,
				showOnCard,
				removed
			}))
		)
	);
</script>

<section class="card space-y-4 p-4 sm:p-5">
	<div>
		<h2 class="font-display text-xl font-bold">Fields</h2>
		<p class="text-sm text-muted">
			<strong>Item fields</strong> describe the thing (distillery, vintage). <strong>Log fields</strong> are filled
			in each time (tasting notes, who won).
		</p>
	</div>

	{#each ['item', 'log'] as const as scope (scope)}
		{@const list = fields.filter((f) => f.scope === scope)}
		<div>
			<h3 class="text-sm font-bold text-muted mb-2">{scope === 'item' ? 'Item fields' : 'Log fields'}</h3>
			{#if list.length === 0}
				<p class="text-sm text-muted">None yet.</p>
			{:else}
				<ul class="divide-y divide-border rounded-2xl bg-bg">
					{#each list as f, i (f.uid)}
						<li class="p-3">
							{#if f.removed}
								<div class="flex items-center gap-2 text-sm">
									<span class="min-w-0 flex-1 truncate text-muted line-through">{f.label}</span>
									<span class="text-xs text-danger">Removed when you save</span>
									<button
										type="button"
										class="btn btn-ghost btn-sm"
										onclick={() => {
											f.removed = false;
											onchange();
										}}>Undo</button
									>
								</div>
							{:else}
								<details open={f.id === null && f.label === justAdded}>
									<summary class="flex min-h-10 cursor-pointer list-none items-center gap-2">
										<span class="min-w-0 flex-1 truncate font-medium">{f.label || 'Untitled field'}</span>
										{#if f.id === null}<span class="badge">new</span>{/if}
										<span class="badge">{typeLabel(f.type)}</span>
										{#if f.showOnCard}<span class="badge">on card</span>{/if}
										<Icon name="chevron-down" size={16} class="text-muted" />
									</summary>
									<div class="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
										<div>
											<label class="label" for="fl-{f.uid}">Name</label>
											<input class="input" id="fl-{f.uid}" bind:value={f.label} maxlength="60" />
										</div>
										<div>
											<label class="label" for="fu-{f.uid}">Unit</label>
											<input
												class="input"
												id="fu-{f.uid}"
												bind:value={f.unit}
												maxlength="20"
												placeholder="%, yrs, min…"
											/>
										</div>
										{#if hasChoices(f.type)}
											<div class="sm:col-span-2">
												<label class="label" for="fo-{f.uid}">Choices</label>
												<textarea class="input" id="fo-{f.uid}" rows="2" bind:value={f.options}></textarea>
												<p class="hint">Separated by commas.</p>
											</div>
										{/if}
										<label class="flex items-center gap-2 text-sm sm:col-span-2">
											<input
												type="checkbox"
												bind:checked={f.showOnCard}
												class="h-4 w-4 accent-[var(--accent)]"
											/>
											Show on cards in the list view
										</label>
										<div class="flex flex-wrap gap-2 sm:col-span-2">
											<button
												type="button"
												class="btn btn-sm"
												disabled={i === 0}
												onclick={() => moveField(f, -1)}
											>
												Move up
											</button>
											<button
												type="button"
												class="btn btn-sm"
												disabled={i === list.length - 1}
												onclick={() => moveField(f, 1)}
											>
												Move down
											</button>
											<button
												type="button"
												class="btn btn-ghost btn-sm text-danger"
												onclick={() => {
													if (f.id === null) fields.splice(fields.indexOf(f), 1);
													else f.removed = true;
													onchange();
												}}
											>
												Remove
											</button>
										</div>
										{#if f.id !== null}
											<p class="text-xs text-muted sm:col-span-2">
												Removing a field keeps what's already been entered; adding it back with the same name
												brings it back.
											</p>
										{/if}
									</div>
								</details>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/each}

	<!-- Not submitted directly: "Add field" puts it in the list above, saved with everything else -->
	<div class="space-y-3 rounded-2xl bg-bg p-3">
		<h3 class="text-sm font-medium">Add a field</h3>
		<div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
			<input
				class="input sm:col-span-1"
				bind:value={adding.label}
				placeholder="Field name"
				maxlength="60"
				aria-label="New field name"
				onkeydown={addOnEnter}
			/>
			<select class="input" bind:value={adding.type} aria-label="New field type">
				{#each FIELD_TYPES as t (t.value)}<option value={t.value}>{t.label}</option>{/each}
			</select>
			<select class="input" bind:value={adding.scope} aria-label="New field applies to">
				<option value="item">Item field</option>
				<option value="log">Log field</option>
			</select>
		</div>
		{#if hasChoices(adding.type)}
			<input
				class="input"
				bind:value={adding.options}
				placeholder="Choices, separated by commas"
				aria-label="New field choices"
				onkeydown={addOnEnter}
			/>
		{/if}
		{#if adding.type === 'number'}
			<input
				class="input sm:w-40"
				bind:value={adding.unit}
				placeholder="Unit (optional)"
				aria-label="Unit"
				onkeydown={addOnEnter}
			/>
		{/if}
		<label class="flex items-center gap-2 text-sm">
			<input type="checkbox" bind:checked={adding.showOnCard} class="h-4 w-4 accent-[var(--accent)]" /> Show on
			cards
		</label>
		{#if addError}<p class="error-box" role="alert">{addError}</p>{/if}
		<div class="flex flex-wrap items-center gap-3">
			<button type="button" class="btn btn-sm" onclick={addField}>
				<Icon name="plus" size={14} /> Add field
			</button>
			{#if justAdded && dirty}
				<span class="text-sm text-muted">Added “{justAdded}”. Press Save settings to keep it.</span>
			{/if}
		</div>
	</div>
	<input type="hidden" name="fields_json" value={fieldsJson} />
</section>
