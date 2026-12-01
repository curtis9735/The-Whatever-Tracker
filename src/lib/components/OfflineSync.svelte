<script lang="ts">
	import { onMount } from 'svelte';
	import {
		offlineUi,
		refreshCatalog,
		refreshWaiting,
		sendWaiting,
		setOfflineUser,
		watchConnection
	} from '$lib/offline/runtime.svelte';

	let { userId, signature }: { userId: number; signature: string } = $props();

	// Sends waiting logs and refreshes the phone's copy of the lists: on load, when the phone comes back
	// online, and whenever the lists change (an item was added or removed)
	onMount(() => {
		setOfflineUser(userId);
		void refreshWaiting();
		void sendWaiting();
		return watchConnection(() => void refreshCatalog(userId, signature));
	});
	$effect(() => {
		setOfflineUser(userId);
		void refreshCatalog(userId, signature);
	});

	// A notice goes away by itself, unless it needs the person to do something
	$effect(() => {
		const n = offlineUi.notice;
		if (!n || n.signIn) return;
		const t = setTimeout(() => (offlineUi.notice = null), 9000);
		return () => clearTimeout(t);
	});
</script>

{#if offlineUi.notice}
	<div
		class="mb-4 flex items-start gap-3 {offlineUi.notice.tone === 'ok' ? 'ok-box' : 'error-box'}"
		role="status"
	>
		<p class="flex-1">
			{offlineUi.notice.text}{#if offlineUi.notice.signIn}{' '}<a class="font-medium underline" href="/login"
					>Sign in</a
				>{/if}
		</p>
		<button
			type="button"
			class="text-xs underline"
			onclick={() => (offlineUi.notice = null)}
			aria-label="Dismiss">Dismiss</button
		>
	</div>
{/if}
