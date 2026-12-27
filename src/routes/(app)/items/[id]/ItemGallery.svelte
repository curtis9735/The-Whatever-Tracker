<script lang="ts">
	import { enhance } from '$app/forms';
	import { imageSrc } from '$lib/images';
	import Icon from '$lib/components/Icon.svelte';
	import ImagePicker from '$lib/components/ImagePicker.svelte';
	import type { ActionData, PageData } from './$types';

	let {
		images,
		cover,
		canEdit,
		form,
		onopen
	}: {
		images: PageData['images'];
		cover: PageData['cover'];
		canEdit: boolean;
		form: ActionData;
		onopen: (src: string | null) => void;
	} = $props();

	let busy = $state(false);
</script>

<section class="card p-4">
	<h2 class="mb-3 font-display text-lg font-bold">Photos</h2>
	{#if images.length}
		<div class="mb-4 grid grid-cols-3 gap-2 sm:grid-cols-4">
			{#each images as img (img.id)}
				<div class="group relative">
					<button
						type="button"
						class="block aspect-square w-full overflow-hidden rounded-[10px] bg-surface-2"
						onclick={() => onopen(imageSrc(img, 'full'))}
					>
						<img src={imageSrc(img)} alt="" loading="lazy" class="h-full w-full object-cover" />
					</button>
					{#if canEdit}
						<div class="mt-1 flex gap-1">
							{#if cover?.id !== img.id}
								<form method="POST" action="?/cover" use:enhance>
									<input type="hidden" name="imageId" value={img.id} />
									<button class="btn btn-ghost btn-sm px-2" title="Use as cover">Cover</button>
								</form>
							{:else}
								<span class="badge">Cover</span>
							{/if}
							<form
								method="POST"
								action="?/deleteImage"
								use:enhance={({ cancel }) => {
									if (!confirm('Delete this photo?')) cancel();
								}}
							>
								<input type="hidden" name="imageId" value={img.id} />
								<button class="btn btn-ghost btn-sm px-2 text-danger" aria-label="Delete photo"
									><Icon name="trash" size={14} /></button
								>
							</form>
						</div>
					{/if}
				</div>
			{/each}
		</div>
	{:else if !canEdit}
		<p class="text-sm text-muted">No photos yet.</p>
	{/if}
	{#if canEdit}
		<form
			method="POST"
			action="?/addImages"
			enctype="multipart/form-data"
			class="space-y-3"
			use:enhance={() => {
				busy = true;
				return async ({ update }) => {
					await update();
					busy = false;
				};
			}}
		>
			{#if form?.imageError}<p class="error-box" role="alert">{form.imageError}</p>{/if}
			<ImagePicker prefix="img_" label="Add photos" />
			<button class="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Uploading…' : 'Save photos'}</button>
		</form>
	{/if}
</section>
