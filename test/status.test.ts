import { describe, expect, test } from 'bun:test';
import { Status, describeStatus, isFault, parseConfig } from '../src/index.js';

describe('describeStatus', () => {
	test('zero is ready', () => {
		expect(describeStatus(0)).toBe('ready');
	});

	test('names each bit that is set', () => {
		expect(describeStatus(Status.Printing)).toBe('printing');
		expect(describeStatus(Status.HeadOpen | Status.OutOfPaper)).toBe('lid open, out of paper');
	});

	test('a byte with only unknown bits is shown rather than hidden', () => {
		expect(describeStatus(0x40)).toBe('status 0x40');
	});
});

describe('isFault', () => {
	test('ready, printing and paused are not faults', () => {
		for (const s of [0, Status.Printing, Status.Paused]) expect(isFault(s)).toBe(false);
	});

	test('anything else is, even while printing', () => {
		expect(isFault(Status.OutOfPaper)).toBe(true);
		expect(isFault(Status.Printing | Status.PaperJam)).toBe(true);
		expect(isFault(0x40)).toBe(true);
	});
});

describe('parseConfig', () => {
	const hex = (s: string) => Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));

	test('reads a PM220S reply, as captured from the printer', () => {
		expect(parseConfig(hex('434f4e4649472000cb000003' + '00011d02010d0a'))).toEqual({
			dpi: 203,
			hardware: '0.3.0',
			firmware: '1.29.2'
		});
	});

	test('anything that is not a CONFIG reply is null', () => {
		expect(parseConfig(hex('00'))).toBeNull();
		expect(parseConfig(hex('42415454455259208000' + '0d0a00000000'))).toBeNull();
	});
});
