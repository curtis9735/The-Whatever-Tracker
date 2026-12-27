<script lang="ts">
	import { formatPoints, RATING_MAX, toDisplay } from '$lib/ratings';

	// A rating (stored 0 to 100) in a solid block of the list's color. Nothing when there is no rating.
	let {
		value,
		size = 'md',
		class: cls = ''
	}: { value: number | null | undefined; size?: 'sm' | 'md' | 'lg'; class?: string } = $props();

	const SIZES = {
		sm: 'h-9 min-w-11 px-1.5 text-base',
		md: 'h-11 min-w-12 px-2 text-lg',
		lg: 'h-16 min-w-20 px-3 text-3xl'
	};
	const points = $derived(toDisplay(value));
</script>

{#if points !== null}
	<span
		class="score {SIZES[size]} {cls}"
		role="img"
		aria-label="{formatPoints(points)} out of {RATING_MAX}"
		title="Rating"
	>
		{points.toFixed(1)}
	</span>
{/if}
