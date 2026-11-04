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
}

/**
 * Every printer verified so far. They share one BLE module family (TSPL on
 * `ff00`, flow on `ff03`) and differ in name and in whether credits come back.
 * See FINDINGS.md for each.
 */
export const PRINTERS: readonly KnownPrinter[] = [
	// advertises `Y43BT-XXXX` (classic) and `Y43BT-XXXX_LE`; only `_LE` has GATT
	{ name: 'Labeer Y43BT', namePrefix: 'Y43BT', credits: true },
	// grants ten credits on subscribing and never returns another
	{ name: 'Core Innovations CTP800BD', namePrefix: 'Shipping Printer', credits: false }
];

/** The known printer a BLE device name belongs to, if any. */
export function knownPrinter(deviceName: string): KnownPrinter | undefined {
	return PRINTERS.find((p) => deviceName.startsWith(p.namePrefix));
}
