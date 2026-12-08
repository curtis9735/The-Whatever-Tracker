<script lang="ts">
	import ListSettings from './ListSettings.svelte';

	let { data, form } = $props();
</script>

<!-- The form starts from the saved data, so it is rebuilt whenever that changes: after a save, or when
     moving from one list's settings to another's -->
{#key [data.category, data.fieldRows, data.people, data.concerts, data.shareLink]}
	<ListSettings {data} {form} />
{/key}
