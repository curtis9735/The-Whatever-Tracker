<script lang="ts">
	import Cover from './Cover.svelte';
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
</script>

<!-- The list's color (--cat) comes from the page around the card -->
<a {href} class="group block min-w-0">
	<div
		class="relative mb-2 flex aspect-[3/4] items-center justify-center overflow-hidden rounded-2xl not-has-[img]:cat-fill has-[img]:bg-surface-2"
	>
		<Cover
			src={item.cover}
			loading="lazy"
			class="h-full w-full object-cover transition group-hover:scale-[1.02]"
		>
			<ListIcon {icon} size={56} />
		</Cover>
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
