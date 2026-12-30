<script lang="ts">
	import { enhance } from '$app/forms';
	import { imageSrc, type LogPhoto } from '$lib/images';
	import type { ActionData } from './$types';

	// The photos on one log. The list's owner can make one the item's cover
	let {
		images,
		canCover,
		form,
		onopenimage
	}: {
		images: LogPhoto[];
		canCover: boolean;
		form: ActionData;
		onopenimage: (src: string | null) => void;
	} = $props();

	let busy = $state(false);
</script>

{#if images.length}
	<div class="mt-3 flex flex-wrap gap-2">
		{#each images as img (img.id)}
			{@const last = form?.coverImageId === img.id}
			<div class={canCover ? 'w-28' : ''}>
				<button
					type="button"
					class="block overflow-hidden rounded-[10px] bg-surface-2 {canCover ? 'h-28 w-28' : 'h-20 w-20'}"
					aria-label="View photo"
					onclick={() => onopenimage(imageSrc(img, 'full'))}
				>
					<img src={imageSrc(img)} alt="" loading="lazy" class="h-full w-full object-cover" />
				</button>
				{#if canCover}
					<form
						method="POST"
						action="?/coverFromLog"
						use:enhance={() => {
							busy = true;
							return async ({ update }) => {
								await update();
								busy = false;
							};
						}}
					>
						<input type="hidden" name="imageId" value={img.id} />
						<button class="btn btn-ghost btn-sm mt-1 min-h-11 w-full px-1" disabled={busy}
							>Use as cover</button
						>
					</form>
					<div role="status">
						{#if last && !form?.coverError}<p class="text-center text-xs text-muted">Cover changed</p>{/if}
					</div>
					{#if last && form?.coverError}<p class="error-box mt-1" role="alert">{form.coverError}</p>{/if}
				{/if}
			</div>
		{/each}
	</div>
{/if}
