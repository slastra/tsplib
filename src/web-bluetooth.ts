import { CreditGate, parseFlow } from './flow.js';
import { PRINTERS, knownPrinter, type KnownPrinter } from './printers.js';
import { CONFIG_QUERY, STATUS_QUERY, parseConfig, type PrinterConfig } from './status.js';
import type { Link } from './transport.js';

export { PRINTERS, knownPrinter, type KnownPrinter };

/**
 * The module advertises `0x18f0` (write `2af1`), the service most cheap BLE
 * printers carry TSPL on. On the Y43BT that one accepts writes and does
 * nothing with them. The printer is on `ff00`.
 */
const SERVICE = 0xff00;
const WRITE_UUID = 0xff02;
const FLOW_UUID = 0xff03;
/** Where a printer that answers queries answers them. */
const REPLY_UUID = 0xff01;

/** The 23-byte default ATT MTU, less the 3-byte write header. Always safe. */
const SAFE_CHUNK = 20;

export interface ConnectOptions {
	/**
	 * Device name prefix to match. Left out, the chooser offers every printer in
	 * {@link PRINTERS}, so one Connect reaches whichever is switched on.
	 *
	 * The Y43BT advertises twice, `Y43BT-XXXX` over classic Bluetooth and
	 * `Y43BT-XXXX_LE` over BLE; the `_LE` one is the one with the GATT services.
	 */
	namePrefix?: string;
	/**
	 * Largest GATT write to attempt. The printer announces its own limit on
	 * the flow channel (244 on the Y43BT) and the smaller of the two wins. A
	 * printer that announces none, like the PM220S, uses the size in its
	 * {@link PRINTERS} entry instead. If the browser's link turns out not to
	 * have negotiated a big enough MTU, the first oversized write fails and the
	 * link drops to 20 bytes for good.
	 */
	maxChunk?: number;
	/** How long to wait for the printer to return a credit before giving up. */
	creditTimeoutMs?: number;
	/** How long to wait for the answer to a status or config query. */
	replyTimeoutMs?: number;
	/**
	 * Whether to meter writes by the credits on the flow channel. The Y43BT
	 * returns one credit per write; the Core Innovations CTP800BD grants ten
	 * on subscribing and never returns another, so metering it stalls on the
	 * eleventh write. With `false` the writes go out back to back, which that
	 * printer takes without loss, but a jammed or empty printer then no longer
	 * fails the send: there is no fault signal left.
	 *
	 * Left out, it follows the picked printer's entry in {@link PRINTERS}, and
	 * is `true` for a printer not in it.
	 */
	credits?: boolean;
	/** Fires if the printer drops the GATT link. */
	onDisconnect?: () => void;
}

/** A connected printer. Extends {@link Link}, so it drives `printJob` directly. */
export interface BluetoothLink extends Link {
	readonly deviceName: string;
	/** The known printer the device turned out to be, or null for any other. */
	readonly printer: KnownPrinter | null;
	/** Whether writes are metered by credits on this link. */
	readonly credits: boolean;
	/** The write size currently in use, in bytes. */
	readonly chunkSize: number;
	/**
	 * The TSPL status byte (`ESC !?`), for `describeStatus` and `isFault`. Null
	 * on a printer that answers no queries, and when this one does not answer
	 * in time. The query waits its turn behind any job already being sent, so
	 * it can never land in the middle of a label's bitmap.
	 */
	readStatus(): Promise<number | null>;
	/** Resolution and versions from `CONFIG?`. Null as for `readStatus`. */
	readConfig(): Promise<PrinterConfig | null>;
	disconnect(): void;
}

