<script lang="ts">
	import { page } from '$app/state';
</script>

<svelte:head><title>{page.status} · The Whatever Tracker</title></svelte:head>

<main class="flex min-h-dvh flex-col items-center justify-center gap-3 px-4 text-center">
	<p class="font-display text-8xl leading-none font-extrabold tabular-nums" aria-hidden="true">
		{page.status}
	</p>
	<h1 class="font-display text-2xl font-extrabold">
		{page.status === 404 ? 'Not found' : 'Something went wrong'}
	</h1>
	<p class="max-w-md text-sm break-words text-muted">{page.error?.message}</p>
	<a href="/" class="btn btn-primary mt-2">Go home</a>
</main>
