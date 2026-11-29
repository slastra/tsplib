/**
 * The minimum a transport must provide: push bytes at the printer, resolving
 * once they have all been accepted. Web Bluetooth is the one shipped here, but
 * TSPL itself is transport-agnostic, so a USB `/dev/usb/lpN` writer or a
 * classic SPP socket drives `printJob` just as well.
 *
 * There is no status read at this level. Most of these printers answer none of
 * TSPL's (`~!T`, `ESC !?`) or ESC/POS's status queries, so the link's own flow
 * control is the only fault signal they have. The Web Bluetooth link adds
 * `readStatus` for the one that does answer.
 */
export interface Link {
	send(bytes: Uint8Array): Promise<void>;
}

export interface PrintJobOptions {
	/** Called after each label has been handed to the printer. */
	onProgress?: (done: number, total: number) => void;
	/**
	 * Abort between labels. A job stops cleanly; it never tears a label in
	 * half, because a half-sent BITMAP leaves the printer reading the next
	 * job's commands as image data.
	 */
	signal?: AbortSignal;
}

/**
 * Run a print job. Each entry builds one label's TSPL job lazily, so a
 * thousand-row batch does not rasterize a thousand labels up front, and label
 * i+1 is built while label i is on the wire.
 *
 * Returns the number of labels sent, which is less than `builds.length` if the
 * signal aborted. "Sent" is as far as anyone can know: the printer reports
 * nothing back once a label has gone in.
 */
export async function printJob(
	link: Link,
	builds: (() => Promise<Uint8Array>)[],
	{ onProgress, signal }: PrintJobOptions = {}
): Promise<number> {
	let done = 0;
	let next: Promise<Uint8Array> | undefined = builds[0]?.();
	try {
		for (let i = 0; i < builds.length; i++) {
			if (signal?.aborted) break;
			const job = await next!;
			next = builds[i + 1]?.();
			await link.send(job);
			done = i + 1;
			onProgress?.(done, builds.length);
		}
	} finally {
		// a build already started for a label we are not printing must not
		// surface as an unhandled rejection after the caller has moved on
		next?.catch(() => {});
	}
	return done;
}