/** Whether this browser exposes Web Bluetooth at all (Chromium only). */
export function hasBluetooth(): boolean {
	return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

/** Web Bluetooth is unavailable on insecure origins, localhost excepted. */
export function isSecureContext(): boolean {
	return typeof window !== 'undefined' && window.isSecureContext;
}

/** Both conditions the browser must meet. */
export function isSupported(): boolean {
	return hasBluetooth() && isSecureContext();
}

/**
 * Connect to a printer over Web Bluetooth.
 *
 * Discovery matches on device NAME, never on service UUID: a service-UUID
 * filter makes Chrome push a `SetDiscoveryFilter` UUID list to BlueZ, which
 * segfaults `bluetoothd` 5.87 on desktop Linux. `getDevices()` is tried first
 * so an already-permitted printer reconnects with no chooser at all.
 *
 * Must be called from a user gesture, per the Web Bluetooth spec.
 */
export async function connect(options: ConnectOptions = {}): Promise<BluetoothLink> {
	const {
		namePrefix,
		maxChunk = 240,
		creditTimeoutMs = 10000,
		replyTimeoutMs = 2000,
		onDisconnect
	} = options;
	const prefixes = namePrefix === undefined ? PRINTERS.map((p) => p.namePrefix) : [namePrefix];

	const device = await pickDevice(prefixes);
	const printer = knownPrinter(device.name ?? '') ?? null;
	const credits = options.credits ?? printer?.credits ?? true;
	if (!device.gatt) throw new Error('device has no GATT server');
	device.addEventListener('gattserverdisconnected', () => onDisconnect?.());

	const service = await (await device.gatt.connect()).getPrimaryService(SERVICE);
	const writeChar = await service.getCharacteristic(WRITE_UUID);
	const flowChar = await service.getCharacteristic(FLOW_UUID);

	const gate = new CreditGate();
	let chunk = printer?.chunkBytes ? Math.min(maxChunk, printer.chunkBytes) : SAFE_CHUNK;
	let shrunk = false;

	// The listener goes on before notifications start: the opening credit
	// grant arrives the moment the subscription does, and missing it would
	// leave the link waiting for credits the printer thinks it already gave.
	flowChar.addEventListener('characteristicvaluechanged', (e) => {
		const value = (e.target as BluetoothRemoteGATTCharacteristic).value;
		if (!value) return;
		const msg = parseFlow(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
		if (msg.kind === 'credit') gate.grant(msg.count);
		else if (msg.kind === 'mtu' && !shrunk)
			chunk = Math.max(SAFE_CHUNK, Math.min(maxChunk, msg.bytes));
	});
	await flowChar.startNotifications();

	// Replies are matched to whoever is waiting for one. With nobody waiting
	// they are dropped: the printer says nothing unasked.
	let onReply: ((bytes: Uint8Array) => void) | null = null;
	let replyChar: BluetoothRemoteGATTCharacteristic | null = null;
	if (printer?.status) {
		replyChar = await service.getCharacteristic(REPLY_UUID);
		replyChar.addEventListener('characteristicvaluechanged', (e) => {
			const value = (e.target as BluetoothRemoteGATTCharacteristic).value;
			if (value) onReply?.(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
		});
		await replyChar.startNotifications();
	}

	// One job at a time: two interleaved sends would splice two labels' bytes
	// together, which TSPL cannot recover from.
	let queue: Promise<void> = Promise.resolve();

	async function sendNow(bytes: Uint8Array) {
		let at = 0;
		while (at < bytes.length) {
			if (credits) await gate.take(creditTimeoutMs);
			const size = chunk;
			try {
				await writeChar.writeValueWithoutResponse(
					bytes.slice(at, at + size) as Uint8Array<ArrayBuffer>
				);
			} catch (err) {
				// Nothing went out, so the credit is still ours. An oversized write
				// is the one failure worth retrying, smaller; anything else is real.
				if (credits) gate.grant(1);
				if (size <= SAFE_CHUNK) throw err;
				chunk = SAFE_CHUNK;
				shrunk = true;
				continue;
			}
			at += size;
		}
	}

	/**
	 * Send a query and wait for the first reply `accept` recognizes. It runs
	 * on the same queue as `send`, so it goes out between jobs, never inside
	 * one, and two queries cannot take each other's answers.
	 */
	function ask<T>(query: Uint8Array, accept: (bytes: Uint8Array) => T | null): Promise<T | null> {
		if (!replyChar) return Promise.resolve(null);
		const run = queue.then(async () => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				const reply = new Promise<T | null>((resolve) => {
					onReply = (bytes) => {
						const hit = accept(bytes);
						if (hit !== null) resolve(hit);
					};
					timer = setTimeout(() => resolve(null), replyTimeoutMs);
				});
				await sendNow(query);
				return await reply;
			} finally {
				clearTimeout(timer);
				onReply = null;
			}
		});
		queue = run.then(
			() => {},
			() => {}
		);
		// a query that could not be sent is an unanswered one, not a failed job
		return run.catch(() => null);
	}

	return {
		deviceName: device.name ?? prefixes[0],
		printer,
		credits,
		get chunkSize() {
			return chunk;
		},
		send(bytes) {
			const run = queue.then(() => sendNow(bytes));
			queue = run.catch(() => {});
			return run;
		},
		// the status reply is the one byte; anything longer is some other answer
		readStatus: () => ask(STATUS_QUERY, (bytes) => (bytes.length === 1 ? bytes[0] : null)),
		readConfig: () => ask(CONFIG_QUERY, parseConfig),
		disconnect() {
			device.gatt?.disconnect();
		}
	};
}

async function pickDevice(prefixes: string[]): Promise<BluetoothDevice> {
	const matching = (name = '') => prefixes.some((prefix) => name.startsWith(prefix));
	if (navigator.bluetooth.getDevices) {
		try {
			// With more than one printer permitted, this takes the first, whether
			// it is switched on or not. A caller that sees the connect fail can
			// forget() it, and the next connect opens the chooser.
			const known = await navigator.bluetooth.getDevices();
			const matches = known.filter((d) => matching(d.name));
			// a dual-mode printer can leave both of its names permitted; the LE one
			// is the one with the GATT services
			const hit = matches.find((d) => d.name?.endsWith('_LE')) ?? matches[0];
			if (hit) return hit;
		} catch {
			// permissions backend unavailable: fall through to a chooser
		}
	}
	return navigator.bluetooth.requestDevice({
		filters: prefixes.map((namePrefix) => ({ namePrefix })),
		optionalServices: [SERVICE]
	});
}
