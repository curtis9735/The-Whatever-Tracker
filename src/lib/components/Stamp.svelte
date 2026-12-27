<script lang="ts">
	import { formatStampDate } from '$lib/dates';

	// The red rubber stamp. It always means "I did this", so it is only for the date of something logged,
	// never a release, air, calendar or added date.
	let { date, year = true, class: cls = '' }: { date: string; year?: boolean; class?: string } = $props();
</script>

<time class="stamp {cls}" datetime={date.slice(0, 10)}>{formatStampDate(date, year)}</time>
