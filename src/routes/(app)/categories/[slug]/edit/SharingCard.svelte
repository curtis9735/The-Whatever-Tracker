<script lang="ts">
	import type { PageData } from './$types';
	import ShareLinkCard from './ShareLinkCard.svelte';

	/** People first (their selects submit with the main form via form="list-settings-form"), then the link */
	let {
		people,
		shareRoles = $bindable(),
		sharedWith,
		sealedScores = $bindable(),
		isAdmin,
		shareLink,
		shareMessage,
		onchange
	}: {
		people: PageData['people'];
		shareRoles: Record<number, string>;
		sharedWith: number;
		sealedScores: boolean;
		isAdmin: boolean;
		shareLink: PageData['shareLink'];
		shareMessage?: string;
		onchange: () => void;
	} = $props();
</script>

<section class="card space-y-5 p-4 sm:p-5">
	<div class="space-y-4">
		<div>
			<h2 class="font-display text-xl font-bold">Sharing</h2>
			<p class="mt-1 text-sm text-muted">
				People you share with see this list's items, fields and photos. Each keeps their own status,
				favorites, logs (with their ratings) and episodes.
			</p>
		</div>
		{#if people.length}
			<ul class="divide-y divide-border rounded-2xl bg-bg">
				{#each people as p (p.id)}
					<li class="flex items-center gap-3 p-3">
						<label class="min-w-0 flex-1" for="share-{p.id}">
							<span class="block truncate text-sm font-medium">{p.displayName}</span>
							<span class="block truncate text-xs text-muted">@{p.username}</span>
						</label>
						<select
							class="input w-auto"
							id="share-{p.id}"
							name="share_{p.id}"
							form="list-settings-form"
							bind:value={shareRoles[p.id]}
							onchange={() => onchange()}
						>
							<option value="none">Not shared</option>
							<option value="view">Can view</option>
							<option value="edit">Can edit</option>
						</select>
					</li>
				{/each}
			</ul>
			<p class="hint">
				Can edit: add, change and remove items. Can view: see the list and keep their own progress.
			</p>
			{#if sharedWith > 0}
				<input type="hidden" name="sealed_setting" value="1" form="list-settings-form" />
				<label class="flex min-h-11 items-start gap-3 text-sm">
					<input
						type="checkbox"
						name="sealedScores"
						form="list-settings-form"
						bind:checked={sealedScores}
						onchange={() => onchange()}
						class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
					/>
					<span>
						<span class="font-medium">Sealed scores</span>
						<span class="block text-xs text-muted">
							Other people's ratings and notes stay hidden from each person until they've rated it too.
						</span>
					</span>
				</label>
			{/if}
		{:else}
			<p class="text-sm text-muted">
				Nobody else has an account here yet.
				{#if isAdmin}
					Add people under <a class="font-medium underline" href="/admin/users">Household accounts</a>.
				{:else}
					Ask whoever runs this tracker to add an account for them.
				{/if}
			</p>
		{/if}
	</div>
	<ShareLinkCard {shareLink} message={shareMessage} />
</section>
