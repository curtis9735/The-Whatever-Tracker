<script lang="ts">
	import { tick } from 'svelte';
	import { clampScore } from '$lib/plays';

	// − score +, and tapping the number lets it be typed
	let { value = $bindable(), label }: { value: number; label: string } = $props();

	let typing = $state(false);
	let text = $state('');
	let input = $state<HTMLInputElement>();

	async function startTyping() {
		text = value ? String(value) : '';
		typing = true;
		await tick();
		input?.focus();
	}
	function typed() {
		const n = Number(text);
		// An emptied box is 0; a lone "-" isn't a number yet
		if (Number.isFinite(n)) value = clampScore(n);
	}
	const flip = () => {
		text = text.startsWith('-') ? text.slice(1) : `-${text}`;
		typed();
	};
	const square = 'btn h-11 w-11 shrink-0 px-0 text-xl';
</script>

<div class="flex shrink-0 items-center gap-1">
	{#if typing}
		<!-- Phone number pads have no minus key; keeping focus on the input keeps the keyboard open -->
		<button
			type="button"
			class={square}
			aria-label="Make {label}'s score negative or positive"
			onmousedown={(e) => e.preventDefault()}
			onclick={flip}>±</button
		>
		<input
			bind:this={input}
			bind:value={text}
			class="input w-16 px-1 text-center"
			inputmode="numeric"
			aria-label="{label}'s score"
			oninput={typed}
			onblur={() => (typing = false)}
			onkeydown={(e) => e.key === 'Enter' && (typing = false)}
		/>
		<button type="button" class="{square} !text-sm" onclick={() => (typing = false)}>OK</button>
	{:else}
		<button
			type="button"
			class={square}
			aria-label="Take 1 from {label}"
			onclick={() => (value = clampScore(value - 1))}>−</button
		>
		<button
			type="button"
			class="h-11 min-w-14 rounded-xl px-1 text-center font-display text-4xl font-extrabold tabular-nums"
			aria-label="{label}: {value}. Type a score"
			onclick={startTyping}>{value}</button
		>
		<button
			type="button"
			class={square}
			aria-label="Add 1 to {label}"
			onclick={() => (value = clampScore(value + 1))}>+</button
		>
	{/if}
</div>
