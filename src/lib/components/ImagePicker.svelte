<script module lang="ts">
	const MB = 1024 * 1024;
	// Under the server's 25 MB per request (BODY_SIZE_LIMIT), leaving room for the rest of the form
	const MAX_PHOTOS_MB = 24;

	/** What to say when the photos chosen in one form are too big to send together, else null */
	export function photoSizeProblem(bytes: number) {
		if (bytes <= MAX_PHOTOS_MB * MB) return null;
		return `These photos come to ${Math.ceil(bytes / MB)} MB. The most you can send at once is ${MAX_PHOTOS_MB} MB, so pick fewer and add the rest afterwards.`;
	}
</script>

<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import Icon from './Icon.svelte';

	let {
		prefix = 'img_',
		label = 'Photos',
		defaultUrl = ''
	}: { prefix?: string; label?: string; defaultUrl?: string } = $props();

	let previews = $state<{ key: string; url: string }[]>([]);
	let cameraInput: HTMLInputElement;
	let galleryInput: HTMLInputElement;
	let showUrl = $state(untrack(() => !!defaultUrl));
	// Every photo chosen in the surrounding form, which may have more than one picker
	let formBytes = $state(0);
	const tooBig = $derived(photoSizeProblem(formBytes));

	function refresh() {
		for (const p of previews) URL.revokeObjectURL(p.url);
		const files = [...(cameraInput?.files ?? []), ...(galleryInput?.files ?? [])];
		previews = files.map((f, i) => ({ key: `${i}-${f.name}`, url: URL.createObjectURL(f) }));
	}

	function clearFiles() {
		if (cameraInput) cameraInput.value = '';
		if (galleryInput) galleryInput.value = '';
		// As if picked: refreshes the previews, and every picker in the form measures again
		galleryInput.dispatchEvent(new Event('change', { bubbles: true }));
	}

	// After a successful save the form is reset (use:enhance does that): the chosen files are gone,
	// so the previews and the link box go too, or it looks as if nothing was uploaded
	$effect(() => {
		const form = galleryInput?.form;
		if (!form) return;
		const onReset = () =>
			setTimeout(() => {
				refresh();
				showUrl = !!defaultUrl;
			});
		const measure = () =>
			setTimeout(() => {
				formBytes = [...form.querySelectorAll<HTMLInputElement>('input[type="file"]')]
					.flatMap((input) => [...(input.files ?? [])])
					.reduce((sum, file) => sum + file.size, 0);
			});
		form.addEventListener('reset', onReset);
		form.addEventListener('reset', measure);
		form.addEventListener('change', measure);
		measure();
		return () => {
			form.removeEventListener('reset', onReset);
			form.removeEventListener('reset', measure);
			form.removeEventListener('change', measure);
			// A picker that goes away takes its photos with it: tell the ones that stay
			setTimeout(() => form.dispatchEvent(new Event('change')));
		};
	});

	onDestroy(() => previews.forEach((p) => URL.revokeObjectURL(p.url)));
</script>

<div>
	<span class="label">{label}</span>
	<div class="flex flex-wrap gap-2">
		<label class="btn cursor-pointer">
			<Icon name="camera" size={18} /> Take photo
			<input
				bind:this={cameraInput}
				type="file"
				name="{prefix}files"
				accept="image/*"
				capture="environment"
				class="sr-only"
				onchange={refresh}
			/>
		</label>
		<label class="btn cursor-pointer">
			<Icon name="upload" size={18} /> Upload
			<input
				bind:this={galleryInput}
				type="file"
				name="{prefix}files"
				accept="image/*"
				multiple
				class="sr-only"
				onchange={refresh}
			/>
		</label>
		<button type="button" class="btn" onclick={() => (showUrl = !showUrl)} aria-expanded={showUrl}>
			<Icon name="link" size={18} /> From link
		</button>
	</div>

	{#if previews.length}
		<div class="mt-3 flex flex-wrap items-center gap-2">
			{#each previews as p (p.key)}
				<img src={p.url} alt="" class="h-20 w-20 rounded-lg border border-border object-cover" />
			{/each}
			<button type="button" class="btn btn-ghost btn-sm" onclick={clearFiles}>Remove</button>
		</div>
	{/if}

	{#if tooBig}
		<div class="relative mt-3">
			<p class="error-box" role="alert">{tooBig}</p>
			<!-- Invalid, so the form (use:enhance included) can't be sent. A checkbox, so the browser
			     focusing it scrolls here without opening the keyboard -->
			<input
				type="checkbox"
				class="pointer-events-none absolute bottom-0 left-4 h-px w-px opacity-0"
				tabindex="-1"
				aria-label="Too many photos"
				{@attach (node) => node.setCustomValidity(tooBig)}
			/>
		</div>
	{/if}

	{#if showUrl}
		<div class="mt-3 space-y-2">
			<input
				class="input"
				type="url"
				name="{prefix}url"
				inputmode="url"
				placeholder="https://example.com/photo.jpg"
				value={defaultUrl}
				aria-label="Image link"
			/>
			<label class="flex items-start gap-2 text-sm">
				<input type="checkbox" name="{prefix}link_only" class="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
				<span>
					Link only
					<span class="block text-xs text-muted">
						By default a copy is saved on your NAS so the picture never breaks. Tick this to just link to it.
					</span>
				</span>
			</label>
		</div>
	{/if}
</div>
