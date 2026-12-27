<script lang="ts">
	import Icon from '$lib/components/Icon.svelte';

	let { slug }: { slug: string } = $props();
</script>

<section class="card space-y-3 p-4 sm:p-5">
	<h2 class="font-display text-xl font-bold">Tools</h2>
	<div class="flex flex-wrap items-center gap-3">
		<a class="btn" href="/c/{slug}/duplicates"><Icon name="search" size={16} /> Find duplicates</a>
		<a class="btn" href="/c/{slug}/import"><Icon name="upload" size={16} /> Import a spreadsheet</a>
	</div>
	<p class="text-sm text-muted">
		Find duplicates merges items added twice, keeping the logs, photos and ratings of both. Import adds items
		from a spreadsheet.
	</p>
</section>
