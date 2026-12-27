<script lang="ts">
	let {
		showUpNext = $bindable(),
		showInCalendar = $bindable(),
		plannedLabels,
		holdsReleases
	}: {
		showUpNext: boolean;
		showInCalendar: boolean;
		plannedLabels: string;
		holdsReleases: boolean;
	} = $props();
</script>

<section class="card space-y-4 p-4 sm:p-5">
	<h2 class="font-display text-xl font-bold">Where this list shows up</h2>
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
					? `items marked ${plannedLabels}`
					: 'items in a planned status'}. Turn it off to keep this list off the home page, say a long wish
				list. Its items are still in the list itself.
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
</section>
