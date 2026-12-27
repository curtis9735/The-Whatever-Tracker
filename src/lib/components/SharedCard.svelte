<script lang="ts">
	import Icon from './Icon.svelte';
	import ListIcon from './ListIcon.svelte';
	import ScoreBlock from './ScoreBlock.svelte';

	let {
		href,
		icon,
		item
	}: {
		href: string;
		icon: string;
		item: {
			title: string;
			subtitle: string | null;
			statusLabel: string | null;
			rating: number | null;
			favorite: boolean;
			extra: string;
			cover: string | null;
		};
	} = $props();

	let broken = $state(false);
</script>

<!-- The list's color (--cat) comes from the page around the card -->
<a {href} class="group block min-w-0">
	<div
		class="relative mb-2 flex aspect-[3/4] items-center justify-center overflow-hidden rounded-2xl {item.cover &&
		!broken
			? 'bg-surface-2'
			: 'cat-fill'}"
	>
		{#if item.cover && !broken}
			<img
				src={item.cover}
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
		<!-- A white block with dark text, readable on any cover -->
		<span class="absolute bottom-2.5 left-2.5 flex" style="--cat: #ffffff; --cat-ink: #15171c">
			<ScoreBlock value={item.rating} />
		</span>
	</div>
	<p class="line-clamp-2 text-sm leading-snug font-bold break-words">{item.title}</p>
	<p class="truncate text-xs text-muted">
		{[item.statusLabel, item.extra || item.subtitle].filter(Boolean).join(' · ')}
	</p>
</a>
