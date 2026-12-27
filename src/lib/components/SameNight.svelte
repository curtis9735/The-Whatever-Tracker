<script lang="ts">
	import { untrack } from 'svelte';
	import { NIGHT_MAX_ADD, type NightAct, type NightAdded, type NightLookup } from '$lib/same-night';

	let {
		logId,
		auto = false,
		onadded
	}: {
		/** One of the viewer's own shows */
		logId: number;
		/** Right after saving: look by itself, and stay out of the way unless someone turns up */
		auto?: boolean;
		onadded?: (result: NightAdded) => void;
	} = $props();

	let phase = $state<'idle' | 'looking' | 'card' | 'none' | 'error' | 'done'>('idle');
	let message = $state('');
	let acts = $state<NightAct[]>([]);
	let canEdit = $state(true);
	let capped = $state(false);
	let ticked = $state<string[]>([]);
	let saving = $state(false);
	let saveError = $state('');
	let result = $state<NightAdded | null>(null);
	/** Bumped when the log changes, so late answers are ignored */
	let run = 0;
	// The effect below must only rerun for another log, not when the page's data is reloaded
	const id = $derived(logId);
	let controller: AbortController | null = null;

	const REASONS = {
		off: 'Setlist lookups aren’t on for this list.',
		'no-venue': 'Add the venue and city to this show to see who else played.',
		ambiguous: 'More than one place has that name. Add the city to this show and try again.'
	};

	$effect(() => {
		void id;
		untrack(() => {
			phase = 'idle';
			saving = false;
			if (auto) look();
		});
		return () => {
			run++;
			controller?.abort();
		};
	});

	async function answer<T>(res: Response): Promise<T> {
		const data = await res.json().catch(() => null);
		if (!res.ok || !data) throw new Error(data?.message || 'Something went wrong. Try again.');
		return data as T;
	}

	async function look() {
		const mine = ++run;
		controller?.abort();
		controller = new AbortController();
		phase = 'looking';
		try {
			const data = await answer<NightLookup>(
				await fetch(`/api/same-night?log=${logId}`, { signal: controller.signal })
			);
			if (mine !== run) return;
			acts = data.acts;
			canEdit = data.canEdit;
			capped = data.capped;
			ticked = [];
			saveError = '';
			if (data.status !== 'ok') {
				message = REASONS[data.status];
				phase = 'error';
			} else if (acts.length) phase = 'card';
			else {
				message = data.saved
					? 'You already have every other act listed for that night.'
					: 'No one else is listed for that night yet. Fans often add openers a few days later.';
				phase = 'none';
			}
		} catch (e) {
			if (mine !== run) return;
			message = e instanceof TypeError ? 'Couldn’t connect. Try again.' : (e as Error).message;
			phase = 'error';
		}
	}

	async function add() {
		const mine = run;
		saving = true;
		saveError = '';
		try {
			const data = await answer<NightAdded>(
				await fetch('/api/same-night', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ log: logId, ids: ticked })
				})
			);
			if (mine !== run) return;
			if (!data.added.length && data.failed.length) {
				saveError = data.failed[0].message;
			} else {
				result = data;
				phase = 'done';
				onadded?.(data);
			}
		} catch (e) {
			if (mine !== run) return;
			saveError = e instanceof TypeError ? 'Couldn’t connect. Try again.' : (e as Error).message;
		} finally {
			if (mine === run) saving = false;
		}
	}

	const shows = (n: number) => (n === 1 ? '1 show' : `${n} shows`);
</script>

{#if phase === 'card'}
	<section class="card min-w-0 p-4" aria-label="Who else did you see?">
		<h3 class="font-display text-lg font-bold">Who else did you see?</h3>
		<p class="hint">Also played here that night, from setlist.fm</p>
		<ul class="mt-2 max-h-80 divide-y-2 divide-bg overflow-y-auto overscroll-contain">
			{#each acts as act (act.id)}
				{@const locked = !canEdit && !act.inList}
				<li>
					<label class="flex min-h-11 items-center gap-3 py-2 {locked ? 'opacity-60' : 'cursor-pointer'}">
						<input
							type="checkbox"
							class="size-5 shrink-0 accent-(--accent)"
							value={act.id}
							bind:group={ticked}
							disabled={saving || locked || (ticked.length >= NIGHT_MAX_ADD && !ticked.includes(act.id))}
						/>
						<span class="min-w-0 flex-1 text-sm break-words">
							<span class="font-medium">{act.name}</span>
							<span class="block text-xs text-muted">
								{act.songs
									? act.songs === 1
										? '1 song'
										: `${act.songs} songs`
									: 'No setlist yet'}{act.inList ? ' · already in your list' : ''}
							</span>
						</span>
					</label>
				</li>
			{/each}
		</ul>
		{#if !canEdit && acts.some((a) => !a.inList)}
			<p class="hint">Only people who can edit this list can add new artists</p>
		{/if}
		{#if capped}<p class="hint">It was a long bill, so some acts may be missing.</p>{/if}
		{#if saveError}<p class="error-box mt-2" role="alert">{saveError}</p>{/if}
		<div class="mt-3 flex flex-wrap gap-2">
			<button type="button" class="btn btn-primary" onclick={add} disabled={saving || !ticked.length}>
				{saving ? 'Adding…' : ticked.length ? `Add ${shows(ticked.length)}` : 'Add shows'}
			</button>
			<button type="button" class="btn btn-ghost" onclick={() => (phase = 'idle')} disabled={saving}>
				Not now
			</button>
		</div>
	</section>
{:else if phase === 'done' && result}
	<div class="card min-w-0 p-4 text-sm" role="status">
		<p class="font-medium">
			{result.added.length
				? `Added ${shows(result.added.length)}. Rate them whenever you like.`
				: 'Those shows are already saved.'}
		</p>
		{#if result.added.length}
			<ul class="mt-1 flex flex-wrap gap-x-4">
				{#each result.added as a (a.itemId)}
					<li class="min-w-0">
						<a class="flex min-h-11 items-center break-all underline" href="/items/{a.itemId}">
							{a.name}
						</a>
					</li>
				{/each}
			</ul>
		{/if}
		{#if result.failed.length}
			<p class="error-box mt-2">
				Couldn’t add {result.failed.map((f) => f.name).join(', ')}. {result.failed[0].message}
			</p>
		{/if}
	</div>
{:else if !auto}
	<div>
		{#if phase === 'looking'}
			<p class="text-sm text-muted" role="status">Checking setlist.fm…</p>
		{:else if phase === 'none'}
			<p class="text-sm text-muted" role="status">{message}</p>
		{:else}
			{#if phase === 'error'}<p class="error-box mb-2" role="alert">{message}</p>{/if}
			<button type="button" class="btn min-h-11" onclick={look}>Who else played?</button>
		{/if}
	</div>
{/if}
