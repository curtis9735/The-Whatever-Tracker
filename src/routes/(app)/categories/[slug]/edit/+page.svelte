<script lang="ts">
	import ListSettings from './ListSettings.svelte';

	let { data, form } = $props();

	// The server may store just what it already had (a name trimmed, a blank new status dropped), and
	// the form has to show that, so every save counts as a change
	let saves = $state(0);
</script>

<!-- The form starts from the saved data, so it is rebuilt after a save and when that data changes (moving
     to another list's settings, say). Not on a reload that brings the same data back, which would throw
     away unsaved edits. The share link is left out: its view count changes on its own. -->
{#key `${saves} ${JSON.stringify([data.category, data.fieldRows, data.people, data.concerts])}`}
	<ListSettings {data} {form} onsaved={() => saves++} />
{/key}
