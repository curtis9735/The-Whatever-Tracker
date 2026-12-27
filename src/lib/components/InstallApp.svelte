<script lang="ts">
	import { onMount } from 'svelte';
	import Icon from '$lib/components/Icon.svelte';

	/** Chrome/Edge/Android hand over an install prompt we can show from a button */
	type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

	let installed = $state(false);
	let prompt = $state<InstallPrompt | null>(null);
	let ios = $state(false);
	let ready = $state(false);

	onMount(() => {
		installed =
			matchMedia('(display-mode: standalone)').matches ||
			(navigator as Navigator & { standalone?: boolean }).standalone === true;
		ios =
			/iphone|ipad|ipod/i.test(navigator.userAgent) ||
			(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
		ready = true;
		const onPrompt = (e: Event) => {
			e.preventDefault();
			prompt = e as InstallPrompt;
		};
		const onInstalled = () => {
			installed = true;
			prompt = null;
		};
		addEventListener('beforeinstallprompt', onPrompt);
		addEventListener('appinstalled', onInstalled);
		return () => {
			removeEventListener('beforeinstallprompt', onPrompt);
			removeEventListener('appinstalled', onInstalled);
		};
	});

	async function install() {
		if (!prompt) return;
		await prompt.prompt();
		const { outcome } = await prompt.userChoice;
		if (outcome === 'accepted') installed = true;
		prompt = null;
	}
</script>

{#if ready && !installed}
	<div class="space-y-3">
		<h2 class="section-title px-1">This device</h2>
		<section class="card p-4 sm:p-5">
			<h3 class="font-display mb-1 font-bold">Install on your phone</h3>
			<p class="mb-3 text-sm text-muted">
				Add the tracker to your home screen. It opens full screen like an app, without the browser bars.
			</p>
			{#if prompt}
				<button class="btn btn-primary" onclick={install}
					><Icon name="download" size={16} /> Install app</button
				>
			{:else if ios}
				<ol class="list-decimal space-y-1 pl-5 text-sm">
					<li>Open this page in Safari.</li>
					<li>Tap the Share button (the square with an arrow pointing up).</li>
					<li>
						Choose <span class="font-medium">Add to Home Screen</span>, then
						<span class="font-medium">Add</span>.
					</li>
				</ol>
			{:else}
				<p class="text-sm">
					On Android, open the browser's <span class="font-medium">⋮</span> menu and choose
					<span class="font-medium">Install app</span> or <span class="font-medium">Add to Home screen</span>.
				</p>
			{/if}
		</section>
	</div>
{/if}
