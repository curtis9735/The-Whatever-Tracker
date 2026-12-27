<script lang="ts">
	import { onMount } from 'svelte';
	import LogFields from '$lib/components/LogFields.svelte';
	import Stamp from '$lib/components/Stamp.svelte';
	import {
		entryFromForm,
		newEntryId,
		searchCatalog,
		todayLocal,
		type CatalogItem,
		type CatalogList,
		type QueuedLog
	} from '$lib/offline/helpers';
	import {
		discardLog,
		offlineUi,
		queueLog,
		refreshWaiting,
		sendWaiting,
		setOfflineUser,
		watchConnection
	} from '$lib/offline/runtime.svelte';
	import { getCatalog, getCatalogMeta, listQueue, storageAvailable } from '$lib/offline/store';

	// This page is built ahead of time and is the same for everyone: everything it shows comes from this
	// phone's own storage (the list titles copied while online, and the logs waiting to be sent).

	let items = $state<CatalogItem[]>([]);
	let lists = $state<CatalogList[]>([]);
	let userId = $state<number | null>(null);
	let loaded = $state(false);
	let queue = $state<QueuedLog[]>([]);
	/** Where the person was going when the connection dropped */
	let from = $state('/');

	let query = $state('');
	let picked = $state<{ item: CatalogItem } | { title: string } | null>(null);
	let listId = $state<number | null>(null);
	let saved = $state(false);
	let problem = $state('');
	let formKey = $state(0);

	// The built page always starts as "offline"; the phone's real state is known once it is running
	let mounted = $state(false);
	const online = $derived(mounted && offlineUi.online);

	const today = todayLocal();
	const hits = $derived(searchCatalog(items, query));
	const typed = $derived(query.trim());
	const addable = $derived(lists.filter((l) => l.canAdd));
	const touched = $derived(!!typed || picked !== null);

	async function reload() {
		if (!storageAvailable()) return;
		try {
			const meta = await getCatalogMeta();
			userId = meta?.userId ?? null;
			setOfflineUser(userId);
			lists = meta?.lists ?? [];
			items = await getCatalog();
			queue = (await listQueue()).filter((e) => userId === null || e.userId === userId);
			await refreshWaiting();
		} catch {
			/* storage unavailable: the page just stays empty */
		}
		loaded = true;
	}

	function goBack() {
		window.location.assign(from);
	}

	onMount(() => {
		mounted = true;
		const p = new URLSearchParams(location.search).get('from');
		if (p && p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/offline')) from = p;
		void reload();
		return watchConnection(async () => {
			await sendWaiting();
			await reload();
			// Back online with nothing half-typed: carry on where the person was going. Not past a warning,
			// which leaving the page would throw away
			if (!touched && !offlineUi.waiting && offlineUi.notice?.tone !== 'warn') goBack();
		});
	});

	function choose(item: CatalogItem) {
		picked = { item };
		saved = false;
		problem = '';
	}

	function chooseNew() {
		picked = { title: typed };
		listId = addable.length === 1 ? addable[0].id : null;
		saved = false;
		problem = '';
	}

	function cancel() {
		picked = null;
		problem = '';
	}

	async function save(e: SubmitEvent) {
		e.preventDefault();
		if (!picked || userId === null) return;
		const fields = entryFromForm(new FormData(e.currentTarget as HTMLFormElement), today);
		const target =
			'item' in picked
				? { itemId: picked.item.id, label: picked.item.title, listName: picked.item.listName }
				: {
						newItem: { title: picked.title, categoryId: listId! },
						label: picked.title,
						listName: lists.find((l) => l.id === listId)?.name ?? null
					};
		try {
			await queueLog({ id: newEntryId(), userId, createdAt: Date.now(), ...target, ...fields });
		} catch {
			problem = "This phone couldn't keep the log. Try again, or add it once you're back online.";
			return;
		}
		picked = null;
		query = '';
		saved = true;
		formKey++;
		await reload();
		// Online after all (the server was just down): send it now
		void sendWaiting().then(reload);
	}

	async function remove(id: string) {
		await discardLog(id);
		await reload();
	}
</script>

<svelte:head>
	<title>Offline · The Whatever Tracker</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="mx-auto max-w-xl px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-16">
	<div class="bg-surface mb-6 flex items-center gap-3 rounded-[18px] px-4 py-3 text-sm" role="status">
		<p class="min-w-0 flex-1">
			<span class="font-display block font-bold">{online ? "Can't reach the tracker" : "You're offline"}</span
			>
			{online
				? 'The server is not answering. You can still log things here.'
				: 'You can still log things here. They are sent when you are back online.'}
		</p>
		<button type="button" class="btn btn-sm shrink-0" onclick={goBack}>Try again</button>
	</div>

	<h1 class="mb-1 text-[1.75rem] leading-tight font-extrabold tracking-tight">Log something</h1>

	{#if loaded && userId === null}
		<p class="card mt-4 p-4 text-sm text-muted">
			Nothing is saved on this phone to search yet. Open the tracker once while you are online and signed in,
			and your lists will be here next time.
		</p>
	{:else if loaded}
		{#if saved}
			<p class="ok-box mt-3" role="status">Saved on this phone. It'll be sent when you're back online.</p>
		{/if}

		{#if !picked}
			<label class="label mt-4" for="find">Find it in your lists</label>
			<input
				class="input"
				id="find"
				type="search"
				placeholder="Title or list name"
				autocomplete="off"
				bind:value={query}
				oninput={() => (saved = false)}
			/>

			{#if typed}
				<ul class="card mt-3 divide-y divide-border overflow-hidden">
					{#each hits as item (item.id)}
						<li>
							<button
								type="button"
								class="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-surface-2"
								onclick={() => choose(item)}
							>
								<span class="min-w-0 truncate font-medium">{item.title}</span>
								<span class="shrink-0 text-xs text-muted">{item.listName}</span>
							</button>
						</li>
					{/each}
					{#if addable.length}
						<li>
							<button
								type="button"
								class="hover:bg-surface-2 w-full px-4 py-3 text-left font-bold"
								onclick={chooseNew}
							>
								Something new: {typed}
							</button>
						</li>
					{/if}
				</ul>
				{#if !hits.length && !addable.length}
					<p class="mt-3 text-sm text-muted">Nothing matches.</p>
				{/if}
			{/if}
		{:else}
			{#key formKey}
				<form class="card mt-4 space-y-4 p-4" onsubmit={save}>
					<div>
						<p class="text-xs text-muted">{'item' in picked ? picked.item.listName : 'Something new'}</p>
						<p class="font-display text-lg font-bold break-words">
							{'item' in picked ? picked.item.title : picked.title}
						</p>
					</div>
					{#if 'title' in picked}
						<div>
							<label class="label" for="which-list">Which list does it go in?</label>
							<select class="input" id="which-list" bind:value={listId} required>
								<option value={null} disabled>Pick a list</option>
								{#each addable as l (l.id)}
									<option value={l.id}>{l.name}</option>
								{/each}
							</select>
							<p class="mt-1 text-xs text-muted">It is added to the list when the log is sent.</p>
						</div>
					{/if}
					{#if problem}<p class="error-box" role="alert">{problem}</p>{/if}
					<LogFields logFields={[]} dateDefault={today} />
					<div class="flex gap-2">
						<button class="btn btn-primary">Save log</button>
						<button type="button" class="btn" onclick={cancel}>Cancel</button>
					</div>
				</form>
			{/key}
		{/if}
	{/if}

	{#if queue.length}
		<h2 class="section-title mt-8 mb-2">Waiting to send ({queue.length})</h2>
		<ul class="card divide-y divide-border overflow-hidden">
			{#each queue as q (q.id)}
				<li class="flex items-center gap-3 px-4 py-3">
					<div class="min-w-0 flex-1">
						<p class="truncate font-medium">
							{q.label}{#if q.newItem}{' '}<span class="badge">new</span>{/if}
						</p>
						<p class="text-muted mt-0.5 flex flex-wrap items-center gap-x-2 text-xs">
							<Stamp date={q.date} />
							{#if q.listName || q.rating}
								<span>{[q.listName, q.rating ? `${q.rating}/10` : null].filter(Boolean).join(' · ')}</span>
							{/if}
						</p>
					</div>
					<button type="button" class="btn btn-sm btn-ghost" onclick={() => remove(q.id)}>Remove</button>
				</li>
			{/each}
		</ul>
	{/if}

	{#if offlineUi.notice}
		<p
			class="mt-4 text-sm break-words {offlineUi.notice.tone === 'ok' ? 'ok-box' : 'error-box'}"
			role="status"
		>
			{offlineUi.notice.text}
			{#if offlineUi.notice.signIn}{' '}<button type="button" class="font-medium underline" onclick={goBack}>
					Sign in
				</button>{/if}
		</p>
	{/if}

	{#if online}
		<div class="mt-8">
			<button type="button" class="btn btn-primary" onclick={goBack}>Open the tracker</button>
		</div>
	{/if}
</div>
