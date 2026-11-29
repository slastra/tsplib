# Findings: Labeer Y43BT and Core Innovations CTP800BD over BLE

How the Y43BT's BLE interface was mapped, on 2026-11-03, with a Labeer Y43BT on the bench and [bleak](https://github.com/hbldh/bleak) on Linux (BlueZ). Every claim below was checked on paper or on the wire.

## The advertisement

The printer is dual-mode and shows up twice:

| Name            | Address                      | Transport         |
| --------------- | ---------------------------- | ----------------- |
| `Y43BT-69B2`    | `28:D4:1E:FA:69:B2`          | classic Bluetooth |
| `Y43BT-69B2_LE` | `E8:D4:1E:FA:69:B2` (random) | BLE               |

The LE advertisement lists service UUIDs `18f0` and `fee7` (the Tencent/WeChat service), and manufacturer data carrying the classic MAC.

## The GATT table

| Service                | Characteristics                            | What it turned out to be                                                                                         |
| ---------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `18f0`                 | `2af1` write, `2af0` notify                | The usual home of TSPL on cheap BLE printers. **Accepts writes and does nothing.** No reply, no motor, no print. |
| `ff00`                 | `ff02` write, `ff01` notify, `ff03` notify | **The printer.** TSPL on `ff02`, credit flow on `ff03`.                                                          |
| `ff80`                 | `ff82` write, `ff81` notify                | The BT module's AT command channel: anything else gets `\r\nERROR\r\n`.                                          |
| `49535343-fe7d-…`      | ISSC transparent UART                      | Answers every write with `00 00 00 f7 01`, whatever was sent.                                                    |
| `fff0`, `ff10`, `fee7` | assorted                                   | Silent to everything tried.                                                                                      |

## Finding the channel

Status queries first, since they print nothing: TSPL `~!T` (model name), `ESC !?` (status byte) and `~!I`, `~!F`, plus ESC/POS `DLE EOT 1` and `GS I C`, sent to every writable characteristic in turn with every notify characteristic subscribed. **None got a printer reply on any channel.** That left a test print as the only way to tell.

A minimal TSPL job (`SIZE`, `GAP`, `DIRECTION`, `DENSITY`, `CLS`, `BOX`, `TEXT`, `BAR`, `PRINT`) on `2af1` did nothing at all. The same job on `ff02` started the motor, and on a clean paper path printed exactly as drawn.

## The credit channel (`ff03`)

On subscribing, `ff03` notifies two messages at once:

```
01 07       7 credits
02 f4 00    244, little-endian: the largest write the module takes
```

Every write to `ff02` is then answered with `01 01`: one credit back. A job sent spending one credit per write, and waiting when none were left, never stalled. One credit covers one write of any size up to the limit, so a 240-byte write costs no more than a 20-byte one.

## Rasters

`BITMAP x,y,widthBytes,height,0,<data>` with mode 0 (overwrite) prints correctly with MSB-first packing and **1 = white**, the polarity already used by working USB TSPL code for a different printer.

An 800 × 600 raster (60 KB) with a millimetre ruler, large text, and 1-, 2- and 4-dot checkerboards printed flawlessly. The 1-dot checker came out as an even grey, which confirms the advertised 203 dpi (8 dots/mm). At a 247-byte ATT MTU with 240-byte writes, the whole job transferred in 2.7 s.

## Units and width

`SIZE 101.6 mm, 152.4 mm` and `GAP 3 mm, 0 mm` are accepted, so millimetres work as well as inches.

A 112 mm ruler printed under that `SIZE` stopped right after its 101 mm tick. That is the 813-dot label width, not the head: TSPL clips at `SIZE`. So the head prints at least 101.6 mm, and its real width is still unmeasured.

## Media

4 × 6 in gap stock prints cleanly. 2 × 1 in stock first printed the start of a label and then jammed, twice, on adhesive left in the paper path. Once that was cleaned out it printed without issue from printrow, placed correctly with the raster at `x = 0`, so the printer positions a narrow label from `SIZE` itself.

On 2 × 1 in stock the Y43BT prints about 2 mm low, every label alike; a CTP800BD prints the same job where it's drawn. TSPL's `SHIFT -16` made no difference on the Y43BT, so it seems to ignore `SHIFT`; moving the raster up 16 rows inside the label fixes it.

## Still open

- The true head width, which needs a `SIZE` wider than 4 in.
- Any status query this printer answers, if one exists. The vendor app (Flashlabel Pro) would show it in an HCI snoop.

## Core Innovations CTP800BD

Probed on 2026-11-04, with raw LE ATT sockets on Linux (bluetoothd bypassed, for the reason below) and then from Chrome.

### Same module, different name

It advertises as `Shipping Printer-B863` on a **public** address, `02:3F:05:B8:B8:63`, with service UUIDs `e7810a71-73ae-499d-8c15-faa9aef0c3f2` and the classic SPP `1101`. The GATT table matches the Y43BT's where it matters: `ff00` with `ff02` write, `ff01` and `ff03` notify, and `18f0`/`2af1` again. It also carries `e7810a71-…` (characteristic `bef8d6c9-…`) and the ISSC UART service, but no `ff80` AT channel.

TSPL on `ff02` prints: first a hand-written `TEXT`/`BOX`/`BAR` job, then a full 4 × 6 in raster from `buildLabel` (816 × 1216, 124,133 bytes) with an edge border, a millimetre ruler and 1-, 2- and 4-dot checkerboards. It came out complete and clean, and the ruler burned past its 100 mm tick. The product page gives the print width as 4.01 in. None of `ESC !?`, `~!T`, `~!I`, `~!F`, `~HS`, `ESC !S` or `~!@` got a reply on any channel.

### It never returns credits

On subscribing, `ff03` notifies:

```
01 0a       10 credits
02 b6 00    182: the largest write the module takes
```

After that it never sent anything else on `ff03`: no credit back after any write, during a job or in the seconds after it. The full raster went out as 683 back-to-back 182-byte writes with no gating at all, in 1.6 s from the host's side, and printed without loss. Metering it by credits would stall on the eleventh write, so `connect` takes `credits: false` for it.

### Linux: BlueZ connects over classic

The printer runs classic and LE on the same public address, and its advertising flags (`0x02`) do not mark BR/EDR as unsupported. For a device like that, BlueZ's `Device1.Connect` picks BR/EDR: a classic bond always wins, and otherwise the "last seen" tie between the two bearers breaks toward classic. A `btmon` capture of Chrome's `gatt.connect()` shows HCI `Create Connection` (the BR/EDR page, `0x01|0x0005`), then SDP on PSM 1, then a disconnect about five seconds later, because there is no GATT over classic. Chrome reports `NetworkError: Unknown error when connecting to the device`.

BlueZ 5.87 has a per-device `PreferredBearer` property, but only with `Experimental = true` in `/etc/bluetooth/main.conf`. With that on and the property set to `le` (and `Trusted` set to true), Chrome connected over LE and printed. A classic pairing from the desktop's Bluetooth settings also forces BR/EDR, so the printer should not be paired there.
