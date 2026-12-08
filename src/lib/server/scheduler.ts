export interface EveryOptions {
	/** Used in the error log line: `[name] tick failed` */
	name: string;
	/** Delay before the first run */
	firstMs: number;
	/** Gap between runs after that */
	everyMs: number;
	tick: () => void | Promise<void>;
}

/**
 * Runs `tick` once after `firstMs`, then every `everyMs`. A run that is still going when the next one is
 * due makes that one skip; a run that throws is logged and the schedule carries on. The timers don't keep
 * the process alive. Returns a function that stops it.
 */
export function every({ name, firstMs, everyMs, tick }: EveryOptions): () => void {
	let busy = false;
	const run = async () => {
		if (busy) return;
		busy = true;
		try {
			await tick();
		} catch (e) {
			console.error(`[${name}] tick failed`, e);
		} finally {
			busy = false;
		}
	};
	const first = setTimeout(() => void run(), firstMs);
	first.unref();
	const interval = setInterval(() => void run(), everyMs);
	interval.unref();
	return () => {
		clearTimeout(first);
		clearInterval(interval);
	};
}
