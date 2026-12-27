<script lang="ts">
	import { progressLabel } from '$lib/episodes';
	import { formatFieldValue } from '$lib/fields';
	import { imageSrc, type ImageRef } from '$lib/images';
	import type { FieldDef, StatusDef } from '$lib/types';
	import Icon from './Icon.svelte';
	import ListIcon from './ListIcon.svelte';
	import ScoreBlock from './ScoreBlock.svelte';
	import Stamp from './Stamp.svelte';

	let {
		item,
		statuses,
		cardFields,
		icon,
		view = 'grid',
		selecting = false,
		selected = false,
		ontoggle
	}: {
		item: {
			id: number;
			title: string;
			subtitle: string | null;
			status: string | null;
			rating: number | null;
			favorite: boolean;
			custom: Record<string, unknown>;
			logCount: number;
			lastLoggedAt: string | null;
			image: ImageRef | null;
		};
		statuses: StatusDef[];
		cardFields: FieldDef[];
		icon: string;
		view?: 'grid' | 'list';
		/** Bulk edit: the card is a checkbox instead of a link */
		selecting?: boolean;
		selected?: boolean;
		ontoggle?: () => void;
	} = $props();

	const src = $derived(imageSrc(item.image));
	const statusLabel = $derived(statuses.find((s) => s.key === item.status)?.label ?? null);
	const extras = $derived.by(() => {
		const parts: string[] = [];
		const hasSeason = cardFields.some((f) => f.key === 'current_season');
		for (const f of cardFields) {
			// TV progress reads "S3 E5" rather than "3 · 5"
			if (f.key === 'current_episode' && hasSeason) continue;
			const v =
				f.key === 'current_season' ? progressLabel(item.custom) : formatFieldValue(f, item.custom[f.key]);
			if (v) parts.push(v);
		}
		return parts.join(' · ');
	});
	// The list row's muted line. Before the first log the status gets its own line, where the stamp would be.
	const details = $derived(
		[
			item.subtitle,
			extras,
			item.lastLoggedAt ? statusLabel : '',
			item.logCount ? `${item.logCount} ${item.logCount === 1 ? 'log' : 'logs'}` : ''
		]
			.filter(Boolean)
			.join(' · ')
	);
	let broken = $state(false);
</script>

{#if view === 'grid'}
	<svelte:element
		this={selecting ? 'label' : 'a'}
		href={selecting ? undefined : `/items/${item.id}`}
		class="group block min-w-0 {selecting ? 'cursor-pointer' : ''}"
	>
		{#if selecting}
			<input
				type="checkbox"
				class="peer sr-only"
				checked={selected}
				onchange={ontoggle}
				aria-label={item.title}
			/>
		{/if}
		<div
			class="relative mb-2 flex aspect-[3/4] items-center justify-center overflow-hidden rounded-2xl {src &&
			!broken
				? 'bg-surface-2'
				: 'cat-fill'} {selected ? 'ring-4 ring-accent ring-offset-2 ring-offset-bg' : ''} {selecting
				? 'group-has-[:focus-visible]:outline-2 group-has-[:focus-visible]:outline-offset-8 group-has-[:focus-visible]:outline-accent'
				: ''}"
		>
			{#if selecting}
				<span
					class="absolute top-2 left-2 z-10 flex h-6 w-6 items-center justify-center rounded-full border-2 {selected
						? 'border-accent bg-accent text-accent-fg'
						: 'border-white bg-black/40 text-transparent'}"
					aria-hidden="true"><Icon name="check" size={14} /></span
				>
			{/if}
			{#if src && !broken}
				<img
					{src}
					alt=""
					loading="lazy"
					class="h-full w-full object-cover transition group-hover:scale-[1.02]"
					onerror={() => (broken = true)}
				/>
			{:else}
				<ListIcon {icon} size={56} />
			{/if}
			{#if item.favorite}
				<span class="absolute top-2 right-2 rounded-full bg-black/55 p-1.5 text-white">
					<Icon name="heart" size={14} filled />
				</span>
			{/if}
			{#if item.rating !== null}
				<!-- A white block over the cover, whatever the list's color -->
				<span class="absolute bottom-2.5 left-2.5 flex" style="--cat: #ffffff; --cat-ink: #15171c">
					<ScoreBlock value={item.rating} />
				</span>
			{/if}
		</div>
		<p class="line-clamp-2 text-[15px] leading-snug font-bold [overflow-wrap:anywhere]">{item.title}</p>
		<p class="truncate text-[13px] text-muted">
			{[statusLabel, extras || item.subtitle].filter(Boolean).join(' · ')}
		</p>
	</svelte:element>
{:else}
	<svelte:element
		this={selecting ? 'label' : 'a'}
		href={selecting ? undefined : `/items/${item.id}`}
		class="flex items-center gap-3.5 py-2.5 {selecting
			? 'cursor-pointer px-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent'
			: ''} {selected ? 'bg-surface-2' : 'hover:bg-surface'}"
	>
		{#if selecting}
			<input
				type="checkbox"
				class="h-5 w-5 shrink-0 accent-[var(--accent)]"
				checked={selected}
				onchange={ontoggle}
				aria-label={item.title}
			/>
		{/if}
		<div
			class="flex h-[74px] w-[54px] shrink-0 items-center justify-center overflow-hidden rounded-[10px] {src &&
			!broken
				? 'bg-surface-2'
				: 'cat-fill'}"
		>
			{#if src && !broken}
				<img {src} alt="" loading="lazy" class="h-full w-full object-cover" onerror={() => (broken = true)} />
			{:else}
				<ListIcon {icon} size={24} />
			{/if}
		</div>
		<div class="min-w-0 flex-1">
			<p class="flex items-center gap-1.5 text-[17px] leading-snug font-bold">
				<span class="truncate">{item.title}</span>
				{#if item.favorite}<Icon name="heart" size={14} filled class="shrink-0" />{/if}
			</p>
			{#if details}<p class="line-clamp-2 text-sm text-muted">{details}</p>{/if}
			{#if item.lastLoggedAt}
				<Stamp date={item.lastLoggedAt} />
			{:else if statusLabel}
				<p class="truncate text-sm font-bold text-muted">{statusLabel}</p>
			{/if}
		</div>
		<span class="shrink-0"><ScoreBlock value={item.rating} /></span>
	</svelte:element>
{/if}
