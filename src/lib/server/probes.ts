/**
 * System probes: each export is an Effect that reads one piece of system state.
 *
 * They read /proc and /sys directly instead of spawning shell commands:
 * no process per call (cheap enough to run every second) and no parsing of
 * human-oriented output. Nothing here knows about Svelte or HTTP.
 */
import { readdir, readFile, statfs } from 'node:fs/promises';
import { Temporal } from '@js-temporal/polyfill';
import { Data, Effect } from 'effect';

export class SysError extends Data.TaggedError('SysError')<{
	readonly message: string;
}> {}

const fail = (message: string) => Effect.fail(new SysError({ message }));

const read = (path: string) =>
	Effect.tryPromise({
		try: () => readFile(path, 'utf8'),
		catch: () => new SysError({ message: `cannot read ${path}` })
	});

export const uptimeEnSec: Effect.Effect<number, SysError> = read('/proc/uptime').pipe(
	Effect.flatMap((s) => {
		const seconds = parseFloat(s.split(' ')[0]);
		return Number.isFinite(seconds) ? Effect.succeed(seconds) : fail('bad /proc/uptime');
	})
);

export interface CpuTimes {
	/** Jiffies spent idle (idle + iowait). */
	readonly idle: number;
	/** Jiffies spent in all states. */
	readonly total: number;
}

/**
 * Cumulative CPU counters since boot, from the aggregate "cpu" line of /proc/stat:
 * `cpu  user nice system idle iowait irq softirq steal guest guest_nice`.
 * A single sample says nothing about current load; pass two to `cpuPercent`.
 */
export const cpuTimes: Effect.Effect<CpuTimes, SysError> = read('/proc/stat').pipe(
	Effect.flatMap((s) => {
		const fields = s.split('\n')[0].trim().split(/\s+/);
		if (fields[0] !== 'cpu' || fields.length < 5) return fail('bad /proc/stat');
		// guest and guest_nice are already counted in user and nice, so stop at steal.
		const n = fields.slice(1, 9).map(Number);
		return Effect.succeed({
			idle: n[3] + (n[4] ?? 0),
			total: n.reduce((a, b) => a + b, 0)
		});
	})
);

/** CPU usage in percent (0–100) between two `cpuTimes` samples. */
export const cpuPercent = (prev: CpuTimes, cur: CpuTimes): number => {
	const total = cur.total - prev.total;
	if (total <= 0) return 0;
	return Math.min(100, Math.max(0, 100 * (1 - (cur.idle - prev.idle) / total)));
};

/* ------------------------------------------------------------- temperature */

/**
 * Thermal zone types to prefer, in order: Raspberry Pi SoC, then common x86 sensors.
 * Without a match we use the first zone that can be read.
 */
const PREFERRED_ZONES = ['cpu-thermal', 'x86_pkg_temp', 'k10temp', 'coretemp', 'acpitz'];
const THERMAL_DIR = '/sys/class/thermal';

/** Finds the thermal zone to use. Runs once and is cached by `cpuTempC`. */
const findCpuZone: Effect.Effect<string, SysError> = Effect.gen(function* () {
	const entries = yield* Effect.tryPromise({
		try: () => readdir(THERMAL_DIR),
		catch: () => new SysError({ message: `cannot list ${THERMAL_DIR}` })
	});
	const zones = entries.filter((e) => e.startsWith('thermal_zone')).sort();

	const typed: { zone: string; type: string }[] = [];
	for (const zone of zones) {
		const type = yield* read(`${THERMAL_DIR}/${zone}/type`).pipe(Effect.option);
		if (type._tag === 'Some') typed.push({ zone, type: type.value.trim() });
	}

	for (const wanted of PREFERRED_ZONES) {
		const hit = typed.find((z) => z.type === wanted);
		if (hit) return `${THERMAL_DIR}/${hit.zone}/temp`;
	}
	if (typed[0]) return `${THERMAL_DIR}/${typed[0].zone}/temp`;
	return yield* fail('no thermal zone found');
});

