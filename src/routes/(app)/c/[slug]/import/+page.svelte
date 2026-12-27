<script lang="ts">
	import BackLink from '$lib/components/BackLink.svelte';
	import ColorHeader from '$lib/components/ColorHeader.svelte';
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { FIELD_TYPES } from '$lib/fields';
	import {
		buildRows,
		countRows,
		detectHeaderRow,
		distinctStatusCells,
		guessMapping,
		guessRatingMax,
		guessStatus,
		guessStatusMap,
		isSkipped,
		parseRatingCell,
		planNewFields,
		validateMapping,
		withNewFields,
		NEW_FIELD_TYPES,
		type BuiltRow,
		type ImportMapping
	} from '$lib/import/sheet';
	import { parseGrid, toTable } from '$lib/import/table';

	let { data, form } = $props();
	const ctx = $derived(data.ctx);
	const cat = $derived(data.category);
	// Only the user's own lists take a spreadsheet, not ones shared with them
	const ownLists = $derived(data.categories.filter((c) => c.access === 'owner'));

	let text = $state('');
	/** Does the first row hold column names? Worked out when the data arrives; the user can change it */
	let headerRow = $state(true);
	/** Cells the user changed: "row:column" -> new text (row -1 is the column names) */
	let edits = $state<Record<string, string>>({});
	let editing = $state<{ r: number; j: number } | null>(null);
	let mapping = $state<ImportMapping | null>(null);
	/** Rows the user ticked or unticked by hand; the rest follow the defaults */
	let overrides = $state<Record<number, boolean>>({});
	let showAll = $state(false);
	let busy = $state(false);
	let fileError = $state('');

	const grid = $derived(parseGrid(text));
	const baseTable = $derived(toTable(grid, headerRow));
	const editCount = $derived(Object.keys(edits).length);
	/** What gets imported: the pasted table with the user's changes on top */
	const table = $derived.by(() => {
		if (!editCount) return baseTable;
		const headers = [...baseTable.headers];
		const rows = baseTable.rows.slice();
		const copied = new Set<number>();
		for (const [key, v] of Object.entries(edits)) {
			const [r, j] = key.split(':').map(Number);
			if (r === -1) headers[j] = v || `Column ${j + 1}`;
			else if (rows[r]) {
				if (!copied.has(r)) {
					rows[r] = [...rows[r]];
					copied.add(r);
				}
				rows[r][j] = v;
			}
		}
		return { ...baseTable, headers, rows };
	});
	const hasData = $derived(table.headers.length > 0 && table.rows.length > 0);
	const newFields = $derived(mapping ? planNewFields(table, mapping, ctx) : []);
	const resolved = $derived(mapping ? withNewFields(mapping, ctx, newFields) : null);
	const rows = $derived(resolved ? buildRows(table, resolved.mapping, resolved.ctx) : []);
	const problem = $derived(mapping ? validateMapping(mapping, table, ctx) : null);

	const leftOut = (r: BuiltRow) => isSkipped(r, overrides[r.index]);
	const skippedList = $derived(rows.filter(leftOut).map((r) => r.index));
	const counts = $derived(countRows(rows, new Set(skippedList)));
	const issueCount = $derived(rows.reduce((n, r) => n + (leftOut(r) ? 0 : r.issues.length), 0));
	const visible = $derived(showAll ? rows : rows.slice(0, 100));

	const col = (j: number) => table.rows.map((r) => r[j] ?? '');
	const statusCol = $derived(mapping ? mapping.targets.indexOf('basic:status') : -1);
	const ratingCol = $derived(mapping ? mapping.targets.indexOf('basic:rating') : -1);
	const statusCells = $derived(statusCol === -1 ? [] : distinctStatusCells(col(statusCol)));
	const guessedMax = $derived(ratingCol === -1 ? 5 : guessRatingMax(col(ratingCol)));
	const hasDateCol = $derived(!!mapping?.targets.includes('log:date'));

	/** Start over with a table: nothing edited, columns guessed again */
	function load(g: string[][], header: boolean) {
		headerRow = header;
		edits = {};
		editing = null;
		overrides = {};
		showAll = false;
		const t = toTable(g, header);
		mapping = t.headers.length && t.rows.length ? guessMapping(t, ctx) : null;
	}

	function setText(v: string) {
		text = v;
		const g = parseGrid(v);
		load(g, detectHeaderRow(g, ctx));
	}

	function setHeaderRow(v: boolean) {
		load(grid, v);
	}

	// --- Editing cells ---
	const focusSelect = (node: HTMLInputElement) => {
		node.focus();
		node.select();
	};

	function commit(r: number, j: number, value: string) {
		const key = `${r}:${j}`;
		const v = value.trim();
		const original = r === -1 ? baseTable.headers[j] : baseTable.rows[r][j];
		if (v === original) delete edits[key];
		else edits[key] = v;
		if (mapping && r !== -1 && j === statusCol) {
			// A new value in the status column needs a meaning too
			for (const k of distinctStatusCells(col(j))) {
				if (!(k in mapping.statusMap)) mapping.statusMap[k] = guessStatus(k, ctx.statuses);
			}
		}
	}

	function onCellKey(e: KeyboardEvent, r: number, j: number) {
		if (e.isComposing) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			editing = null; // the typing is thrown away
			return;
		}
		if (e.key !== 'Enter' && e.key !== 'Tab') return;
		e.preventDefault();
		const last = visible.length - 1;
		const first = headerRow ? -1 : 0;
		const n = table.headers.length;
		let next: { r: number; j: number } | null;
		if (e.key === 'Enter')
			next = e.shiftKey ? (r > first ? { r: r - 1, j } : null) : r < last ? { r: r + 1, j } : null;
		else if (e.shiftKey) next = j > 0 ? { r, j: j - 1 } : r > first ? { r: r - 1, j: n - 1 } : null;
		else next = j < n - 1 ? { r, j: j + 1 } : r < last ? { r: r + 1, j: 0 } : null;
		editing = next;
		commit(r, j, (e.currentTarget as HTMLInputElement).value);
	}

	function onCellBlur(e: FocusEvent, r: number, j: number) {
		// Moving to another cell already saved this one
		if (editing?.r !== r || editing.j !== j) return;
		editing = null;
		commit(r, j, (e.currentTarget as HTMLInputElement).value);
	}

	async function onFile(e: Event) {
		fileError = '';
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		if (!file) return;
		if (file.size > 8 * 1024 * 1024) {
			fileError = 'That file is larger than 8 MB.';
			return;
		}
		setText(await file.text());
	}

	function setTarget(j: number, value: string) {
		if (!mapping) return;
		const before = mapping.targets[j];
		mapping.targets[j] = value;
		if (value === 'basic:status' || before === 'basic:status') {
			const s = mapping.targets.indexOf('basic:status');
			mapping.statusMap = s === -1 ? {} : guessStatusMap(col(s), ctx.statuses);
		}
		if (value === 'basic:rating') {
			mapping.ratingNotes = col(j).some((v) => (parseRatingCell(v)?.rest ?? '') !== '');
		}
	}

	/** Each destination can be used once (new fields and "skip" any number of times) */
	const taken = (target: string, j: number) =>
		!!mapping && mapping.targets.some((t, k) => k !== j && t === target);

	const typeLabel = (t: string) => FIELD_TYPES.find((x) => x.value === t)?.label ?? t;
	const BASICS = [
		['basic:name', 'Name'],
		['basic:subtitle', 'Subtitle'],
		['basic:description', 'Description (shared text)'],
		['basic:notes', 'Notes (saved on a log)'],
		['basic:barcode', 'Barcode'],
		['basic:status', 'Status'],
		['basic:rating', 'Rating (saved on a log)'],
		['basic:tags', 'Tags'],
		['basic:image', 'Photo link']
	];
