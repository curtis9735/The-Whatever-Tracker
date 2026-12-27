<script lang="ts">
	import type { Snippet } from 'svelte';

	let { title, subtitle, children }: { title: string; subtitle?: string; children: Snippet } = $props();
</script>

<main class="flex min-h-dvh items-center justify-center px-4 py-10">
	<div class="w-full max-w-sm">
		<div class="mb-8 text-center">
			<!-- The app mark (the same drawing as static/favicon.svg) -->
			<svg class="mx-auto mb-4 h-16 w-16" viewBox="0 0 64 64" aria-hidden="true">
				<rect width="64" height="64" rx="15" fill="#15171c" />
				<rect x="12" y="12" width="18" height="18" rx="5" fill="#3d4fd8" />
				<rect x="34" y="12" width="18" height="18" rx="5" fill="#f2b22c" />
				<rect x="12" y="34" width="18" height="18" rx="5" fill="#cc2a68" />
				<rect x="34" y="34" width="18" height="18" rx="5" fill="#14795a" />
			</svg>
			<h1 class="text-[1.75rem] leading-tight font-extrabold tracking-tight">{title}</h1>
			{#if subtitle}<p class="mt-1 text-sm text-muted">{subtitle}</p>{/if}
		</div>
		<div class="card p-5 sm:p-6">
			{@render children()}
		</div>
		<p class="mt-6 text-center text-xs text-muted">The Whatever Tracker</p>
	</div>
</main>