let cpuZonePath: string | undefined;

/** CPU temperature in °C. The sysfs value is in millidegrees. */
export const cpuTempC: Effect.Effect<number, SysError> = Effect.gen(function* () {
	cpuZonePath ??= yield* findCpuZone;
	const raw = yield* read(cpuZonePath);
	const milli = Number(raw.trim());
	if (!Number.isFinite(milli)) return yield* fail(`bad value in ${cpuZonePath}`);
	return milli / 1000;
});

/* ------------------------------------------------------------------ memory */

export interface MemoryInfo {
	readonly totalBytes: number;
	/** What the kernel thinks can be allocated without swapping (includes reclaimable cache). */
	readonly availableBytes: number;
	readonly usedPercent: number;
}

/** RAM usage, from /proc/meminfo ("MemTotal:  8000000 kB"). */
export const memory: Effect.Effect<MemoryInfo, SysError> = read('/proc/meminfo').pipe(
	Effect.flatMap((s) => {
		const kb = (key: string) => {
			const m = s.match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'));
			return m ? Number(m[1]) * 1024 : undefined;
		};
		const totalBytes = kb('MemTotal');
		const availableBytes = kb('MemAvailable');
		if (!totalBytes || availableBytes === undefined) return fail('bad /proc/meminfo');
		return Effect.succeed({
			totalBytes,
			availableBytes,
			usedPercent: 100 * (1 - availableBytes / totalBytes)
		});
	})
);

/* -------------------------------------------------------------------- disk */

export interface DiskInfo {
	readonly totalBytes: number;
	/** Space usable by a normal user (excludes blocks reserved for root, like `df`). */
	readonly freeBytes: number;
	readonly usedPercent: number;
}

/** Disk usage of the filesystem containing `path` (default: root). */
export const disk = (path = '/'): Effect.Effect<DiskInfo, SysError> =>
	Effect.tryPromise({
		try: () => statfs(path),
		catch: () => new SysError({ message: `cannot statfs ${path}` })
	}).pipe(
		Effect.map((s) => {
			const totalBytes = s.blocks * s.bsize;
			const freeBytes = s.bavail * s.bsize;
			const usedBytes = (s.blocks - s.bfree) * s.bsize;
			// Same formula as df: used / (used + available to users).
			const usedPercent = (100 * usedBytes) / (usedBytes + freeBytes || 1);
			return { totalBytes, freeBytes, usedPercent };
		})
	);

/* ------------------------------------------------------------ apt upgrades */

const APT_HISTORY = '/var/log/apt/history.log';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Date of the most recent apt transaction that upgraded packages (Debian / Raspberry Pi OS).
 * history.log is made of blocks like:
 *
 *     Start-Date: 2026-11-20  10:12:03
 *     Commandline: apt upgrade
 *     Upgrade: foo:arm64 (1.0, 1.1), ...
 *     End-Date: 2026-11-20  10:13:40
 *
 * Fails if the file is missing (any non-Debian system) or has no upgrade since
 * the last log rotation.
 */
export const lastUpgradeDate = (path = APT_HISTORY): Effect.Effect<Temporal.PlainDate, SysError> =>
	read(path).pipe(
		Effect.flatMap((log) => {
			const blocks = log.split(/\n\s*\n/).reverse();
			const block = blocks.find((b) => /^Upgrade:/m.test(b));
			const date = block?.match(/^Start-Date:\s+(\S+)/m)?.[1];
			if (!date || !ISO_DATE.test(date)) return fail(`no upgrade found in ${path}`);
			return Effect.try({
				try: () => Temporal.PlainDate.from(date),
				catch: () => new SysError({ message: `bad date "${date}" in ${path}` })
			});
		})
	);

/** Whole days since the last apt upgrade. */
export const daysSinceLastUpgrade = (path = APT_HISTORY): Effect.Effect<number, SysError> =>
	lastUpgradeDate(path).pipe(
		Effect.map((d) => d.until(Temporal.Now.plainDateISO(), { largestUnit: 'day' }).days)
	);
