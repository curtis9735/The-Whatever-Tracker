<script lang="ts">
	import { goto } from '$app/navigation';
	import Icon from '$lib/components/Icon.svelte';
	import ScoreBlock from '$lib/components/ScoreBlock.svelte';
	import {
		gapOf,
		everyoneWants,
		isBigGap,
		type CompareEntry,
		type CompareFilter,
		type CompareItem,
		type ComparePerson,
		type CompareSummary
	} from '$lib/compare';
	import { formatPoints, toDisplay } from '$lib/ratings';
	import type { StatusDef } from '$lib/types';

	let {
		people,
		items,
		filter,
		sort,
		counts,
		summary,
		statuses,
		hrefFor,
		filtered
	}: {
		people: ComparePerson[];
		items: CompareItem[];
		filter: CompareFilter;
		sort: string;
		counts: Record<CompareFilter, number>;
		summary: CompareSummary;
		statuses: StatusDef[];
		/** The list page's URL with these params changed (null clears one) */
		hrefFor: (changes: Record<string, string | null>) => string;
		/** The list page's own search or tag filter is on */
		filtered: boolean;
	} = $props();

	const chips: { value: CompareFilter; label: string }[] = [
		{ value: 'all', label: 'All' },
		{ value: 'want', label: 'Everyone wants this' },
		{ value: 'mine', label: "Only I've tried" },
		{ value: 'theirs', label: 'Only others have tried' },
		{ value: 'disagree', label: 'We disagree' }
	];

	const nameOf = (p: ComparePerson) => (p.you ? 'You' : p.name);
	const statusLabel = (key: string | null) =>
		key ? (statuses.find((s) => s.key === key)?.label ?? key) : null;
	const points = (e: CompareEntry) => toDisplay(e.rating);
	const gapText = (g: number) => `${formatPoints(g)} ${g === 1 ? 'point' : 'points'} apart`;

	type Part = { text: string; sealed?: boolean };

	/** The phone card's line: "You 9 · Sam 5", or what they all want, or where they each are */
	function cardLine(item: CompareItem): Part[] {
		const rated = people.flatMap((p, i): Part[] => {
			const e = item.entries[i];
			if (e.sealed) return [{ text: nameOf(p), sealed: true }];
			const n = points(e);
			return n === null ? [] : [{ text: `${nameOf(p)} ${formatPoints(n)}` }];
		});
		if (rated.length) return rated;
		if (everyoneWants(item, statuses)) return [{ text: 'Everyone wants this' }];
		const where = people.flatMap((p, i): Part[] => {
			const label = statusLabel(item.entries[i].status);
			return label ? [{ text: `${nameOf(p)}: ${label}` }] : [];
		});
		return where.length ? where : [{ text: 'Nobody has tracked this' }];
	}

	/** "You 7 avg" etc. */
	const average = (a: CompareSummary['averages'][number]) =>
		a.average !== null
			? `${formatPoints(a.average)} on average`
			: a.sealed
				? 'ratings sealed'
				: 'no ratings yet';
	function percent(pr: CompareSummary['pairs'][number]) {
		const who = `${nameOf(pr.a)} and ${nameOf(pr.b)}`;
		if (pr.percent === null) {
			return pr.sealed
				? `${who}: not enough open ratings to compare yet.`
				: `${who} haven't rated any of the same items yet.`;
		}
		const of = pr.sealed ? 'the shared ratings you can see' : 'shared ratings';
		return `${who} agree within 1 point on ${pr.percent}% of ${of}.`;
	}
</script>

