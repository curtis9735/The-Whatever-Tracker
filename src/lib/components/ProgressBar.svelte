<script lang="ts">
	// A solid accessible progress bar. `pct` sets the fill; `now`/`max` are what screen readers announce.
	// The fill takes the list color (--cat) where one is set; --bar-fill and --bar-track override both.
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
	class="overflow-hidden rounded-full bg-[var(--bar-track,var(--surface-2))] {cls}"
	role="progressbar"
	aria-label={label}
	aria-valuemin={0}
	aria-valuemax={max}
	aria-valuenow={now}
	aria-valuetext={valuetext}
>
	<div
		class="h-full rounded-full bg-[var(--bar-fill,var(--cat,var(--accent)))] transition-[width] {smooth
			? 'duration-1000'
			: ''}"
		style="width: {pct}%"
	></div>
</div>
