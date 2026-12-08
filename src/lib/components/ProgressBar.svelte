<script lang="ts">
	// A thin accessible progress bar. `pct` sets the fill; `now`/`max` are what screen readers announce.
	let {
		pct,
		label,
		now,
		max = 100,
		valuetext,
		smooth = false,
		class: cls = ''
	}: {
		pct: number;
		label: string;
		now: number;
		max?: number;
		valuetext?: string;
		/** animate the fill slowly (for a live, ticking bar) */
		smooth?: boolean;
		class?: string;
	} = $props();
</script>

<div
	class="overflow-hidden rounded-full bg-surface-2 {cls}"
	role="progressbar"
	aria-label={label}
	aria-valuemin={0}
	aria-valuemax={max}
	aria-valuenow={now}
	aria-valuetext={valuetext}
>
	<div
		class="h-full rounded-full bg-accent transition-[width] {smooth ? 'duration-1000' : ''}"
		style="width: {pct}%"
	></div>
</div>
