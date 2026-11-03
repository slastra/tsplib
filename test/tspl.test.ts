import { describe, expect, test } from 'bun:test';
import { buildLabel, packBitmap } from '../src/tspl.js';
import { imageDataToRows } from '../src/raster.js';

const row = (...dots: number[]) => Uint8Array.from(dots);
const text = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

describe('packBitmap', () => {
	test('1 is white: a fired dot clears its bit, MSB first', () => {
		const { widthBytes, data } = packBitmap([row(1, 0, 0, 0, 0, 0, 0, 1)]);
		expect(widthBytes).toBe(1);
		expect([...data]).toEqual([0b0111_1110]);
	});

	test('pads each row to whole bytes with white, not black', () => {
		// 10 dots: the 6 padding bits must stay set or they print as a stripe
		const { widthBytes, data } = packBitmap([row(1, 1, 1, 1, 1, 1, 1, 1, 1, 1)]);
		expect(widthBytes).toBe(2);
		expect([...data]).toEqual([0x00, 0b0011_1111]);
	});

	test('rows are laid end to end', () => {
		const { data } = packBitmap([row(1, 0, 0, 0, 0, 0, 0, 0), row(0, 1, 0, 0, 0, 0, 0, 0)]);
		expect([...data]).toEqual([0x7f, 0xbf]);
	});

	test('refuses a ragged raster rather than shearing it', () => {
		expect(() => packBitmap([row(1, 0), row(1)])).toThrow(/row 1 is 1 dots wide, expected 2/);
	});
});

describe('buildLabel', () => {
	test('emits the job verified on a Y43BT, byte for byte around the bitmap', () => {
		const job = buildLabel([row(1, 0, 0, 0, 0, 0, 0, 0)], { widthMm: 101.6, heightMm: 152.4 });
		expect(text(job)).toBe(
			'SIZE 101.6 mm, 152.4 mm\r\nGAP 3 mm, 0 mm\r\nDIRECTION 0\r\nDENSITY 8\r\nCLS\r\n' +
				'BITMAP 0,0,1,1,0,\x7f\r\nPRINT 1,1\r\n'
		);
	});

	test('black-mark stock uses BLINE, continuous stock a zero gap', () => {
		const r = [row(0)];
		expect(text(buildLabel(r, { widthMm: 50, heightMm: 30, media: 'mark', gapMm: 2 }))).toContain(
			'\r\nBLINE 2 mm, 0 mm\r\n'
		);
		expect(text(buildLabel(r, { widthMm: 50, heightMm: 30, media: 'continuous' }))).toContain(
			'\r\nGAP 0 mm, 0 mm\r\n'
		);
	});

	test('copies, density, direction and origin reach the job', () => {
		const job = text(
			buildLabel([row(0)], {
				widthMm: 50.8,
				heightMm: 25.4,
				density: 12,
				copies: 3,
				direction: 1,
				x: 16,
				y: 8
			})
		);
		expect(job).toContain('DIRECTION 1\r\nDENSITY 12\r\n');
		expect(job).toContain('BITMAP 16,8,1,1,0,');
		expect(job.endsWith('PRINT 1,3\r\n')).toBe(true);
	});

	test('rounds sizes to hundredths so no exponent or float noise reaches the printer', () => {
		const job = text(buildLabel([row(0)], { widthMm: 0.1 + 0.2, heightMm: 25.4 / 3 }));
		expect(job.startsWith('SIZE 0.3 mm, 8.47 mm\r\n')).toBe(true);
	});

	test('refuses what the printer would misread', () => {
		const r = [row(0)];
		expect(() => buildLabel([], { widthMm: 50, heightMm: 30 })).toThrow(/empty/);
		expect(() => buildLabel(r, { widthMm: 0, heightMm: 30 })).toThrow(/positive/);
		expect(() => buildLabel(r, { widthMm: 50, heightMm: 30, density: 16 })).toThrow(/density/);
		expect(() => buildLabel(r, { widthMm: 50, heightMm: 30, copies: 0 })).toThrow(/copies/);
		expect(() => buildLabel(r, { widthMm: 50, heightMm: 30, x: 1.5 })).toThrow(/x must/);
	});
});

describe('imageDataToRows', () => {
	test('composites alpha over white, so transparent prints nothing', () => {
		const data = Uint8ClampedArray.from([
			0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255, 100, 100, 100, 255
		]);
		expect([...imageDataToRows({ data, width: 4, height: 1 })[0]]).toEqual([1, 0, 0, 1]);
	});
});
