<script lang="ts">
	import BackLink from './BackLink.svelte';

	let {
		title,
		back,
		subtitle
	}: {
		title: string;
		back?: { href: string; label: string };
		subtitle?: string;
	} = $props();
</script>

<header>
	{#if back}
		<BackLink href={back.href}>{back.label}</BackLink>
	{/if}
	<div class="flex flex-wrap items-center justify-between gap-3 {back ? 'mt-1' : ''}">
		<h1 class="min-w-0 text-[1.75rem] leading-tight font-extrabold tracking-tight break-words">{title}</h1>
	</div>
	{#if subtitle}<p class="mt-1 text-sm text-muted">{subtitle}</p>{/if}
</header>
