import type { RasterRow } from './raster.js';

/** Dots per millimetre at 203 dpi, the resolution of every printer verified here. */
export const DOTS_PER_MM = 8;

/**
 * How the printer finds the start of each label.
 *
 * - `gap`: die-cut labels on a liner, found by the see-through gap between them.
 * - `mark`: continuous stock with a black mark printed on the back.
 * - `continuous`: no marks at all; the label is exactly as long as `heightMm`.
 */
export type MediaType = 'gap' | 'mark' | 'continuous';

export interface LabelOptions {
	/** Label width across the head. TSPL clips anything drawn past it. */
	widthMm: number;
	/** Label length along the feed. */
	heightMm: number;
	media?: MediaType;
	/** Gap or mark length. Ignored for continuous stock. */
	gapMm?: number;
	/** Burn darkness, 0–15. */
	density?: number;
	/** Copies of this label. They cost nothing extra on the wire. */
	copies?: number;
	/**
	 * TSPL `DIRECTION`: 0 prints the raster as drawn with its top leaving the
	 * printer first, 1 turns it half a turn. Not a quarter turn: rotating a
	 * design to fit the stock is the caller's job.
	 */
	direction?: 0 | 1;
	/** Where the raster's top-left corner lands on the label, in dots. */
	x?: number;
	y?: number;
}

export const DEFAULT_DENSITY = 8;
export const DEFAULT_GAP_MM = 3;

const enc = new TextEncoder();

/** TSPL takes decimals but chokes on exponents; two places is finer than a dot. */
function mm(n: number): string {
	return `${Math.round(n * 100) / 100} mm`;
}

function int(name: string, n: number, min: number, max: number): number {
	if (!Number.isInteger(n) || n < min || n > max) {
		throw new RangeError(`${name} must be an integer from ${min} to ${max}, got ${n}`);
	}
	return n;
}

/**
 * Pack rows of dots into TSPL `BITMAP` data: MSB first, rows padded to whole
 * bytes, and **1 is white**. That last part is the inverse of the row
 * convention above and of most raster formats, so it is the bug to expect:
 * get it backwards and the label comes out a solid black slab with the design
 * cut out of it. Padding is white for the same reason.
 *
 * Every row must be the same width. A ragged row would not hang the printer
 * the way it does under YPL, but it would shear everything below it sideways,
 * so it is refused rather than sent.
 */
export function packBitmap(rows: RasterRow[]): { widthBytes: number; data: Uint8Array } {
	const width = rows[0]?.length ?? 0;
	const widthBytes = Math.ceil(width / 8);
	const data = new Uint8Array(widthBytes * rows.length).fill(0xff);
	rows.forEach((row, y) => {
		if (row.length !== width) {
			throw new RangeError(`row ${y} is ${row.length} dots wide, expected ${width}`);
		}
		const base = y * widthBytes;
		for (let x = 0; x < width; x++) {
			if (row[x]) data[base + (x >> 3)] &= ~(0x80 >> (x & 7));
		}
	});
	return { widthBytes, data };
}

function concat(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/**
 * One complete TSPL job for a single raster label: page setup, the bitmap,
 * and the print command. The whole thing is self-contained, so a batch is
 * just these laid end to end and a dropped job never leaves state behind for
 * the next one.
 *
 * Only `BITMAP` draws. The printer's own fonts and barcode symbologies are
 * deliberately unused: a host-side raster is the only way the preview can be
 * trusted to match the paper.
 */
export function buildLabel(rows: RasterRow[], options: LabelOptions): Uint8Array {
	const {
		widthMm,
		heightMm,
		media = 'gap',
		gapMm = DEFAULT_GAP_MM,
		density = DEFAULT_DENSITY,
		copies = 1,
		direction = 0,
		x = 0,
		y = 0
	} = options;
	if (!(widthMm > 0) || !(heightMm > 0)) {
		throw new RangeError(`label size must be positive, got ${widthMm} x ${heightMm} mm`);
	}
	if (rows.length === 0 || rows[0].length === 0) throw new RangeError('raster is empty');
	int('density', density, 0, 15);
	int('copies', copies, 1, 65535);
	int('x', x, 0, 65535);
	int('y', y, 0, 65535);

	const gap =
		media === 'mark'
			? `BLINE ${mm(gapMm)}, 0 mm`
			: `GAP ${media === 'continuous' ? '0 mm' : mm(gapMm)}, 0 mm`;
	const { widthBytes, data } = packBitmap(rows);
	const head = [
		`SIZE ${mm(widthMm)}, ${mm(heightMm)}`,
		gap,
		`DIRECTION ${direction}`,
		`DENSITY ${density}`,
		'CLS',
		`BITMAP ${x},${y},${widthBytes},${rows.length},0,`
	].join('\r\n');
	return concat([enc.encode(head), data, enc.encode(`\r\nPRINT 1,${copies}\r\n`)]);
}
