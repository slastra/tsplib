/** A printer this library has been verified on, by what its BLE side advertises. */
export interface KnownPrinter {
	/** What it is sold as. */
	readonly name: string;
	/** Its BLE advertised name, up to the per-unit suffix. */
	readonly namePrefix: string;
	/**
	 * Whether it hands a write credit back for every write. A printer that does
	 * is metered by them; one that does not has to be sent to back to back.
	 */
	readonly credits: boolean;
	/**
	 * Whether it answers queries on `ff01`: the TSPL status byte (`ESC !?`)
	 * and `CONFIG?`. Most of this module family answers nothing at all.
	 */
	readonly status: boolean;
	/**
	 * The write size to use on a printer that never announces one on the flow
	 * channel. Without it such a link stays at 20-byte writes.
	 */
	readonly chunkBytes?: number;
}

/**
 * Every printer verified so far. They share one GATT layout (TSPL on `ff00`,
 * flow on `ff03`) and differ in name, in whether credits come back, and in
 * whether anything answers a query.
 * See FINDINGS.md for each.
 */
export const PRINTERS: readonly KnownPrinter[] = [
	// advertises `Y43BT-XXXX` (classic) and `Y43BT-XXXX_LE`; only `_LE` has GATT
	{ name: 'Labeer Y43BT', namePrefix: 'Y43BT', credits: true, status: false },
	// grants ten credits on subscribing and never returns another
	{
		name: 'Core Innovations CTP800BD',
		namePrefix: 'Shipping Printer',
		credits: false,
		status: false
	},
	// `ff03` stays silent: no credits and no write size, so both are set here.
	// 180 bytes fits the smallest MTU a desktop or phone negotiates with it.
	{ name: 'POLONO PM220S', namePrefix: 'PM220S', credits: false, status: true, chunkBytes: 180 }
];

/** The known printer a BLE device name belongs to, if any. */
export function knownPrinter(deviceName: string): KnownPrinter | undefined {
	return PRINTERS.find((p) => deviceName.startsWith(p.namePrefix));
}
