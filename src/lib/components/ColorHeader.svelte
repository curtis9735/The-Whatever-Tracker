<script lang="ts">
	import type { Snippet } from 'svelte';
	import { categoryVars } from '$lib/kinds';

	// The solid block of the list's color at the top of its list and item pages. It joins the top bar, so it
	// has to be the first thing on the page. `color` is the list's color name.
	let { color, class: cls = '', children }: { color: string; class?: string; children: Snippet } = $props();
</script>

<div class="color-header on-cat cat-fill {cls}" style={categoryVars(color)}>
	{@render children()}
</div>
