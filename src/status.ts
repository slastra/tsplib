/**
 * What a printer says about itself, on the ones that say anything.
 *
 * The POLONO PM220S answers on `ff01`, the notify characteristic the Y43BT
 * and CTP800BD leave silent. Two queries are used here: TSPL's own status
 * byte, and the vendor's `CONFIG?`.
 */

/** TSPL's status query. It is three bytes with no line ending. */
export const STATUS_QUERY = Uint8Array.of(0x1b, 0x21, 0x3f);

/** The vendor's version query, a text line like any TSPL command. */
export const CONFIG_QUERY = new TextEncoder().encode('CONFIG?\r\n');

/**
 * The bits of the TSPL status byte, as TSC documents them. On the PM220S only
 * `0x00` (ready) and `0x20` (printing) have been seen on the wire; the fault
 * bits are the standard's, not yet provoked on hardware.
 */
export const Status = {
	HeadOpen: 0x01,
	PaperJam: 0x02,
	OutOfPaper: 0x04,
	OutOfRibbon: 0x08,
	Paused: 0x10,
	Printing: 0x20,
	OtherError: 0x80
} as const;

const NAMES: [number, string][] = [
	[Status.HeadOpen, 'lid open'],
	[Status.PaperJam, 'paper jam'],
	[Status.OutOfPaper, 'out of paper'],
	[Status.OutOfRibbon, 'out of ribbon'],
	[Status.Paused, 'paused'],
	[Status.Printing, 'printing'],
	[Status.OtherError, 'error']
];

/** Whether the status byte reports a fault. Printing and paused are not faults. */
export function isFault(status: number): boolean {
	return (status & ~(Status.Printing | Status.Paused)) !== 0;
}

/** The status byte in words: "ready", "printing", "lid open, out of paper". */
export function describeStatus(status: number): string {
	if (status === 0) return 'ready';
	const said = NAMES.filter(([bit]) => status & bit).map(([, name]) => name);
	return said.length ? said.join(', ') : `status 0x${status.toString(16).padStart(2, '0')}`;
}

/** The answer to `CONFIG?`. */
export interface PrinterConfig {
	/** Dots per inch. */
	dpi: number;
	/** Hardware revision, "0.3.0" style. */
	hardware: string;
	/** Firmware version, "1.29.2" style. */
	firmware: string;
}

const CONFIG_HEADER = 'CONFIG ';

/**
 * Parse a `CONFIG?` reply, or return null for anything else:
 *
 *   "CONFIG " 00 cb 00 | 00 03 00 | 01 1d 02 | 01 | \r\n
 *             ^203 dpi   ^hw 0.3.0  ^fw 1.29.2 ^settings
 *
 * The layout is the one documented for the sibling P31S, and a PM220S reply
 * fits it byte for byte.
 */
export function parseConfig(raw: Uint8Array): PrinterConfig | null {
	if (raw.length < 16) return null;
	for (let i = 0; i < CONFIG_HEADER.length; i++) {
		if (raw[i] !== CONFIG_HEADER.charCodeAt(i)) return null;
	}
	const version = (at: number) => `${raw[at]}.${raw[at + 1]}.${raw[at + 2]}`;
	return { dpi: raw[8], hardware: version(10), firmware: version(13) };
}
