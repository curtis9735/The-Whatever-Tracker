<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';
	import { formatTimestamp } from '$lib/dates';
	import type { PageData } from './$types';
	import { localDate } from './helpers';

	/** Share with a link: people without an account, read-only. Its own forms, apart from the main one. */
	let { shareLink, message }: { shareLink: PageData['shareLink']; message?: string } = $props();

	// Kept here (not reloaded with the page) so turning it on or off never discards unsaved edits above.
	// It starts from the saved link and is replaced by each action's answer; the page remounts this card
	// when the saved data changes.
	let link = $state(untrack(() => shareLink));
	let linkBusy = $state(false);
	let copied = $state(false);
	let linkInput = $state<HTMLInputElement>();
	// What the Expires boxes show follows the link, and can be changed locally until the link changes
	let expiryChoice = $derived(link?.expiresAt ? 'custom' : 'none');
	let expiryDate = $derived(link?.expiresAt ? localDate(link.expiresAt) : '');
	const views = $derived(
		link
			? link.viewCount === 0
				? 'Not opened yet'
				: `${link.viewCount === 1 ? '1 view' : `${link.viewCount} views`}${link.lastViewedAt ? ` · last ${formatTimestamp(link.lastViewedAt)}` : ''}`
			: ''
	);
	async function copyLink() {
		if (!link) return;
		try {
			await navigator.clipboard.writeText(link.url);
		} catch {
			linkInput?.select();
			document.execCommand('copy');
		}
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}
	/** Runs a link action in place and takes the new state from its answer */
	const linkAction: import('@sveltejs/kit').SubmitFunction = ({ cancel, action }) => {
		if (
			action.search === '?/shareOn' &&
			link &&
			!confirm('Make a new link? The old one stops working for everyone who has it.')
		) {
			cancel();
			return;
		}
		if (
			action.search === '?/shareOff' &&
			!confirm('Turn the link off? Anyone using it will no longer see this list.')
		) {
			cancel();
			return;
		}
		linkBusy = true;
		return async ({ result, update }) => {
			if (result.type === 'success' && result.data && 'share' in result.data) {
				link = result.data.share as typeof link;
				copied = false;
			}
			await update({ reset: false, invalidateAll: false });
			linkBusy = false;
		};
	};
</script>

<div class="space-y-4 border-t border-border pt-5">
	<div>
		<h3 class="font-display text-lg font-bold">Share with a link</h3>
		<p class="mt-1 text-sm text-muted">
			Anyone with the link can see this list, its notes, places and prices, without an account. They can't
			change anything.
		</p>
	</div>
	{#if message}<p class="error-box" role="alert">{message}</p>{/if}
	{#if !link}
		<form method="POST" action="?/shareOn" use:enhance={linkAction}>
			<button class="btn btn-primary" disabled={linkBusy}>
				<Icon name="link" size={16} /> Create link
			</button>
		</form>
	{:else}
		{#if link.expired}
			<p class="error-box" role="alert">
				This link has expired and shows nothing. Set a new date below, or make a new link.
			</p>
		{/if}
		<div class="flex gap-2">
			<input
				class="input min-w-0 flex-1"
				readonly
				value={link.url}
				aria-label="Share link"
				bind:this={linkInput}
				onfocus={() => linkInput?.select()}
			/>
			<button type="button" class="btn" onclick={copyLink}>
				<Icon name={copied ? 'check' : 'link'} size={16} />
				{copied ? 'Copied' : 'Copy'}
			</button>
		</div>
		<p class="text-xs text-muted">
			{`Created ${formatTimestamp(link.createdAt)} · ${views}`}
		</p>

		<form
			method="POST"
			action="?/shareExpiry"
			class="flex flex-wrap items-end gap-2"
			use:enhance={linkAction}
		>
			<div>
				<label class="label" for="share-expiry">Expires</label>
				<select class="input w-auto" id="share-expiry" name="expiry" bind:value={expiryChoice}>
					<option value="none">Never</option>
					<option value="7">In 7 days</option>
					<option value="30">In 30 days</option>
					<option value="custom">On a date…</option>
				</select>
			</div>
			{#if expiryChoice === 'custom'}
				<div>
					<label class="label" for="share-expiry-date">Last day</label>
					<input
						class="input w-auto"
						id="share-expiry-date"
						name="expiry_date"
						type="date"
						min={localDate(Date.now())}
						bind:value={expiryDate}
					/>
				</div>
			{/if}
			<button class="btn" disabled={linkBusy}>Set expiry</button>
			{#if link.expiresAt && !link.expired}
				<span class="pb-2 text-sm text-muted"
					>{`Works until the end of ${formatTimestamp(link.expiresAt)}`}</span
				>
			{/if}
		</form>

		<div class="flex flex-wrap gap-2">
			<form method="POST" action="?/shareOn" use:enhance={linkAction}>
				<button class="btn" disabled={linkBusy}><Icon name="refresh" size={16} /> Make a new link</button>
			</form>
			<form method="POST" action="?/shareOff" use:enhance={linkAction}>
				<button class="btn btn-danger" disabled={linkBusy}>Turn off</button>
			</form>
		</div>
	{/if}
</div>
