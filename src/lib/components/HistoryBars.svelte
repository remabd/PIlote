<!--
	@component
	Small vertical bar chart of the last `slots` values, newest on the right.
	The x axis always has `slots` bands, so bars keep the same width while the
	history fills up instead of starting as one huge bar.
-->
<script lang="ts">
	import { Plot, BarY, RuleY } from 'svelteplot';

	interface Props {
		label: string;
		/** Oldest first. `null` means "no reading" and leaves a gap. */
		values: (number | null)[];
		unit: string;
		/** Number of bars the chart can hold. */
		slots: number;
		/** Fixed y range, so the bar height means the same thing at every tick. */
		max?: number;
		/** Bars at or above this value turn red, and a dashed line marks it. */
		warnAt?: number;
		/** Text shown next to the label. Defaults to the latest value rounded. */
		display?: string;
	}

	let { label, values, unit, slots, max = 100, warnAt, display }: Props = $props();

	// Right-align the history: the newest value always sits in the last slot.
	const bars = $derived(
		values
			.map((value, i) => ({ slot: slots - values.length + i, value }))
			.filter((d): d is { slot: number; value: number } => d.value !== null)
	);
	const domain = $derived(Array.from({ length: slots }, (_, i) => i));
	const latest = $derived(values.at(-1) ?? null);
	const warn = (v: number | null) => warnAt !== undefined && v !== null && v >= warnAt;
</script>

<div class="flex flex-col gap-1">
	<div class="flex justify-between text-sm font-bold">
		<span>{label}</span>
		<span class={warn(latest) ? 'text-rause' : ''}>
			{display ?? (latest === null ? '—' : `${Math.round(latest)}${unit}`)}
		</span>
	</div>
	<div class="rounded bg-white/70 px-1">
		<Plot
			height={50}
			margin={2}
			x={{ type: 'band', domain, axis: false, padding: 0.2 }}
			y={{ domain: [0, max], axis: false }}
		>
			<BarY
				data={bars}
				x="slot"
				y="value"
				fill={(d) => (warn(d.value) ? 'var(--color-rause)' : 'var(--color-feuille)')}
			/>
			{#if warnAt !== undefined}
				<RuleY data={[warnAt]} stroke="var(--color-rause)" strokeDasharray="3 3" />
			{/if}
		</Plot>
	</div>
</div>
