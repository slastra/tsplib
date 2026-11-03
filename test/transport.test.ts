import { describe, expect, test } from 'bun:test';
import { printJob, type Link } from '../src/transport.js';

function fakeLink() {
	const sent: number[] = [];
	const link: Link = {
		async send(bytes) {
			sent.push(bytes[0]);
		}
	};
	return { link, sent };
}

const label = (n: number) => () => Promise.resolve(Uint8Array.of(n));

describe('printJob', () => {
	test('sends every label in order and reports progress once each', async () => {
		const { link, sent } = fakeLink();
		const seen: [number, number][] = [];
		const done = await printJob(link, [label(1), label(2), label(3)], {
			onProgress: (d, t) => seen.push([d, t])
		});
		expect(done).toBe(3);
		expect(sent).toEqual([1, 2, 3]);
		expect(seen).toEqual([
			[1, 3],
			[2, 3],
			[3, 3]
		]);
	});

	test('builds the next label while the current one is on the wire', async () => {
		const built: number[] = [];
		const sends: number[][] = [];
		const link: Link = {
			async send() {
				sends.push([...built]);
			}
		};
		const lazy = (n: number) => () => {
			built.push(n);
			return Promise.resolve(Uint8Array.of(n));
		};
		await printJob(link, [lazy(1), lazy(2), lazy(3)]);
		expect(sends).toEqual([
			[1, 2],
			[1, 2, 3],
			[1, 2, 3]
		]);
	});

	test('an abort stops between labels, never inside one', async () => {
		const ac = new AbortController();
		const { link, sent } = fakeLink();
		const done = await printJob(link, [label(1), label(2), label(3)], {
			signal: ac.signal,
			onProgress: (d) => d === 2 && ac.abort()
		});
		expect(done).toBe(2);
		expect(sent).toEqual([1, 2]);
	});

	test('a failed send stops the job and surfaces the error', async () => {
		const link: Link = {
			async send() {
				throw new Error('printer stopped taking data');
			}
		};
		await expect(printJob(link, [label(1), label(2)])).rejects.toThrow(/stopped taking data/);
	});

	test('an empty job prints nothing', async () => {
		const { link, sent } = fakeLink();
		expect(await printJob(link, [])).toBe(0);
		expect(sent).toEqual([]);
	});
});
