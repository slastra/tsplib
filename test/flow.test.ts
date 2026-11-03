import { describe, expect, test } from 'bun:test';
import { CreditGate, parseFlow } from '../src/flow.js';

describe('parseFlow', () => {
	test('reads the messages a Y43BT sends on subscribing', () => {
		expect(parseFlow(Uint8Array.from([0x01, 0x07]))).toEqual({ kind: 'credit', count: 7 });
		expect(parseFlow(Uint8Array.from([0x02, 0xf4, 0x00]))).toEqual({ kind: 'mtu', bytes: 244 });
	});

	test('passes anything else through untouched', () => {
		const raw = Uint8Array.from([0x09, 0x01]);
		expect(parseFlow(raw)).toEqual({ kind: 'unknown', raw });
		expect(parseFlow(Uint8Array.from([0x01])).kind).toBe('unknown');
	});
});

describe('CreditGate', () => {
	test('spends credits it holds without waiting', async () => {
		const gate = new CreditGate();
		gate.grant(2);
		await gate.take(10);
		await gate.take(10);
		expect(gate.available).toBe(0);
	});

	test('parks writers until a credit returns, first come first served', async () => {
		const gate = new CreditGate();
		const order: number[] = [];
		const a = gate.take(1000).then(() => order.push(1));
		const b = gate.take(1000).then(() => order.push(2));
		gate.grant(1);
		await a;
		expect(order).toEqual([1]);
		gate.grant(1);
		await b;
		expect(order).toEqual([1, 2]);
		expect(gate.available).toBe(0);
	});

	test('a printer that stops returning credits fails the write instead of hanging it', async () => {
		const gate = new CreditGate();
		await expect(gate.take(5)).rejects.toThrow(/stopped taking data/);
		// the timed-out writer must not swallow the next credit
		gate.grant(1);
		expect(gate.available).toBe(1);
	});
});
