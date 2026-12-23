import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { every } from './scheduler';

describe('every', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('runs first after firstMs, then every everyMs, until stopped', async () => {
		const tick = vi.fn();
		const stop = every({ name: 't', firstMs: 100, everyMs: 1000, tick });
		await vi.advanceTimersByTimeAsync(99);
		expect(tick).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(tick).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(2000);
		expect(tick).toHaveBeenCalledTimes(3);
		stop();
		await vi.advanceTimersByTimeAsync(5000);
		expect(tick).toHaveBeenCalledTimes(3);
	});

	it('skips a run while the previous one is still going', async () => {
		let release!: () => void;
		const tick = vi.fn(() => new Promise<void>((r) => (release = r)));
		const stop = every({ name: 't', firstMs: 10, everyMs: 10, tick });
		await vi.advanceTimersByTimeAsync(50);
		expect(tick).toHaveBeenCalledTimes(1);
		release();
		await vi.advanceTimersByTimeAsync(10);
		expect(tick).toHaveBeenCalledTimes(2);
		stop();
	});

	it('logs a failure and keeps going', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		const tick = vi.fn(() => {
			throw new Error('boom');
		});
		const stop = every({ name: 'x', firstMs: 10, everyMs: 10, tick });
		await vi.advanceTimersByTimeAsync(30);
		expect(tick.mock.calls.length).toBeGreaterThanOrEqual(2);
		expect(err).toHaveBeenCalledWith('[x] tick failed', expect.any(Error));
		stop();
		err.mockRestore();
	});

	it('catches a tick whose promise rejects, and keeps going', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		const tick = vi.fn(async () => {
			throw new Error('boom');
		});
		const stop = every({ name: 'x', firstMs: 10, everyMs: 10, tick });
		await vi.advanceTimersByTimeAsync(30);
		expect(tick.mock.calls.length).toBeGreaterThanOrEqual(2);
		expect(err).toHaveBeenCalledWith('[x] tick failed', expect.any(Error));
		stop();
		err.mockRestore();
	});
});
