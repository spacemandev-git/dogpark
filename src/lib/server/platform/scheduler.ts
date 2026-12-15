/**
 * One small scheduler for the platform's background jobs (`work.ts` lists them). Each job runs
 * again a fixed time after its last run *finished*, so one job never overlaps itself; a run asked
 * for by hand while it is running is told `busy` instead of starting a second. Jobs are
 * independent: one that throws is logged and runs again at its next time, and the others go on.
 *
 * Nothing here imports SvelteKit, so a test drives it with its own jobs and timers.
 */

export interface Job {
	name: string;
	/** Time between the end of one run and the start of the next. */
	everyMs: number;
	/** Time from `start()` to the first run. Default: `everyMs`. */
	firstAfterMs?: number;
	run(): Promise<unknown>;
}

export type RunOutcome = 'ran' | 'busy' | 'failed' | 'stopped';

export interface Scheduler {
	start(): void;
	/** Stops every timer, then waits (up to `graceMs`) for runs under way to finish. */
	stop(graceMs?: number): Promise<void>;
	/** Runs one job now, unless it is running already. */
	runNow(name: string): Promise<RunOutcome>;
	isRunning(name: string): boolean;
}

/** What a failure is logged with: the message only, cut short, never the error object (which can carry a request). */
export function failureText(error: unknown): string {
	const text = error instanceof Error ? `${error.name}: ${error.message}` : typeof error === 'string' ? error : 'error';
	return text.replace(/(bearer|flyv1|authorization)\s+\S+/gi, '$1 [hidden]').slice(0, 300);
}

export function createScheduler(options: {
	jobs: readonly Job[];
	log: (line: string, fields?: Record<string, unknown>) => void;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
}): Scheduler {
	const setTimer =
		options.setTimer ??
		((fn: () => void, ms: number) => {
			const t = setTimeout(fn, ms);
			// Background work never keeps the process alive by itself.
			(t as { unref?: () => void }).unref?.();
			return t;
		});
	const clearTimer = options.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
	const byName = new Map(options.jobs.map((j) => [j.name, j]));
	const running = new Map<string, Promise<RunOutcome>>();
	const timers = new Map<string, unknown>();
	let started = false;
	let stopped = false;

	function schedule(job: Job, ms: number) {
		if (stopped) return;
		timers.set(
			job.name,
			setTimer(() => {
				timers.delete(job.name);
				void run(job).then(() => schedule(job, job.everyMs));
			}, ms)
		);
	}

	function run(job: Job): Promise<RunOutcome> {
		if (stopped) return Promise.resolve('stopped');
		if (running.has(job.name)) return Promise.resolve('busy');
		const at = Date.now();
		const work = (async (): Promise<RunOutcome> => {
			try {
				// Past a tick, so the mark below is set before anything can clear it.
				await Promise.resolve();
				await job.run();
				return 'ran';
			} catch (error) {
				options.log('platform: background job failed', { job: job.name, error: failureText(error), ms: Date.now() - at });
				return 'failed';
			} finally {
				running.delete(job.name);
			}
		})();
		running.set(job.name, work);
		return work;
	}

	return {
		start() {
			if (started || stopped) return;
			started = true;
			for (const job of options.jobs) schedule(job, job.firstAfterMs ?? job.everyMs);
		},
		async stop(graceMs = 10_000) {
			stopped = true;
			for (const handle of timers.values()) clearTimer(handle);
			timers.clear();
			const pending = [...running.values()];
			if (pending.length === 0) return;
			await Promise.race([Promise.allSettled(pending), new Promise((resolve) => setTimeout(resolve, graceMs))]);
		},
		runNow(name) {
			const job = byName.get(name);
			if (!job) throw new Error(`No job named ${name}.`);
			return run(job);
		},
		isRunning: (name) => running.has(name)
	};
}
