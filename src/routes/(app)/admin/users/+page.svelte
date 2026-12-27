<script lang="ts">
	import { enhance } from '$app/forms';
	import PageHeader from '$lib/components/PageHeader.svelte';

	let { data, form } = $props();
</script>

<svelte:head><title>Household · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-3xl space-y-6">
	<PageHeader
		title="Household"
		back={{ href: '/settings', label: 'Settings' }}
		subtitle="Everyone gets their own lists, ratings and photos. Nobody sees anyone else's lists unless they're shared with them."
	/>

	{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}
	{#if form?.created}<p class="ok-box" role="status">Created {form.created}. They can sign in now.</p>{/if}
	{#if form?.deleted}<p class="ok-box" role="status">Deleted {form.deleted}.</p>{/if}
	{#if form?.reset}<p class="ok-box" role="status">Password reset.</p>{/if}

	<ul class="card divide-y divide-border">
		{#each data.users as u (u.id)}
			<li class="p-4">
				<div class="flex flex-wrap items-center gap-2">
					<span class="font-display font-bold">{u.displayName}</span>
					<span class="text-sm text-muted">@{u.username}</span>
					{#if u.isAdmin}<span class="badge">admin</span>{/if}
					{#if u.id === data.user.id}<span class="badge">you</span>{/if}
					<span class="ml-auto text-xs text-muted">{`${u.items} ${u.items === 1 ? 'item' : 'items'}`}</span>
				</div>
				<details class="mt-2">
					<summary class="cursor-pointer text-sm underline">Manage</summary>
					<div class="mt-3 space-y-3">
						<form
							method="POST"
							action="?/reset"
							use:enhance={({ cancel }) => {
								if (!confirm(`Reset the password for ${u.displayName}? They'll be signed out everywhere.`))
									cancel();
							}}
							class="flex flex-wrap gap-2"
						>
							<input type="hidden" name="id" value={u.id} />
							<input
								class="input min-w-0 flex-1"
								type="password"
								name="password"
								placeholder="New password"
								minlength="12"
								autocomplete="new-password"
								required
								aria-label="New password for {u.username}"
							/>
							<button class="btn">Reset password</button>
						</form>
						<form
							method="POST"
							action="?/toggleAdmin"
							use:enhance={({ cancel }) => {
								if (u.isAdmin && !confirm(`Remove admin access from ${u.displayName}?`)) cancel();
							}}
						>
							<input type="hidden" name="id" value={u.id} />
							<button class="btn btn-sm">{u.isAdmin ? 'Remove admin' : 'Make admin'}</button>
						</form>
						{#if u.id !== data.user.id}
							<form method="POST" action="?/delete" use:enhance class="flex flex-wrap gap-2">
								<input type="hidden" name="id" value={u.id} />
								<input
									class="input min-w-0 flex-1"
									name="confirm"
									placeholder="Type {u.username} to delete"
									aria-label="Confirm deleting {u.username}"
								/>
								<button class="btn btn-danger">Delete account</button>
							</form>
							{#if u.sharedLists}
								<p class="hint">
									Their lists go with it, including {u.sharedLists === 1 ? 'one' : u.sharedLists} shared with others.
								</p>
							{/if}
						{/if}
					</div>
				</details>
			</li>
		{/each}
	</ul>

	<section class="space-y-3">
		<h2 class="section-title px-1">Add someone</h2>
		<form
			method="POST"
			action="?/create"
			use:enhance
			class="card grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 sm:p-5"
		>
			<div>
				<label class="label" for="nu-username">Username</label>
				<input
					class="input"
					id="nu-username"
					name="username"
					autocapitalize="none"
					spellcheck="false"
					required
					value={form?.username ?? ''}
				/>
			</div>
			<div>
				<label class="label" for="nu-display">Display name</label>
				<input class="input" id="nu-display" name="displayName" value={form?.displayName ?? ''} />
			</div>
			<div>
				<label class="label" for="nu-password">Starting password</label>
				<input
					class="input"
					id="nu-password"
					name="password"
					type="password"
					minlength="12"
					autocomplete="new-password"
					required
				/>
			</div>
			<label class="flex items-end gap-2 pb-3 text-sm">
				<input type="checkbox" name="isAdmin" class="h-4 w-4 accent-[var(--accent)]" /> Admin (can manage accounts)
			</label>
			<div class="sm:col-span-2"><button class="btn btn-primary">Add person</button></div>
		</form>
	</section>
</div>
