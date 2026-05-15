/**
 * GlassLink G1 BLE Communication Protocol Parser & Builder
 *
 * Packet structure:
 *   Header  2 bytes  | 0xAB 0x55 (app→device) / 0xAC 0x55 (device→app)
 *   Length  2 bytes  | Big-endian. Covers: cmd(1) + data(N) + CRC(1)
 *   Command 1 byte   | See CommandCode enum
 *   Data    N bytes  | Command-specific payload (0x00 if empty)
 *   CRC     1 byte   | (cmd + sum(data)) & 0xFF
 *
 * Assumptions & design decisions (spec gaps):
 *  1. Concatenated packets: The stream buffer accumulates bytes and attempts to
 *     parse complete packets greedily from the front, yielding all found packets.
 *  2. Partial/fragmented packets: If fewer bytes than the declared length are
 *     present, parsing stops and the partial bytes are retained in the buffer
 *     for the next incoming chunk.
 *  3. Bad header sync: If the first two bytes don't match either valid header,
 *     we advance one byte at a time (sync recovery) until we find a valid header
 *     or exhaust the buffer.
 *  4. Corrupted CRC: parsePacket returns null and interpretPacket reports CRC
 *     mismatch. The caller decides whether to discard or log.
 *  5. Zero-length data: Treated as a single 0x00 byte per spec note. Length
 *     field will therefore be 3 (cmd:1 + data:1 + crc:1).
 *  6. Unknown commands: Parsed structurally but interpretPacket returns an
 *     "Unknown command" string instead of throwing.
 *  7. Maximum packet size: We impose a sanity cap of 512 bytes on the Length
 *     field to guard against memory exhaustion from a corrupt length value.
 */

// ─── Constants ──────────────────────────────────────────────────────────────

export const HEADER_APP_TO_DEVICE = [0xab, 0x55] as const;
export const HEADER_DEVICE_TO_APP = [0xac, 0x55] as const;
export const HEADER_LENGTH = 2;
export const LENGTH_FIELD_SIZE = 2;
export const MIN_PACKET_SIZE = 6; // header(2) + length(2) + cmd(1) + crc(1)
export const MAX_DATA_LENGTH = 512; // sanity cap

// ─── Command Codes ───────────────────────────────────────────────────────────

export enum CommandCode {
  SET_LED_BRIGHTNESS = 0x01,
  GET_BATTERY = 0x17,
  TAKE_PHOTO = 0x22,
  ACTION_SYNC = 0x45,
  CHARGING_STATUS = 0x53,
  SYNC_PHONE_TIME = 0x59,
}

export enum Direction {
  AppToDevice = "app→device",
  DeviceToApp = "device→app",
}

// ─── Parsed Packet Interface ─────────────────────────────────────────────────

export interface ParsedPacket {
  direction: Direction;
  command: CommandCode;
  data: Uint8Array;
  crc: number;
  crcValid: boolean;
  rawHex: string;
}

// ─── CRC ─────────────────────────────────────────────────────────────────────

export function computeCRC(cmd: number, data: Uint8Array): number {
  let sum = cmd;
  for (const byte of data) sum += byte;
  return sum & 0xff;
}

// ─── Builder ─────────────────────────────────────────────────────────────────

/**
 * Builds a GlassLink G1 BLE packet.
 * @param cmd     Command byte (CommandCode)
 * @param data    Payload bytes. Pass empty Uint8Array for no payload (will be padded to 0x00 per spec).
 * @param direction  Defaults to AppToDevice
 */
