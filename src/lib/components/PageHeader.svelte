<script lang="ts">
	import type { Snippet } from 'svelte';
	import Icon from './Icon.svelte';

	let {
		title,
		back,
		subtitle,
		actions
	}: {
		title: string;
		back?: { href: string; label: string };
		subtitle?: string;
		actions?: Snippet;
	} = $props();
</script>

<header>
	{#if back}
		<a href={back.href} class="inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
			<Icon name="chevron-left" size={16} />
			{back.label}
		</a>
	{/if}
	<div class="flex flex-wrap items-center justify-between gap-3 {back ? 'mt-1' : ''}">
		<h1 class="min-w-0 text-2xl font-semibold tracking-tight">{title}</h1>
		{#if actions}<div class="flex flex-wrap items-center gap-2">{@render actions()}</div>{/if}
	</div>
	{#if subtitle}<p class="mt-1 text-sm text-muted">{subtitle}</p>{/if}
</header>
