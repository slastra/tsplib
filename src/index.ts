/**
 * tsplib — TSPL raster label printing, for printers that hide TSPL behind an
 * undocumented BLE channel, credit-metered or not.
 *
 * This entry point is pure: no DOM, no Node APIs, no dependencies. The Web
 * Bluetooth transport lives behind `tsplib/web-bluetooth` so importing the job
 * builder never drags browser types in.
 */

export {
	DOTS_PER_MM,
	DEFAULT_DENSITY,
	DEFAULT_GAP_MM,
	packBitmap,
	buildLabel,
	type MediaType,
	type LabelOptions
} from './tspl.js';

export {
	THRESHOLD,
	lumaOverWhite,
	imageDataToRows,
	type RasterRow,
	type PixelSource
} from './raster.js';

export { parseFlow, CreditGate, type FlowMessage } from './flow.js';

export { printJob, type Link, type PrintJobOptions } from './transport.js';

export {
	STATUS_QUERY,
	CONFIG_QUERY,
	Status,
	isFault,
	describeStatus,
	parseConfig,
	type PrinterConfig
} from './status.js';

export { PRINTERS, knownPrinter, type KnownPrinter } from './printers.js';
