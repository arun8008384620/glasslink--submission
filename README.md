# GlassLink G1 — BLE Companion App Simulator

Internship assignment submission for the **IoT and BLE Application Developer** role.

---

## Repository Structure

```
glasslink/
├── core-1/          Protocol parser & builder (TypeScript)
│   ├── protocol.ts       Main implementation
│   ├── protocol.test.ts  26 unit tests
│   ├── package.json
│   └── tsconfig.json
├── core-2/          Live device simulator (React + Vite)
│   ├── src/
│   │   ├── App.tsx        Main simulator UI
│   │   ├── App.css        Styles
│   │   ├── protocol.ts    Shared protocol module
│   │   ├── index.css      Global styles
│   │   └── main.tsx       Entry point
│   ├── index.html
│   ├── package.json
│   └── vite.config.ts
├── bonus/           Voice Intent Classifier (Option B)
│   ├── classifier.ts      Implementation
│   └── DESIGN.md          1-page design document
└── README.md        This file
```

---

## How to Run

### Core 1 — Protocol Parser

```bash
cd core-1
npm install
npm test          # runs protocol.test.ts via ts-node
```

Expected output: `26 passed, 0 failed`

### Core 2 — Live Device Simulator

```bash
cd core-2
npm install
npm run dev       # starts Vite dev server at http://localhost:5173
```

Open `http://localhost:5173` in your browser.

### Bonus — Voice Intent Classifier

```bash
cd bonus
npx ts-node classifier.ts   # runs built-in demo with 13 test inputs
```

---

## Packet Protocol Summary

```
Header  2 bytes  | 0xAB 0x55 (app→device) / 0xAC 0x55 (device→app)
Length  2 bytes  | Big-endian. Covers cmd(1) + data(N) + crc(1)
Command 1 byte   | See CommandCode enum
Data    N bytes  | Command-specific payload
CRC     1 byte   | (cmd + sum(data)) & 0xFF
```

Commands implemented: `SET_LED_BRIGHTNESS`, `GET_BATTERY`, `TAKE_PHOTO`,
`ACTION_SYNC`, `CHARGING_STATUS`, `SYNC_PHONE_TIME`

---

## Assumptions

The spec has intentional gaps. Here is how I handled each:

| Gap | Assumption & Rationale |
|---|---|
| **Concatenated packets** | The `StreamingBuffer` class greedily parses all complete packets from the buffer front, returning all of them. |
| **Fragmented packets** | Partial bytes are retained in the buffer. The next `push()` call completes the packet. This mirrors real BLE MTU fragmentation. |
| **Bad header sync** | Advance one byte at a time until a valid `0xAB55` or `0xAC55` header is found. Log each discarded byte. |
| **Corrupted CRC** | `parsePacket` returns a packet with `crcValid: false`, not `null`. The caller decides to discard or log. This way the hex dump still shows the bad packet. |
| **Zero-length data** | Padded to `[0x00]` per the spec note. Length field is therefore 3. |
| **Max packet size** | Sanity cap of 512 bytes on the length field to prevent memory exhaustion from a corrupt length value. |
| **Unknown commands** | Parsed structurally; `interpretPacket` returns a descriptive "Unknown Command" string rather than throwing. |
| **GET_BATTERY direction** | Request is app→device (no data); reply is device→app (level + charging status). The simulator simulates both sides. |
| **BLE MTU limits** | Real BLE 4.x MTU is 23 bytes (20 bytes payload). The `SYNC_PHONE_TIME` packet (14 bytes total) and `ACTION_SYNC` (15 bytes total) both fit within this limit. The simulator does not fragment — but `StreamingBuffer` handles fragmentation if they did. |

---

## Trade-offs

- **No external test framework**: the test runner is a ~30-line custom implementation. This keeps `core-1` dependency-free and makes the tests runnable with just `ts-node`. In production I would use Vitest or Jest.
- **Simulator uses in-memory state** (no BLE Web API): the assignment asks to simulate without hardware. A real app would use `react-native-ble-plx` or the Web Bluetooth API.
- **Chaos mode runs client-side**: corruption happens before `parsePacket` is called, so the receiving side always sees the corrupted bytes. In a real system, corruption happens on the wire.
- **Keyword classifier vs. ML**: the bonus classifier is zero-dependency and sub-millisecond. See `bonus/DESIGN.md` for the full rationale.

---

## What I Would Do Differently With More Time

1. **Packet fragmentation in simulator**: actually split large packets across multiple simulated BLE notifications to exercise the `StreamingBuffer` visually.
2. **Jest/Vitest**: replace the custom test runner with a proper framework for better error diffs and coverage reporting.
3. **RSSI simulation**: add a signal strength indicator that varies over time and correlates with chaos mode corruption rate.
4. **Image transfer protocol** (Bonus Option A): design a sliding-window reassembly protocol with sequence numbers and retransmit requests, then apply CLAHE contrast enhancement for AI text recognition.
5. **Real BLE Web API integration**: the architecture of `protocol.ts` is intentionally transport-agnostic — plugging in the Web Bluetooth API would require only wrapping `characteristic.writeValue()` / `oncharacteristicvaluechanged` around the existing `buildPacket` / `parsePacket` calls.

---

## BLE Notes Researched

- **ATT_MTU default**: 23 bytes (20 bytes usable payload) for BLE 4.x. BLE 5.x supports up to 251 bytes with Data Length Extension.
- **Notification vs indication**: notifications are fire-and-forget (no ACK); indications require acknowledgement. The GlassLink spec uses notifications based on the streaming nature of action sync events.
- **GATT characteristic UUID**: not specified in the assignment. In practice, we would define a custom 128-bit UUID for the GlassLink service and separate UUIDs for TX/RX characteristics.
- **Connection interval**: typical range 7.5 ms – 4 s. For real-time action sync, 20–50 ms is appropriate.
