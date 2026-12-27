<script lang="ts">
	import type { Snippet } from 'svelte';
	import Icon from './Icon.svelte';

	// The small "‹ Name" link above a page title.
	let { href, class: cls = '', children }: { href: string; class?: string; children: Snippet } = $props();
</script>

<a
	{href}
	class="back-link {cls} inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-fg"
>
	<Icon name="chevron-left" size={16} />
	{@render children()}
</a>