export function buildPacket(
  cmd: number,
  data: Uint8Array = new Uint8Array(0),
  direction: Direction = Direction.AppToDevice
): Uint8Array {
  // Per spec: "0x00 if empty"
  const payload = data.length === 0 ? new Uint8Array([0x00]) : data;
  const crc = computeCRC(cmd, payload);

  // length covers cmd(1) + data(N) + crc(1)
  const length = 1 + payload.length + 1;

  const packet = new Uint8Array(HEADER_LENGTH + LENGTH_FIELD_SIZE + 1 + payload.length + 1);
  let offset = 0;

  const header =
    direction === Direction.AppToDevice ? HEADER_APP_TO_DEVICE : HEADER_DEVICE_TO_APP;
  packet[offset++] = header[0];
  packet[offset++] = header[1];

  // Big-endian length
  packet[offset++] = (length >> 8) & 0xff;
  packet[offset++] = length & 0xff;

  packet[offset++] = cmd;

  for (const b of payload) packet[offset++] = b;

  packet[offset++] = crc;

  return packet;
}

// ─── Parser ──────────────────────────────────────────────────────────────────

/**
 * Attempts to parse a single GlassLink G1 packet from raw bytes.
 * Returns a ParsedPacket on structural success (CRC may still be invalid).
 * Returns null if the bytes don't form a recognisable packet.
 */
export function parsePacket(raw: Uint8Array): ParsedPacket | null {
  if (raw.length < MIN_PACKET_SIZE) return null;

  // Detect direction from header
  let direction: Direction;
  if (raw[0] === HEADER_APP_TO_DEVICE[0] && raw[1] === HEADER_APP_TO_DEVICE[1]) {
    direction = Direction.AppToDevice;
  } else if (raw[0] === HEADER_DEVICE_TO_APP[0] && raw[1] === HEADER_DEVICE_TO_APP[1]) {
    direction = Direction.DeviceToApp;
  } else {
    return null;
  }

  // Big-endian length field
  const declaredLength = (raw[2] << 8) | raw[3];

  // Sanity check
  if (declaredLength < 2 || declaredLength > MAX_DATA_LENGTH + 2) return null;

  const totalExpected = HEADER_LENGTH + LENGTH_FIELD_SIZE + declaredLength;
  if (raw.length < totalExpected) return null; // partial packet

  const cmd = raw[4];
  // data = everything between cmd and the final CRC byte
  const dataEnd = HEADER_LENGTH + LENGTH_FIELD_SIZE + declaredLength - 1;
  const data = raw.slice(5, dataEnd);
  const crc = raw[dataEnd];

  const expectedCRC = computeCRC(cmd, data);
  const crcValid = crc === expectedCRC;

  const rawHex = Array.from(raw.slice(0, totalExpected))
    .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
    .join(" ");

  return {
    direction,
    command: cmd as CommandCode,
    data,
    crc,
    crcValid,
    rawHex,
  };
}

// ─── Interpreter ─────────────────────────────────────────────────────────────

/**
 * Returns a human-readable description of a parsed packet.
 */
export function interpretPacket(packet: ParsedPacket): string {
  const crcNote = packet.crcValid ? "" : " ⚠️ CRC MISMATCH";
  const d = packet.data;

  switch (packet.command) {
    case CommandCode.SET_LED_BRIGHTNESS: {
      const levels: Record<number, string> = {
        0x30: "Low",
        0x31: "Medium",
        0x32: "High",
      };
      const level = levels[d[0]] ?? `Unknown (0x${d[0]?.toString(16) ?? "??"})`;
      return `Set LED Brightness → ${level}${crcNote}`;
    }

    case CommandCode.GET_BATTERY: {
      if (d.length >= 2) {
        const level = d[0];
        const charging = d[1] === 0x01 ? "Charging" : "Not Charging";
        return `Battery Status → ${level}% | ${charging}${crcNote}`;
      }
      return `Get Battery (request)${crcNote}`;
    }

    case CommandCode.TAKE_PHOTO: {
      const modes: Record<number, string> = {
        0x30: "Photo Only",
        0x31: "Photo + HD Upload",
      };
      const mode = modes[d[0]] ?? `Unknown mode (0x${d[0]?.toString(16) ?? "??"})`;
      return `Take Photo → ${mode}${crcNote}`;
    }

    case CommandCode.ACTION_SYNC: {
      if (d.length < 9) return `Action Sync → Incomplete payload${crcNote}`;
      const labels = ["photo", "recording", "mic", "vol+", "vol-", "nod", "shake", "music", "worn"];
      const active = labels.filter((_, i) => d[i] !== 0);
      return `Action Sync → [${active.length ? active.join(", ") : "none"}]${crcNote}`;
    }

    case CommandCode.CHARGING_STATUS: {
      if (d.length < 2) return `Charging Status → Incomplete payload${crcNote}`;
      const charging = d[0] === 0x01 ? "Charging" : "Not Charging";
      const level = d[1];
      return `Charging Status → ${charging} | ${level}%${crcNote}`;
    }

    case CommandCode.SYNC_PHONE_TIME: {
      if (d.length < 7) return `Sync Time → Incomplete payload${crcNote}`;
      const year = (d[0] << 8) | d[1];
      const month = String(d[2]).padStart(2, "0");
      const day = String(d[3]).padStart(2, "0");
      const hour = String(d[4]).padStart(2, "0");
      const min = String(d[5]).padStart(2, "0");
      const sec = String(d[6]).padStart(2, "0");
      return `Sync Time → ${year}-${month}-${day} ${hour}:${min}:${sec}${crcNote}`;
    }

    default:
      return `Unknown Command (0x${(packet.command as number).toString(16).toUpperCase()})${crcNote}`;
  }
}