<div class="scroll-strip mb-3 flex gap-2 md:flex-wrap">
	{#each chips as c (c.value)}
		<a
			href={hrefFor({ show: c.value === 'all' ? null : c.value })}
			class="chip"
			class:chip-active={filter === c.value}
			aria-current={filter === c.value ? 'true' : undefined}
		>
			{c.label}
			<span class="tabular-nums {filter === c.value ? '' : 'text-muted'}">{counts[c.value]}</span>
		</a>
	{/each}
</div>

<div class="mb-4 flex items-center gap-2">
	<select
		aria-label="Sort by"
		class="input min-h-9 w-auto rounded-[14px] py-0 text-xs md:min-h-8"
		onchange={(e) =>
			goto(hrefFor({ sort: e.currentTarget.value === 'title' ? null : e.currentTarget.value }), {
				replaceState: true,
				keepFocus: true
			})}
	>
		<option value="title" selected={sort === 'title'}>Title A–Z</option>
		<option value="gap" selected={sort === 'gap'}>Biggest gap</option>
		{#each people as p (p.id)}
			<option value={`person:${p.id}`} selected={sort === `person:${p.id}`}>
				{p.you ? 'Your rating' : `${p.name}'s rating`}
			</option>
		{/each}
	</select>
</div>

{#if items.length === 0}
	<div class="card p-8 text-center text-sm text-muted">
		{filter !== 'all' || filtered ? 'Nothing matches these filters.' : 'Nothing in this list yet.'}
		{#if filter !== 'all'}
			<div class="mt-3"><a class="btn btn-sm" href={hrefFor({ show: null })}>Show everything</a></div>
		{/if}
	</div>
{:else}
	<!-- Desktop: a table. The wrapper scrolls on its own if there are very many people -->
	<div class="hidden overflow-x-auto md:block">
		<table class="w-full text-sm">
			<thead>
				<tr class="border-b border-border text-left text-sm text-muted">
					<th scope="col" class="px-3 py-2 font-medium">Title</th>
					{#each people as p (p.id)}
						<th scope="col" class="px-3 py-2 font-medium">{nameOf(p)}</th>
					{/each}
					<th scope="col" class="px-3 py-2 font-medium">Gap</th>
				</tr>
			</thead>
			<tbody class="divide-y divide-border">
				{#each items as item (item.id)}
					{@const gap = gapOf(item)}
					<tr class="hover:bg-surface">
						<td class="max-w-xs p-0">
							<a href="/items/{item.id}?history=everyone" class="block truncate px-3 py-3 font-bold"
								>{item.title}</a
							>
						</td>
						{#each item.entries as e, i (people[i].id)}
							{@const n = points(e)}
							{@const label = statusLabel(e.status)}
							<td class="p-0">
								<a href="/items/{item.id}?history=everyone" class="block px-3 py-2" tabindex="-1">
									{#if e.sealed}
										<span class="inline-flex text-muted">
											<Icon name="lock" size={16} /><span class="sr-only">Sealed</span>
										</span>
									{:else if !e.status && n === null}
										<span class="text-muted">—</span>
									{:else}
										{#if e.rating === null}
											<span class="block font-semibold">—</span>
										{:else}
											<span class="flex"><ScoreBlock value={e.rating} size="sm" /></span>
										{/if}
										{#if label}<span class="block text-xs text-muted">{label}</span>{/if}
									{/if}
								</a>
							</td>
						{/each}
						<td class="p-0">
							<a href="/items/{item.id}?history=everyone" class="block px-3 py-2" tabindex="-1">
								{#if gap === null}
									<span class="text-muted">—</span>
								{:else}
									<span
										class="inline-block rounded-lg px-2 py-0.5 font-bold tabular-nums {isBigGap(gap)
											? 'bg-warn/15 text-warn'
											: ''}">{formatPoints(gap)}</span
									>
								{/if}
							</a>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>

	<!-- Phones: a card per item, so nothing needs to scroll sideways -->
	<ul class="space-y-2 md:hidden">
		{#each items as item (item.id)}
			{@const gap = gapOf(item)}
			<li>
				<a href="/items/{item.id}?history=everyone" class="card block p-3.5 hover:bg-surface-2">
					<div class="flex items-start gap-2">
						<span class="min-w-0 flex-1 font-bold [overflow-wrap:anywhere]">{item.title}</span>
						{#if gap !== null && isBigGap(gap)}
							<span class="shrink-0 rounded-lg bg-warn/15 px-2 py-0.5 text-xs font-bold text-warn"
								>{gapText(gap)}</span
							>
						{/if}
					</div>
					<p class="mt-1 text-sm text-muted">
						{#each cardLine(item) as part, i (i)}
							{#if i}{' · '}{/if}{part.text}{#if part.sealed}{' '}<Icon
									name="lock"
									size={12}
									class="inline"
								/><span class="sr-only">Sealed</span>{/if}
						{/each}
					</p>
				</a>
			</li>
		{/each}
	</ul>
{/if}

<section class="mt-6 space-y-1 text-sm text-muted" aria-label="Summary">
	<p>
		{summary.averages.map((a) => `${nameOf(a)}: ${average(a)}`).join(' · ')}
	</p>
	{#each summary.pairs as pr (`${pr.a.id}-${pr.b.id}`)}
		<p>{percent(pr)}</p>
	{/each}
</section>
