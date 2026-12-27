<script lang="ts">
	import Icon from '$lib/components/Icon.svelte';
	import { canCountAsStarted, countsAsStarted } from '$lib/status';
	import type { StatusGroup } from '$lib/types';

	interface Status {
		key: string;
		label: string;
		group: StatusGroup;
		started?: boolean;
	}

	/** Lives inside the main settings form: the hidden statuses_json input submits with it */
	let { statuses = $bindable(), onchange }: { statuses: Status[]; onchange: () => void } = $props();

	const GROUPS: { value: StatusGroup; label: string }[] = [
		{ value: 'planned', label: 'Planned (wishlist, to-do)' },
		{ value: 'active', label: 'Active (in progress, owned)' },
		{ value: 'done', label: 'Done (finished, tried)' },
		{ value: 'dropped', label: 'Dropped' }
	];
</script>

<fieldset>
	<legend class="label">Statuses</legend>
	<p class="hint mb-3 mt-0">
		The group decides what a new log marks as done, and what shows in Up next: planned items, and active ones
		marked as started.
	</p>
	<div class="space-y-4 sm:space-y-2">
		{#each statuses as s, i (i)}
			<div>
				<div class="flex flex-wrap gap-2 sm:flex-nowrap">
					<input
						class="input min-w-0 flex-[1_1_8rem]"
						bind:value={s.label}
						aria-label="Status name"
						maxlength="60"
					/>
					<select
						class="input min-w-0 flex-[1_1_12rem] sm:w-auto sm:flex-none"
						bind:value={s.group}
						aria-label="Status group"
						onchange={() => {
							if (s.group !== 'active') delete s.started;
						}}
					>
						{#each GROUPS as g (g.value)}<option value={g.value}>{g.label}</option>{/each}
					</select>
					<button
						type="button"
						class="btn btn-ghost btn-icon"
						disabled={statuses.length <= 1}
						onclick={() => {
							statuses.splice(i, 1);
							onchange();
						}}
						aria-label="Remove status {s.label}"
					>
						<Icon name="x" size={18} />
					</button>
				</div>
				{#if canCountAsStarted(s)}
					<label class="mt-2 flex items-start gap-3 text-sm">
						<input
							type="checkbox"
							class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
							checked={countsAsStarted(s)}
							onchange={(e) => (s.started = e.currentTarget.checked)}
						/>
						<span class="text-muted">Started (show in Up next)</span>
					</label>
				{/if}
			</div>
		{/each}
	</div>
	<button
		type="button"
		class="btn btn-sm mt-2"
		onclick={() => {
			statuses.push({ key: '', label: '', group: 'active' });
			onchange();
		}}
	>
		<Icon name="plus" size={14} /> Add status
	</button>
	<!-- Only untouched new rows are left out: a saved status with its name cleared is refused, not deleted -->
	<input
		type="hidden"
		name="statuses_json"
		value={JSON.stringify(statuses.filter((s) => s.key || s.label.trim()))}
	/>
</fieldset>
