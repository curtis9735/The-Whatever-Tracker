<script lang="ts">
	import { sharedPeople } from './helpers';

	let {
		name,
		itemCount,
		sharedWith,
		message
	}: { name: string; itemCount: number; sharedWith: number; message?: string } = $props();
</script>

<section class="card border-danger/40 p-4 sm:p-5">
	<h2 class="font-semibold text-danger">Delete this list</h2>
	<p class="mb-3 text-sm text-muted">
		Deletes {name} and its {itemCount}
		{itemCount === 1 ? 'item' : 'items'}, logs and photos.
		{#if sharedWith > 0}
			{sharedPeople(sharedWith)} it's shared with {sharedWith === 1 ? 'loses' : 'lose'} it too.
		{/if}
		This cannot be undone.
	</p>
	{#if message}<p class="error-box mb-3" role="alert">{message}</p>{/if}
	<form method="POST" action="?/delete" class="flex flex-wrap gap-2">
		<input
			class="input min-w-0 flex-1"
			name="confirm"
			placeholder="Type {name} to confirm"
			aria-label="Confirm list name"
		/>
		<button class="btn btn-danger">Delete list</button>
	</form>
</section>