// ─── Streaming Buffer ─────────────────────────────────────────────────────────

/**
 * StreamingBuffer handles the real-world BLE scenario where packets may arrive:
 *   - Concatenated in a single notification (multiple complete packets in one chunk)
 *   - Fragmented across multiple notifications (one packet split into pieces)
 *   - Corrupted with a bad header (we advance byte-by-byte to re-sync)
 *
 * Usage:
 *   const buf = new StreamingBuffer();
 *   buf.push(chunk1);          // Feed incoming BLE notification bytes
 *   const packets = buf.drain(); // Get all complete packets parsed so far
 */
export class StreamingBuffer {
  private buffer: number[] = [];

  push(bytes: Uint8Array): void {
    for (const b of bytes) this.buffer.push(b);
  }

  /**
   * Drain all complete packets from the front of the buffer.
   * Partial packets are retained for the next push().
   * Returns [packets, errors] where errors are sync-recovery events.
   */
  drain(): { packets: ParsedPacket[]; errors: string[] } {
    const packets: ParsedPacket[] = [];
    const errors: string[] = [];

    while (this.buffer.length >= MIN_PACKET_SIZE) {
      // Check for valid header
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const isAppToDevice = b0 === HEADER_APP_TO_DEVICE[0] && b1 === HEADER_APP_TO_DEVICE[1];
      const isDeviceToApp = b0 === HEADER_DEVICE_TO_APP[0] && b1 === HEADER_DEVICE_TO_APP[1];

      if (!isAppToDevice && !isDeviceToApp) {
        // Sync recovery: skip one byte and try again
        errors.push(`Sync recovery: discarded 0x${b0.toString(16).toUpperCase()} at buffer front`);
        this.buffer.shift();
        continue;
      }

      if (this.buffer.length < 4) break; // need at least length field

      const declaredLength = (this.buffer[2] << 8) | this.buffer[3];
      if (declaredLength < 2 || declaredLength > MAX_DATA_LENGTH + 2) {
        errors.push(`Invalid length field ${declaredLength}, skipping header`);
        this.buffer.shift();
        continue;
      }

      const totalExpected = HEADER_LENGTH + LENGTH_FIELD_SIZE + declaredLength;
      if (this.buffer.length < totalExpected) break; // wait for more data

      const raw = new Uint8Array(this.buffer.splice(0, totalExpected));
      const packet = parsePacket(raw);
      if (packet) {
        packets.push(packet);
      } else {
        errors.push(`parsePacket returned null for structurally valid frame`);
      }
    }

    return { packets, errors };
  }

  get pendingBytes(): number {
    return this.buffer.length;
  }

  clear(): void {
    this.buffer = [];
  }
}
