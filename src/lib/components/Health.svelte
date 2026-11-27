<script lang="ts">
	import { untrack } from 'svelte';
	import { slide } from 'svelte/transition';
	import { daysSinceLastUpgrade, liveHealth } from '#lib/health.remote.js';
	import type { HealthSnapshot } from '#lib/health.remote.js';
	import HistoryBars from './HistoryBars.svelte';

	const HISTORY = 60;
	const name = 'PI';

	const health = liveHealth();
	const lastUpgrade = daysSinceLastUpgrade();

	let history: HealthSnapshot[] = $state.raw([]);

	$effect(() => {
		const snapshot = health.current;
		if (!snapshot) return;
		untrack(() => {
			history = [...history, snapshot].slice(-HISTORY);
		});
	});

	const latest = $derived(history.at(-1));

	const formatUptime = (seconds: number) => {
		const d = Math.floor(seconds / 86400);
		const h = Math.floor((seconds % 86400) / 3600);
		const m = Math.floor((seconds % 3600) / 60);
		return d > 0 ? `${d}j ${h}h` : `${h}h ${m}min`;
	};

	const formatGiB = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} Go`;
</script>

<aside
	class="fixed top-20 right-0 flex w-80 flex-col gap-3 bg-rause-60 p-4"
	transition:slide={{ duration: 500, axis: 'x' }}
>
	<div class="flex items-center justify-between">
		<h2 class="text-5xl">{name}</h2>
		<span
			class="h-3 w-3 rounded-full {health.connected ? 'bg-feuille' : 'bg-gray-500'}"
			title={health.connected ? 'Connecté' : 'Déconnecté'}
		></span>
	</div>

	{#if health.error}
		<p class="rounded bg-white/70 p-2 text-sm">
			Connexion perdue.
			<button class="font-bold underline" onclick={() => health.reconnect()}>Réessayer</button>
		</p>
	{/if}

	<ul class="flex flex-col gap-1">
		<li>
			Uptime : {latest?.uptimeEnSec != null ? formatUptime(latest.uptimeEnSec) : '—'}
		</li>
		<li>
			Dernière maj :
			{#if lastUpgrade.current != null}
				il y a {lastUpgrade.current}j
			{:else if lastUpgrade.loading}
				…
			{:else}
				—
			{/if}
		</li>
		{#if latest?.disk}
			<li>
				Disque : {Math.round(latest.disk.usedPercent)}% ({formatGiB(latest.disk.freeBytes)} libres)
			</li>
		{/if}
	</ul>

	<HistoryBars
		label="CPU"
		unit="%"
		slots={HISTORY}
		warnAt={90}
		values={history.map((s) => s.cpuPercent)}
	/>
	<HistoryBars
		label="Température"
		unit="°C"
		slots={HISTORY}
		warnAt={80}
		values={history.map((s) => s.cpuTempC)}
	/>
	<HistoryBars
		label="Mémoire"
		unit="%"
		slots={HISTORY}
		warnAt={90}
		values={history.map((s) => s.memory?.usedPercent ?? null)}
		display={latest?.memory
			? `${formatGiB(latest.memory.totalBytes - latest.memory.availableBytes)} / ${formatGiB(latest.memory.totalBytes)}`
			: undefined}
	/>
</aside>
