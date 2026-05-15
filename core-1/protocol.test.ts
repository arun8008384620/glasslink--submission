/**
 * GlassLink G1 Protocol — Unit Tests
 * Uses a minimal custom test runner (no external deps required).
 * Run with: npx ts-node protocol.test.ts
 * Or compile first: tsc && node protocol.test.js
 */

import {
  buildPacket,
  parsePacket,
  interpretPacket,
  computeCRC,
  StreamingBuffer,
  Direction,
  CommandCode,
  HEADER_APP_TO_DEVICE,
  HEADER_DEVICE_TO_APP,
} from "./protocol";

// ─── Tiny test runner ────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ✅  ${name}`);
    passed++;
  } catch (e: any) {
    console.log(`  ❌  ${name}`);
    console.log(`       ${e.message}`);
    failed++;
  }
}

function expect(actual: any) {
  return {
    toBe(expected: any) {
      if (actual !== expected)
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    },
    toEqual(expected: any) {
      const a = JSON.stringify(actual);
      const b = JSON.stringify(expected);
      if (a !== b) throw new Error(`Expected ${b}, got ${a}`);
    },
    toBeNull() {
      if (actual !== null) throw new Error(`Expected null, got ${JSON.stringify(actual)}`);
    },
    notToBeNull() {
      if (actual === null) throw new Error(`Expected non-null value`);
    },
    toContain(str: string) {
      if (!String(actual).includes(str))
        throw new Error(`Expected "${actual}" to contain "${str}"`);
    },
    toBeTrue() {
      if (actual !== true) throw new Error(`Expected true, got ${actual}`);
    },
    toBeFalse() {
      if (actual !== false) throw new Error(`Expected false, got ${actual}`);
    },
    toBeGreaterThan(n: number) {
      if (!(actual > n)) throw new Error(`Expected ${actual} > ${n}`);
    },
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

console.log("\n🔬 GlassLink G1 Protocol — Unit Tests\n");

// ── Group 1: CRC ─────────────────────────────────────────────────────────────
console.log("── CRC computation ──");

test("CRC of empty data (treated as [0x00]) = cmd & 0xFF", () => {
  // cmd=0x01, data=[0x00] → (0x01 + 0x00) & 0xFF = 0x01
  expect(computeCRC(0x01, new Uint8Array([0x00]))).toBe(0x01);
});

test("CRC wraps around 0xFF correctly", () => {
  // cmd=0xFF, data=[0x01] → (0xFF + 0x01) & 0xFF = 0x00
  expect(computeCRC(0xff, new Uint8Array([0x01]))).toBe(0x00);
});

// ── Group 2: buildPacket ──────────────────────────────────────────────────────
console.log("\n── buildPacket ──");

test("buildPacket: app→device header bytes are 0xAB 0x55", () => {
  const pkt = buildPacket(0x01, new Uint8Array([0x30]));
  expect(pkt[0]).toBe(0xab);
  expect(pkt[1]).toBe(0x55);
});

test("buildPacket: device→app header bytes are 0xAC 0x55", () => {
  const pkt = buildPacket(0x45, new Uint8Array(9), Direction.DeviceToApp);
  expect(pkt[0]).toBe(0xac);
  expect(pkt[1]).toBe(0x55);
});

test("buildPacket: length field is big-endian covering cmd+data+crc", () => {
  // cmd=0x22, data=[0x30] → length = 1+1+1 = 3
  const pkt = buildPacket(0x22, new Uint8Array([0x30]));
  const length = (pkt[2] << 8) | pkt[3];
  expect(length).toBe(3);
});

test("buildPacket: CRC byte matches expected formula", () => {
  const cmd = 0x01;
  const data = new Uint8Array([0x31]);
  const pkt = buildPacket(cmd, data);
  const expectedCRC = computeCRC(cmd, data);
  expect(pkt[pkt.length - 1]).toBe(expectedCRC);
});

test("buildPacket: zero-length data padded to [0x00]", () => {
  const pkt = buildPacket(0x17, new Uint8Array(0));
  // length should be 3 (cmd:1 + data:1[0x00] + crc:1)
  const length = (pkt[2] << 8) | pkt[3];
  expect(length).toBe(3);
  // data byte should be 0x00
  expect(pkt[5]).toBe(0x00);
});

// ── Group 3: round-trip (build → parse) ──────────────────────────────────────
console.log("\n── Round-trip (buildPacket → parsePacket) ──");

test("Round-trip: Set LED brightness (0x01, medium)", () => {
  const raw = buildPacket(CommandCode.SET_LED_BRIGHTNESS, new Uint8Array([0x31]));
  const parsed = parsePacket(raw);
  expect(parsed).notToBeNull();
  expect(parsed!.command).toBe(CommandCode.SET_LED_BRIGHTNESS);
  expect(parsed!.crcValid).toBeTrue();
  expect(parsed!.data[0]).toBe(0x31);
});

test("Round-trip: Take photo + HD upload (0x22, 0x31)", () => {
  const raw = buildPacket(CommandCode.TAKE_PHOTO, new Uint8Array([0x31]));
  const parsed = parsePacket(raw);
  expect(parsed).notToBeNull();
  expect(parsed!.crcValid).toBeTrue();
  expect(parsed!.command).toBe(CommandCode.TAKE_PHOTO);
});

test("Round-trip: Sync phone time with known timestamp", () => {
  // 2025-06-15 10:30:45
  const data = new Uint8Array([0x07, 0xe9, 0x06, 0x0f, 0x0a, 0x1e, 0x2d]);
  const raw = buildPacket(CommandCode.SYNC_PHONE_TIME, data);
  const parsed = parsePacket(raw);
  expect(parsed).notToBeNull();
  expect(parsed!.crcValid).toBeTrue();
  const interp = interpretPacket(parsed!);
  expect(interp).toContain("2025");
});

test("Round-trip: Action sync (device→app, 9 bytes)", () => {
  const data = new Uint8Array([1, 0, 1, 0, 0, 1, 0, 0, 1]); // photo, mic, nod, worn
  const raw = buildPacket(CommandCode.ACTION_SYNC, data, Direction.DeviceToApp);
  const parsed = parsePacket(raw);
  expect(parsed).notToBeNull();
  expect(parsed!.direction).toBe(Direction.DeviceToApp);
  expect(parsed!.crcValid).toBeTrue();
  const interp = interpretPacket(parsed!);
  expect(interp).toContain("nod");
});

test("Round-trip: Charging status (device→app)", () => {
  const data = new Uint8Array([0x01, 78]); // charging, 78%
  const raw = buildPacket(CommandCode.CHARGING_STATUS, data, Direction.DeviceToApp);
  const parsed = parsePacket(raw);
  expect(parsed).notToBeNull();
  expect(parsed!.crcValid).toBeTrue();
  const interp = interpretPacket(parsed!);
  expect(interp).toContain("78%");
  expect(interp).toContain("Charging");
});

// ── Group 4: CRC failure ──────────────────────────────────────────────────────
console.log("\n── CRC failure handling ──");

test("parsePacket: detects CRC mismatch (crcValid = false, not null)", () => {
  const raw = buildPacket(CommandCode.SET_LED_BRIGHTNESS, new Uint8Array([0x30]));
  // Corrupt the CRC byte (last byte)
  const corrupted = new Uint8Array(raw);
  corrupted[corrupted.length - 1] ^= 0xff;
  const parsed = parsePacket(corrupted);
  expect(parsed).notToBeNull(); // returns a packet, not null
  expect(parsed!.crcValid).toBeFalse();
});

test("interpretPacket: includes CRC warning for invalid packet", () => {
  const raw = buildPacket(CommandCode.SET_LED_BRIGHTNESS, new Uint8Array([0x32]));
  const corrupted = new Uint8Array(raw);
  corrupted[corrupted.length - 1] ^= 0x01;
  const parsed = parsePacket(corrupted)!;
  const interp = interpretPacket(parsed);
  expect(interp).toContain("CRC MISMATCH");
});

// ── Group 5: truncated / malformed input ──────────────────────────────────────
console.log("\n── Truncated / malformed input ──");

test("parsePacket: returns null for empty buffer", () => {
  expect(parsePacket(new Uint8Array(0))).toBeNull();
});

test("parsePacket: returns null for buffer shorter than MIN_PACKET_SIZE", () => {
  expect(parsePacket(new Uint8Array([0xab, 0x55, 0x00]))).toBeNull();
});

test("parsePacket: returns null for wrong header", () => {
  expect(parsePacket(new Uint8Array([0xff, 0xff, 0x00, 0x03, 0x01, 0x00, 0x01]))).toBeNull();
});

test("parsePacket: returns null when buffer shorter than declared length (partial packet)", () => {
  const raw = buildPacket(CommandCode.SYNC_PHONE_TIME, new Uint8Array([0x07, 0xe9, 0x06, 0x0f, 0x0a, 0x1e, 0x2d]));
  // Slice off the last 3 bytes to simulate a partial arrival
  const partial = raw.slice(0, raw.length - 3);
  expect(parsePacket(partial)).toBeNull();
});

test("parsePacket: returns null for insanely large length field (corrupt length)", () => {
  const bad = new Uint8Array([0xab, 0x55, 0xff, 0xff, 0x01, 0x00, 0x01]);
  expect(parsePacket(bad)).toBeNull();
});

// ── Group 6: StreamingBuffer ──────────────────────────────────────────────────
console.log("\n── StreamingBuffer ──");

test("StreamingBuffer: parses two concatenated packets in one push", () => {
  const buf = new StreamingBuffer();
  const p1 = buildPacket(CommandCode.SET_LED_BRIGHTNESS, new Uint8Array([0x30]));
  const p2 = buildPacket(CommandCode.TAKE_PHOTO, new Uint8Array([0x31]));
  const combined = new Uint8Array([...p1, ...p2]);
  buf.push(combined);
  const { packets } = buf.drain();
  expect(packets.length).toBe(2);
  expect(packets[0].command).toBe(CommandCode.SET_LED_BRIGHTNESS);
  expect(packets[1].command).toBe(CommandCode.TAKE_PHOTO);
});

test("StreamingBuffer: handles packet split across two pushes", () => {
  const buf = new StreamingBuffer();
  const raw = buildPacket(CommandCode.SYNC_PHONE_TIME, new Uint8Array([0x07, 0xe9, 0x06, 0x0f, 0x0a, 0x1e, 0x2d]));
  const half = Math.floor(raw.length / 2);
  buf.push(raw.slice(0, half));
  let result = buf.drain();
  expect(result.packets.length).toBe(0); // incomplete
  buf.push(raw.slice(half));
  result = buf.drain();
  expect(result.packets.length).toBe(1);
  expect(result.packets[0].command).toBe(CommandCode.SYNC_PHONE_TIME);
});

test("StreamingBuffer: sync recovery skips garbage bytes before valid packet", () => {
  const buf = new StreamingBuffer();
  const garbage = new Uint8Array([0xde, 0xad, 0xbe, 0xef]); // invalid header bytes
  const valid = buildPacket(CommandCode.GET_BATTERY, new Uint8Array(0));
  buf.push(new Uint8Array([...garbage, ...valid]));
  const { packets, errors } = buf.drain();
  expect(packets.length).toBe(1);
  expect(errors.length).toBeGreaterThan(0); // sync recovery was triggered
});

test("StreamingBuffer: three concatenated packets all parsed correctly", () => {
  const buf = new StreamingBuffer();
  const p1 = buildPacket(CommandCode.SET_LED_BRIGHTNESS, new Uint8Array([0x30]));
  const p2 = buildPacket(CommandCode.CHARGING_STATUS, new Uint8Array([0x01, 85]), Direction.DeviceToApp);
  const p3 = buildPacket(CommandCode.ACTION_SYNC, new Uint8Array(9).fill(0), Direction.DeviceToApp);
  buf.push(new Uint8Array([...p1, ...p2, ...p3]));
  const { packets } = buf.drain();
  expect(packets.length).toBe(3);
});

// ── Group 7: interpretPacket edge cases ───────────────────────────────────────
console.log("\n── interpretPacket edge cases ──");

test("interpretPacket: handles unknown command gracefully", () => {
  // Manually construct a packet with unknown cmd 0xFF
  const raw = buildPacket(0xff, new Uint8Array([0x00]));
  const parsed = parsePacket(raw)!;
  const interp = interpretPacket(parsed);
  expect(interp).toContain("Unknown Command");
  expect(interp).toContain("FF");
});

test("interpretPacket: action sync with all-zero payload shows 'none'", () => {
  const data = new Uint8Array(9); // all zeros
  const raw = buildPacket(CommandCode.ACTION_SYNC, data, Direction.DeviceToApp);
  const parsed = parsePacket(raw)!;
  const interp = interpretPacket(parsed);
  expect(interp).toContain("none");
});

test("interpretPacket: get battery request (no reply data)", () => {
  const raw = buildPacket(CommandCode.GET_BATTERY, new Uint8Array(0));
  const parsed = parsePacket(raw)!;
  const interp = interpretPacket(parsed);
  expect(interp).toContain("Battery");
});

// ── Group 8: rawHex field ─────────────────────────────────────────────────────
console.log("\n── rawHex field ──");

test("parsePacket: rawHex is uppercase hex pairs separated by spaces", () => {
  const raw = buildPacket(CommandCode.SET_LED_BRIGHTNESS, new Uint8Array([0x30]));
  const parsed = parsePacket(raw)!;
  // Should start with AB 55
  expect(parsed.rawHex.startsWith("AB 55")).toBeTrue();
});

// ─── Summary ─────────────────────────────────────────────────────────────────

console.log(`\n${"─".repeat(50)}`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
