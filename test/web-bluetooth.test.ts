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
	// the PM220S says nothing on the flow channel, not even on subscribing
	announces = true,
	// what `ff01` notifies when a query is written, keyed by the query's text
	replies = {},
	// what the site already has permission for; empty means the chooser opens
	permitted = [name.replace(/_LE$/, ''), name]
}: {
	name?: string;
	linkMtu?: number;
	initialCredits?: number;
	returnCredits?: boolean;
	announces?: boolean;
	replies?: Record<string, number[]>;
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
			if (!announces) return;
			emit(0x01, initialCredits);
			emit(0x02, 0xf4, 0x00);
		}
	};
	let replyListener: ((e: unknown) => void) | null = null;
	const reply = {
		addEventListener: (_: string, fn: (e: unknown) => void) => (replyListener = fn),
		async startNotifications() {}
	};
	const write = {
		async writeValueWithoutResponse(chunk: Uint8Array) {
			if (chunk.length > linkMtu) throw new Error('GATT operation failed');
			writes.push(chunk);
			const answer = replies[String.fromCharCode(...chunk)];
			if (answer)
				setTimeout(() => {
					const value = new DataView(Uint8Array.from(answer).buffer);
					replyListener?.({ target: { value } });
				}, 1);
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
								if (c === 0xff01) return reply;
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

	test('a picked PM220S goes unmetered at its own write size, with no word from the flow channel', async () => {
		const p = fakePrinter({ name: 'PM220S', announces: false, permitted: [] });
		const link = await connect();
		expect(link.printer?.name).toBe('POLONO PM220S');
		expect(link.credits).toBe(false);
		expect(link.chunkSize).toBe(180);
		const bytes = job(180 * 50 + 7);
		await link.send(bytes);
		expect(p.writes.every((w) => w.length <= 180)).toBe(true);
		expect(joined(p.writes)).toEqual(bytes);
	});

	test('a PM220S on a link too small for its write size drops to 20 bytes', async () => {
		const p = fakePrinter({ name: 'PM220S', announces: false, linkMtu: 20 });
		const link = await connect();
		const bytes = job(1000);
		await link.send(bytes);
		expect(link.chunkSize).toBe(20);
		expect(joined(p.writes)).toEqual(bytes);
	});

	test('a printer that stops returning credits fails the send', async () => {
		fakePrinter({ returnCredits: false });
		const link = await connect({ creditTimeoutMs: 20 });
		await expect(link.send(job(240 * 8))).rejects.toThrow(/stopped taking data/);
	});
});

const STATUS = '\x1b!?';
const CONFIG = 'CONFIG?\r\n';
const pm220s = (replies: Record<string, number[]> = {}) =>
	fakePrinter({ name: 'PM220S', announces: false, replies });

describe('queries', () => {
	test('readStatus returns the status byte', async () => {
		pm220s({ [STATUS]: [0x20] });
		expect(await (await connect()).readStatus()).toBe(0x20);
	});

	test('readConfig parses the versions out of CONFIG?', async () => {
		const text = [...'CONFIG '].map((c) => c.charCodeAt(0));
		pm220s({ [CONFIG]: [...text, 0x00, 0xcb, 0x00, 0, 3, 0, 1, 29, 2, 1, 0x0d, 0x0a] });
		expect(await (await connect()).readConfig()).toEqual({
			dpi: 203,
			hardware: '0.3.0',
			firmware: '1.29.2'
		});
	});

	test('a printer that answers nothing is not asked', async () => {
		const p = fakePrinter();
		const link = await connect();
		expect(await link.readStatus()).toBeNull();
		expect(await link.readConfig()).toBeNull();
		expect(p.writes).toEqual([]);
	});

	test('silence is null, not an error, and the link still prints after it', async () => {
		const p = pm220s();
		const link = await connect({ replyTimeoutMs: 10 });
		expect(await link.readStatus()).toBeNull();
		const bytes = job(400);
		await link.send(bytes);
		expect(joined(p.writes.slice(1))).toEqual(bytes);
	});

	test('a query waits behind a job instead of landing inside its bitmap', async () => {
		const p = pm220s({ [STATUS]: [0x00] });
		const link = await connect();
		const bytes = new Uint8Array(900).fill(0xaa);
		const [, status] = await Promise.all([link.send(bytes), link.readStatus()]);
		expect(status).toBe(0);
		expect(joined(p.writes)).toEqual(joined([bytes, Uint8Array.of(0x1b, 0x21, 0x3f)]));
	});

	test('a reply of the wrong shape is not taken for the status byte', async () => {
		// the two-byte value `ff01` holds at rest, as a stray notification
		pm220s({ [STATUS]: [0x00, 0x00] });
		expect(await (await connect({ replyTimeoutMs: 10 })).readStatus()).toBeNull();
	});
});
