/**
 * Transport layer between the system probes (server) and the Health panel (browser).
 *
 * - `liveHealth`: a live query. The server runs the loop and streams a snapshot every
 *   second over a single connection, so the client never polls. The previous CPU
 *   sample is kept in the generator, which is what makes CPU % possible.
 * - `daysSinceLastUpgrade`: a plain query, since that value changes at most once a day.
 *
 * Every field is `null` when its probe fails (no thermal sensor, no apt log...), so a
 * single missing source never breaks the whole panel.
 */
import { query } from '$app/server';
import { Effect } from 'effect';
import * as probes from '#lib/server/probes.js';
import type { DiskInfo, MemoryInfo } from '#lib/server/probes.js';

/** Time between two snapshots. */
const INTERVALE_EN_MS = 1000;
/** Window for the CPU % of the first snapshot, kept short so the panel fills in quickly. */
const FIRST_WINDOW_MS = 250;

export interface HealthSnapshot {
	/** Unix time in ms when the snapshot was taken (handy as a chart x value). */
	readonly at: number;
	readonly uptimeEnSec: number | null;
	readonly cpuPercent: number | null;
	readonly cpuTempC: number | null;
	readonly memory: MemoryInfo | null;
	readonly disk: DiskInfo | null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Turns a failing probe into `null`, so it can be sent to the client as-is. */
const orNull = <A, E>(probe: Effect.Effect<A, E>) => probe.pipe(Effect.orElseSucceed(() => null));

/** Reads every probe in parallel. */
const sample = Effect.all(
	{
		cpu: orNull(probes.cpuTimes),
		uptimeEnSec: orNull(probes.uptimeEnSec),
		cpuTempC: orNull(probes.cpuTempC),
		memory: orNull(probes.memory),
		disk: orNull(probes.disk())
	},
	{ concurrency: 'unbounded' }
);

export const liveHealth = query.live(async function* (): AsyncGenerator<HealthSnapshot> {
	let prevCpu = await Effect.runPromise(orNull(probes.cpuTimes));
	await sleep(FIRST_WINDOW_MS);

	// Runs until the client disconnects: SvelteKit then closes the generator.
	while (true) {
		const { cpu, ...rest } = await Effect.runPromise(sample);
		yield {
			at: Date.now(),
			cpuPercent: prevCpu && cpu ? probes.cpuPercent(prevCpu, cpu) : null,
			...rest
		};
		prevCpu = cpu;
		await sleep(INTERVALE_EN_MS);
	}
});

export const daysSinceLastUpgrade = query(() =>
	Effect.runPromise(orNull(probes.daysSinceLastUpgrade()))
);
