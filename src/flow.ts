/**
 * The credit channel that meters writes into the printer.
 *
 * The Y43BT's BLE module exposes TSPL only on service `ff00`: bytes go in on
 * `ff02`, and `ff03` notifies flow-control messages back. Two kinds have been
 * seen, both on subscribing and throughout a job:
 *
 *   01 nn      grant nn more writes (7 on subscribe, then 1 back per write)
 *   02 lo hi   the largest write the module takes, little-endian (f4 00 = 244)
 *
 * One credit buys one GATT write of any size up to that limit, NOT one byte:
 * a 20-byte write and a 240-byte write each cost one and each earn one back.
 * Spending credits only as they arrive is the whole of the backpressure, so
 * there is no pacing timer to tune and no buffer depth to guess.
 */
export type FlowMessage =
	| { kind: 'credit'; count: number }
	| { kind: 'mtu'; bytes: number }
	| { kind: 'unknown'; raw: Uint8Array };

export function parseFlow(raw: Uint8Array): FlowMessage {
	if (raw[0] === 0x01 && raw.length >= 2) return { kind: 'credit', count: raw[1] };
	if (raw[0] === 0x02 && raw.length >= 3) return { kind: 'mtu', bytes: raw[1] | (raw[2] << 8) };
	return { kind: 'unknown', raw };
}

/**
 * Counts credits and parks writers until one is free. Writers are served in
 * the order they asked, so a job's chunks cannot overtake each other.
 */
export class CreditGate {
	private credits = 0;
	private waiters: (() => void)[] = [];

	get available(): number {
		return this.credits;
	}

	grant(count: number): void {
		this.credits += count;
		while (this.credits > 0 && this.waiters.length) {
			this.credits--;
			this.waiters.shift()!();
		}
	}

	/**
	 * Spend one credit, waiting up to `timeoutMs` for the printer to return
	 * one. No status query has been found that this printer answers, so a
	 * stalled credit is the only sign a job gets that something is wrong.
	 *
	 * There is deliberately no abort here. Stopping between two chunks of a
	 * label leaves the TSPL parser owed BITMAP bytes, and it will then read the
	 * next job's commands as image data. Cancel between labels instead.
	 */
	take(timeoutMs: number): Promise<void> {
		if (this.credits > 0 && this.waiters.length === 0) {
			this.credits--;
			return Promise.resolve();
		}
		return new Promise((resolve, reject) => {
			const done = () => {
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(() => {
				this.waiters = this.waiters.filter((w) => w !== done);
				reject(new Error('printer stopped taking data (out of paper, lid open, or jammed?)'));
			}, timeoutMs);
			this.waiters.push(done);
		});
	}
}