</script>

<svelte:head><title>Import into {cat.name} · The Whatever Tracker</title></svelte:head>

{#snippet headerToggle()}
	<label class="flex items-center gap-2 text-sm">
		<input
			type="checkbox"
			class="h-4 w-4 accent-[var(--accent)]"
			checked={headerRow}
			onchange={(e) => setHeaderRow((e.currentTarget as HTMLInputElement).checked)}
		/>
		First row has column names
	</label>
{/snippet}

<!-- A cell that reads like text and turns into an input when tapped or focused -->
{#snippet editable(r: number, j: number, raw: string, shown: string, cls: string, title: string)}
	{#if editing && editing.r === r && editing.j === j}
		<input
			use:focusSelect
			class="cell-input {cls}"
			value={raw}
			aria-label={r === -1 ? 'Column name' : `Row ${r + 1}, ${table.headers[j]}`}
			onkeydown={(e) => onCellKey(e, r, j)}
			onblur={(e) => onCellBlur(e, r, j)}
		/>
	{:else}
		<button type="button" class="cell-btn {cls}" {title} onclick={() => (editing = { r, j })}>
			{shown || '\u00a0'}
		</button>
	{/if}
{/snippet}

<!-- Outside the spaced column below, so nothing overrides the margin that joins it to the top bar -->
<ColorHeader color={cat.color}>
	<div class="mx-auto max-w-5xl">
		<BackLink href="/c/{cat.slug}" class="mb-3">{cat.name}</BackLink>
		<div class="flex items-center gap-3">
			<ListIcon icon={cat.icon} size={36} />
			<h1 class="min-w-0 text-[1.75rem] leading-tight font-extrabold tracking-tight break-words">
				Import a spreadsheet into {cat.name}
			</h1>
		</div>
	</div>
</ColorHeader>

<div class="mx-auto max-w-5xl space-y-6">
	{#if form?.done}
		{@const d = form.done}
		<div class="card space-y-3 p-5">
			<p class="ok-box" role="status">Import finished.</p>
			<ul class="text-sm">
				<li><strong>{d.created}</strong> added</li>
				<li><strong>{d.updated}</strong> already in the list, updated</li>
				{#if d.logs}<li><strong>{d.logs}</strong> {d.logs === 1 ? 'log' : 'logs'} added</li>{/if}
				{#if d.newFields.length}<li>New fields: {d.newFields.join(', ')}</li>{/if}
				{#if d.addedChoices}<li>
						<strong>{d.addedChoices}</strong> new choices added to pick-one fields
					</li>{/if}
				{#if d.skipped}<li>{d.skipped} rows left out</li>{/if}
			</ul>
			<div class="flex gap-2">
				<a class="btn btn-primary" href="/c/{cat.slug}">Go to {cat.name}</a>
				<a class="btn" href="/c/{cat.slug}/import" data-sveltekit-reload>Import more</a>
			</div>
		</div>
	{:else}
		<!-- 1. The data -->
		<section class="card space-y-3 p-4 sm:p-5">
			<h2 class="font-display text-lg font-bold">1. Your table</h2>
			{#if !hasData}
				<p class="text-sm text-muted">
					In your spreadsheet, select the cells (with the column names on top, if you have them), copy them,
					and paste here. Or choose a CSV file. Only include the columns you want.
				</p>
				<textarea
					class="input font-mono text-xs"
					rows="8"
					placeholder="Whiskey Name&#9;Cost&#9;Distillery&#10;Accord Stone&#9;$9&#9;…"
					aria-label="Paste your table"
					oninput={(e) => setText((e.currentTarget as HTMLTextAreaElement).value)}></textarea>
				<div class="flex flex-wrap items-center gap-3">
					<label class="btn btn-sm cursor-pointer">
						<Icon name="upload" size={14} /> Choose a CSV file
						<input
							class="sr-only"
							type="file"
							accept=".csv,.tsv,.txt,text/csv,text/plain"
							onchange={onFile}
						/>
					</label>
					{#if text.trim() && !hasData}
						<span class="text-sm text-muted">Needs column names and at least one row below them.</span>
					{/if}
				</div>
				{#if grid.length}{@render headerToggle()}{/if}
				{#if fileError}<p class="error-box" role="alert">{fileError}</p>{/if}
				{#if ownLists.length > 1}
					<div class="flex items-center gap-2 text-sm">
						<label for="into" class="text-muted">Import into</label>
						<select
							id="into"
							class="input min-h-9 w-auto py-0"
							value={cat.slug}
							onchange={(e) => goto(`/c/${(e.currentTarget as HTMLSelectElement).value}/import`)}
						>
							{#each ownLists as c (c.id)}<option value={c.slug}>{c.icon} {c.name}</option>{/each}
						</select>
					</div>
				{/if}
			{:else}
				<p class="text-sm">
					<strong>{table.rows.length}</strong>
					{table.rows.length === 1 ? 'row' : 'rows'} and <strong>{table.headers.length}</strong> columns
					{#if table.truncated}<span class="text-muted"> (only the first 5,000 rows are read)</span>{/if}
				</p>
				{@render headerToggle()}
				<button class="btn btn-sm" onclick={() => setText('')}>Use different data</button>
			{/if}
		</section>

		{#if hasData && mapping}
			<!-- 2. Where each column goes -->
			<section class="card space-y-4 p-4 sm:p-5">
				<div>
					<h2 class="font-display text-lg font-bold">2. Where does each column go?</h2>
					<p class="text-sm text-muted">
						These are guessed from the {headerRow ? 'headers' : 'cells'}. Change any of them. Choose
						<strong>Skip</strong> for columns you don't want. Tap any cell to fix it before importing.
					</p>
					{#if editCount}
						<p class="mt-2 flex flex-wrap items-center gap-2 text-sm">
							<span class="text-muted"
								>{editCount} {editCount === 1 ? 'cell' : 'cells'} changed (marked in color).</span
							>
							<button
								class="btn btn-sm"
								onclick={() => {
									edits = {};
									editing = null;
								}}>Reset changes</button
							>
						</p>
					{/if}
				</div>

				{#if statusCol !== -1}
					<div class="bg-bg rounded-[14px] p-3">
						<p class="mb-2 text-sm font-medium">
							Status: what does each value in “{table.headers[statusCol]}” mean?
						</p>
						<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
							{#each statusCells as k (k)}
								<label class="flex items-center gap-2 text-sm">
									<span
										class="w-28 shrink-0 truncate rounded-lg bg-surface-2 px-2 py-1 text-center"
										title={k || 'blank'}
									>
										{k || '(blank)'}
									</span>
									→
									<select
										class="input min-h-9 py-0"
										bind:value={mapping.statusMap[k]}
										aria-label="Status for {k || 'blank'}"
									>
										{#each ctx.statuses as s (s.key)}<option value={s.key}>{s.label}</option>{/each}
										<option value="">No status</option>
									</select>
								</label>
							{/each}
						</div>
						<p class="hint">Items already in the list keep their status when the cell is blank.</p>
					</div>
				{/if}

				{#if ratingCol !== -1}
					<div class="bg-bg rounded-[14px] p-3">
						<p class="mb-2 text-sm font-medium">Rating: “{table.headers[ratingCol]}”</p>
						<div class="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
							<label class="flex w-full flex-col gap-1 sm:w-auto sm:flex-row sm:items-center sm:gap-2">
								Ratings without a scale are out of
								<select
									class="input min-h-9 w-full py-0 sm:w-auto"
									value={mapping.ratingMax === null ? 'auto' : String(mapping.ratingMax)}
									onchange={(e) => {
										const v = (e.currentTarget as HTMLSelectElement).value;
										if (mapping) mapping.ratingMax = v === 'auto' ? null : Number(v);
									}}
								>
									<option value="auto">Automatic (out of {guessedMax})</option>
									<option value="5">5</option>
									<option value="10">10</option>
									<option value="100">100</option>
								</select>
							</label>
							<label class="flex items-center gap-2">
								<input
									type="checkbox"
									bind:checked={mapping.ratingNotes}
									class="h-4 w-4 accent-[var(--accent)]"
								/>
								Text after the rating goes into the log's notes
							</label>
						</div>
						<p class="hint">
							A cell like “2.5/5” or “8 out of 10” keeps its own scale. Everything is converted to a whole
							number out of 10.
						</p>
					</div>
				{/if}

				{#if mapping.targets.includes('basic:rating') || mapping.targets.includes('basic:notes')}
					<p class="hint">
						Ratings and notes are saved on a log: dated by the Date column, or today when there isn't one. A
						day that already has a log gets them only if its own are empty.
					</p>
				{/if}

				{#if problem}<p class="error-box" role="alert">{problem}</p>{/if}

				<!-- The table -->
				<div class="bg-bg overflow-x-auto rounded-[14px] p-2">
					<table class="w-full border-separate border-spacing-0 text-sm">
						<thead>
							<tr class="align-bottom">
								<th class="sticky left-0 z-[1] w-8 border-b border-border bg-bg p-1"></th>
								<th class="min-w-24 border-b border-border p-1 text-left align-bottom text-xs font-medium"
									>Result</th
								>
								{#each table.headers as h, j (j)}
									<th class="min-w-36 border-b border-border p-1 text-left align-top font-normal">
										<select
											class="input min-h-9 py-0 text-xs"
											value={mapping.targets[j]}
											onchange={(e) => setTarget(j, (e.currentTarget as HTMLSelectElement).value)}
											aria-label="Where “{h}” goes"
										>
											<optgroup label="Basics">
												{#each BASICS as [value, label] (value)}
													<option {value} disabled={taken(value, j)}>{label}</option>
												{/each}
											</optgroup>
											{#if ctx.itemFields.length}
												<optgroup label="This list's fields">
													{#each ctx.itemFields as f (f.key)}
														<option value="field:{f.key}" disabled={taken(`field:${f.key}`, j)}
															>{f.label}</option
														>
													{/each}
												</optgroup>
											{/if}
											<optgroup label="New field named “{h}”">
												{#each FIELD_TYPES.filter((t) => NEW_FIELD_TYPES.includes(t.value)) as t (t.value)}
													<option value="new:{t.value}">New field · {t.label}</option>
												{/each}
											</optgroup>
											<optgroup label="When it happened (adds a log)">
												<option value="log:date" disabled={taken('log:date', j)}>Date</option>
												<option value="log:where" disabled={!hasDateCol || taken('log:where', j)}
													>Where</option
												>
												{#each ctx.logFields as f (f.key)}
													<option
														value="logfield:{f.key}"
														disabled={!hasDateCol || taken(`logfield:${f.key}`, j)}
													>
														{f.label}
													</option>
												{/each}
											</optgroup>
											<option value="skip">Skip this column</option>
										</select>
										{#if headerRow}
											{@render editable(
												-1,
												j,
												h,
												h,
												`mt-1 text-xs font-medium ${mapping.targets[j] === 'skip' ? 'text-muted line-through' : ''} ${edits[`-1:${j}`] !== undefined ? 'shadow-[inset_0_-2px_0_var(--accent)]' : ''}`,
												h
											)}
										{:else}
											<span class="mt-1 block truncate px-1 text-xs font-medium text-muted" title={h}
												>{h}</span
											>
										{/if}
									</th>
								{/each}
							</tr>
						</thead>
						<tbody>
							{#each visible as r (r.index)}
								{@const off = leftOut(r)}
								<tr class={off ? 'opacity-50' : ''}>
									<td class="sticky left-0 z-[1] border-b border-border bg-bg p-1 text-center">
										<input
											type="checkbox"
											class="h-4 w-4 accent-[var(--accent)]"
											checked={!off}
											disabled={r.result === 'blank'}
											onchange={(e) => (overrides[r.index] = (e.currentTarget as HTMLInputElement).checked)}
											aria-label="Import row {r.index + 1}"
										/>
									</td>
									<td class="border-b border-border px-2 py-1.5 text-xs whitespace-nowrap">
										{#if r.result === 'new'}<span class="badge">New</span>
										{:else if r.result === 'update'}<span class="badge">Updates</span>
										{:else if r.result === 'duplicate'}<span
												class="badge"
												title="The same name appears earlier in the sheet">Repeat name</span
											>
										{:else}<span class="badge">No name</span>{/if}
										{#if r.log}<span class="badge">+ log</span>{/if}
									</td>
									{#each table.rows[r.index] as raw, j (j)}
										{@const issue = r.issues.find((i) => i.col === j)}
										<td
											class="max-w-56 border-b border-border p-0.5 {mapping.targets[j] === 'skip'
												? 'text-muted/60'
												: ''} {issue ? 'bg-danger/10 text-danger' : ''} {edits[`${r.index}:${j}`] !==
											undefined
												? 'shadow-[inset_3px_0_0_var(--accent)]'
												: ''}"
										>
											{@render editable(
												r.index,
												j,
												raw,
												mapping.targets[j] === 'skip' ? raw : r.shown[j] || raw,
												'',
												issue ? issue.message : raw
											)}
										</td>
									{/each}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				{#if rows.length > visible.length}
					<button class="btn btn-sm" onclick={() => (showAll = true)}>Show all {rows.length} rows</button>
				{/if}
			</section>

			<!-- 3. Import -->
			<section class="card space-y-3 p-4 sm:p-5">
				<h2 class="font-display text-lg font-bold">3. Import</h2>
				<p class="text-sm">
					<strong>{counts.created}</strong> new,
					<strong>{counts.updated}</strong> already in the list (updated, not duplicated){counts.logs
						? `, ${counts.logs} ${counts.logs === 1 ? 'log' : 'logs'}`
						: ''}{counts.skipped ? `, ${counts.skipped} left out` : ''}.
				</p>
				{#if newFields.length}
					<p class="text-sm text-muted">
						New fields will be added to {cat.name}: {newFields
							.map((f) => `${f.label} (${typeLabel(f.type).toLowerCase()})`)
							.join(', ')}.
					</p>
				{/if}
				{#if issueCount}
					<p class="text-sm text-muted">
						{issueCount}
						{issueCount === 1 ? 'cell' : 'cells'} (red) couldn't be used and will be left out. The rest of each
						row is still imported.
					</p>
				{/if}
				<p class="text-xs text-muted">
					Names that are already in the list are matched, so importing the same sheet again is safe. Empty
					cells never erase what's there.
				</p>
				{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}
				<form
					method="POST"
					action="?/import"
					use:enhance={() => {
						busy = true;
						return async ({ update }) => {
							await update({ reset: false });
							busy = false;
						};
					}}
				>
					<input
						type="hidden"
						name="table"
						value={JSON.stringify({ headers: table.headers, rows: table.rows })}
					/>
					<input type="hidden" name="mapping" value={JSON.stringify(mapping)} />
					<input type="hidden" name="skipped" value={JSON.stringify(skippedList)} />
					<button
						class="btn btn-primary"
						disabled={busy || !!problem || counts.created + counts.updated === 0}
					>
						{busy
							? 'Importing…'
							: `Import ${counts.created + counts.updated} ${counts.created + counts.updated === 1 ? 'row' : 'rows'}`}
					</button>
				</form>
			</section>
		{/if}
	{/if}
</div>

<style>
	.cell-btn,
	.cell-input {
		display: block;
		width: 100%;
		min-height: 2rem;
		padding: 0.25rem 0.5rem;
		border: 1px solid transparent;
		border-radius: 0.5rem;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
	}
	.cell-btn {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: text;
	}
	.cell-btn:hover,
	.cell-btn:focus-visible {
		border-color: var(--border);
		outline: none;
	}
	.cell-input {
		min-width: 8rem;
		border-color: var(--accent);
		background: var(--bg);
		font-size: 1rem; /* 16px keeps phones from zooming in */
		outline: none;
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 30%, transparent);
	}
	@media (min-width: 768px) {
		.cell-input {
			font-size: 0.875rem;
		}
	}
</style>
