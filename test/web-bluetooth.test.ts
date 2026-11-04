import { afterEach, describe, expect, test } from 'bun:test';
import { PRINTERS, connect } from '../src/web-bluetooth.js';

/**
 * A printer that behaves like the Y43BT on the wire: seven credits and a
 * 244-byte limit on subscribing, then one credit back per write. `linkMtu` is
 * the payload the browser's link can actually carry; writes past it fail the
 * way an un-negotiated ATT MTU does.
 */
function fakePrinter({
	name = 'Y43BT-69B2_LE',
	linkMtu = 244,
	initialCredits = 7,
	returnCredits = true,
	// what the site already has permission for; empty means the chooser opens
	permitted = [name.replace(/_LE$/, ''), name]
}: {
	name?: string;
	linkMtu?: number;
	initialCredits?: number;
	returnCredits?: boolean;
	permitted?: string[];
} = {}) {
	const writes: Uint8Array[] = [];
	let flowListener: ((e: unknown) => void) | null = null;
	let inFlight = 0;
	let maxInFlight = 0;
	const emit = (...bytes: number[]) => {
		const value = new DataView(Uint8Array.from(bytes).buffer);
		flowListener?.({ target: { value } });
	};
	const flow = {
		addEventListener: (_: string, fn: (e: unknown) => void) => (flowListener = fn),
		async startNotifications() {
			emit(0x01, initialCredits);
			emit(0x02, 0xf4, 0x00);
		}
	};
	const write = {
		async writeValueWithoutResponse(chunk: Uint8Array) {
			if (chunk.length > linkMtu) throw new Error('GATT operation failed');
			writes.push(chunk);
			maxInFlight = Math.max(maxInFlight, ++inFlight);
			if (returnCredits)
				setTimeout(() => {
					inFlight--;
					emit(0x01, 0x01);
				}, 1);
		}
	};
	const device = {
		name,
		addEventListener() {},
		gatt: {
			async connect() {
				return {
					async getPrimaryService(uuid: number) {
						if (uuid !== 0xff00) throw new Error(`no service ${uuid}`);
						return {
							async getCharacteristic(c: number) {
								if (c === 0xff02) return write;
								if (c === 0xff03) return flow;
								throw new Error(`no characteristic ${c}`);
							}
						};
					}
				};
			},
			disconnect() {}
		}
	};
	const chooser: { filters?: { namePrefix: string }[] }[] = [];
	(globalThis as { navigator?: unknown }).navigator = {
		bluetooth: {
			getDevices: async () => permitted.map((n) => (n === name ? device : { ...device, name: n })),
			requestDevice: async (options: { filters?: { namePrefix: string }[] }) => {
				chooser.push(options);
				return device;
			}
		}
	};
	return { writes, chooser, maxInFlight: () => maxInFlight };
}

const job = (n: number) => Uint8Array.from({ length: n }, (_, i) => i & 0xff);
const joined = (parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

afterEach(() => {
	delete (globalThis as { navigator?: unknown }).navigator;
});

describe('connect', () => {
	test('prefers the _LE name when both of a dual-mode printer are permitted', async () => {
		fakePrinter();
		expect((await connect()).deviceName).toBe('Y43BT-69B2_LE');
	});

	test('writes at the size the printer announces, and never past its credits', async () => {
		const p = fakePrinter();
		const link = await connect();
		expect(link.chunkSize).toBe(240);
		const bytes = job(5000);
		await link.send(bytes);
		expect(p.writes.every((w) => w.length <= 240)).toBe(true);
		expect(joined(p.writes)).toEqual(bytes);
		expect(p.maxInFlight()).toBeLessThanOrEqual(7);
	});

	test('drops to 20-byte writes when the link cannot carry big ones, losing nothing', async () => {
		const p = fakePrinter({ linkMtu: 20 });
		const link = await connect();
		const bytes = job(1000);
		await link.send(bytes);
		expect(link.chunkSize).toBe(20);
		expect(joined(p.writes)).toEqual(bytes);
		// the refunded credit means the link still has its full window afterwards
		await link.send(job(100));
	});

	test('two sends never interleave', async () => {
		const p = fakePrinter();
		const link = await connect();
		const a = new Uint8Array(1000).fill(0xaa);
		const b = new Uint8Array(1000).fill(0xbb);
		await Promise.all([link.send(a), link.send(b)]);
		expect(joined(p.writes)).toEqual(joined([a, b]));
	});

	test('with credits off, a printer that never returns any still takes the whole job', async () => {
		// the CTP800BD: ten credits on subscribing, then none, ever
		const p = fakePrinter({
			name: 'Shipping Printer-B863',
			initialCredits: 10,
			returnCredits: false
		});
		const link = await connect({ namePrefix: 'Shipping Printer', credits: false });
		expect(link.deviceName).toBe('Shipping Printer-B863');
		const bytes = job(240 * 50);
		await link.send(bytes);
		expect(joined(p.writes)).toEqual(bytes);
	});

	test('with credits off, an oversized write still drops the link to 20 bytes', async () => {
		const p = fakePrinter({ linkMtu: 20, returnCredits: false });
		const link = await connect({ credits: false });
		const bytes = job(1000);
		await link.send(bytes);
		expect(link.chunkSize).toBe(20);
		expect(joined(p.writes)).toEqual(bytes);
	});

	test('with no name given, the chooser offers every known printer', async () => {
		const p = fakePrinter({ permitted: [] });
		await connect();
		expect(p.chooser[0].filters).toEqual(PRINTERS.map((x) => ({ namePrefix: x.namePrefix })));
	});

	test('with no name given, a picked Y43BT is metered by credits', async () => {
		fakePrinter();
		const link = await connect();
		expect(link.printer?.name).toBe('Labeer Y43BT');
		expect(link.credits).toBe(true);
	});

	test('with no name given, a picked CTP800BD goes unmetered and takes the whole job', async () => {
		const p = fakePrinter({
			name: 'Shipping Printer-B863',
			initialCredits: 10,
			returnCredits: false,
			permitted: []
		});
		const link = await connect();
		expect(link.printer?.name).toBe('Core Innovations CTP800BD');
		expect(link.credits).toBe(false);
		const bytes = job(240 * 50);
		await link.send(bytes);
		expect(joined(p.writes)).toEqual(bytes);
	});

	test('an explicit credits option beats the known printer', async () => {
		fakePrinter({ name: 'Shipping Printer-B863', permitted: [] });
		expect((await connect({ credits: true })).credits).toBe(true);
	});

	test('a printer that stops returning credits fails the send', async () => {
		fakePrinter({ returnCredits: false });
		const link = await connect({ creditTimeoutMs: 20 });
		await expect(link.send(job(240 * 8))).rejects.toThrow(/stopped taking data/);
	});
});
