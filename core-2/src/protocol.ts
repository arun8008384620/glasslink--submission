/**
 * GlassLink G1 BLE Communication Protocol — shared between core-1 and core-2
 */

export const HEADER_APP_TO_DEVICE = [0xab, 0x55] as const;
export const HEADER_DEVICE_TO_APP = [0xac, 0x55] as const;
export const HEADER_LENGTH = 2;
export const LENGTH_FIELD_SIZE = 2;
export const MIN_PACKET_SIZE = 6;
export const MAX_DATA_LENGTH = 512;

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

export interface ParsedPacket {
  direction: Direction;
  command: CommandCode;
  data: Uint8Array;
  crc: number;
  crcValid: boolean;
  rawHex: string;
}

export function computeCRC(cmd: number, data: Uint8Array): number {
  let sum = cmd;
  for (const byte of data) sum += byte;
  return sum & 0xff;
}

export function buildPacket(
  cmd: number,
  data: Uint8Array = new Uint8Array(0),
  direction: Direction = Direction.AppToDevice
): Uint8Array {
  const payload = data.length === 0 ? new Uint8Array([0x00]) : data;
  const crc = computeCRC(cmd, payload);
  const length = 1 + payload.length + 1;
  const packet = new Uint8Array(HEADER_LENGTH + LENGTH_FIELD_SIZE + 1 + payload.length + 1);
  let offset = 0;
  const header = direction === Direction.AppToDevice ? HEADER_APP_TO_DEVICE : HEADER_DEVICE_TO_APP;
  packet[offset++] = header[0];
  packet[offset++] = header[1];
  packet[offset++] = (length >> 8) & 0xff;
  packet[offset++] = length & 0xff;
  packet[offset++] = cmd;
  for (const b of payload) packet[offset++] = b;
  packet[offset++] = crc;
  return packet;
}

export function parsePacket(raw: Uint8Array): ParsedPacket | null {
  if (raw.length < MIN_PACKET_SIZE) return null;
  let direction: Direction;
  if (raw[0] === HEADER_APP_TO_DEVICE[0] && raw[1] === HEADER_APP_TO_DEVICE[1]) {
    direction = Direction.AppToDevice;
  } else if (raw[0] === HEADER_DEVICE_TO_APP[0] && raw[1] === HEADER_DEVICE_TO_APP[1]) {
    direction = Direction.DeviceToApp;
  } else {
    return null;
  }
  const declaredLength = (raw[2] << 8) | raw[3];
  if (declaredLength < 2 || declaredLength > MAX_DATA_LENGTH + 2) return null;
  const totalExpected = HEADER_LENGTH + LENGTH_FIELD_SIZE + declaredLength;
  if (raw.length < totalExpected) return null;
  const cmd = raw[4];
  const dataEnd = HEADER_LENGTH + LENGTH_FIELD_SIZE + declaredLength - 1;
  const data = raw.slice(5, dataEnd);
  const crc = raw[dataEnd];
  const expectedCRC = computeCRC(cmd, data);
  const crcValid = crc === expectedCRC;
  const rawHex = Array.from(raw.slice(0, totalExpected))
    .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
    .join(" ");
  return { direction, command: cmd as CommandCode, data, crc, crcValid, rawHex };
}

export function interpretPacket(packet: ParsedPacket): string {
  const crcNote = packet.crcValid ? "" : " ⚠️ CRC MISMATCH";
  const d = packet.data;
  switch (packet.command) {
    case CommandCode.SET_LED_BRIGHTNESS: {
      const levels: Record<number, string> = { 0x30: "Low", 0x31: "Medium", 0x32: "High" };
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
      const modes: Record<number, string> = { 0x30: "Photo Only", 0x31: "Photo + HD Upload" };
      const mode = modes[d[0]] ?? `Unknown mode`;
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
      return `Charging Status → ${charging} | ${d[1]}%${crcNote}`;
    }
    case CommandCode.SYNC_PHONE_TIME: {
      if (d.length < 7) return `Sync Time → Incomplete payload${crcNote}`;
      const year = (d[0] << 8) | d[1];
      const pad = (n: number) => String(n).padStart(2, "0");
      return `Sync Time → ${year}-${pad(d[2])}-${pad(d[3])} ${pad(d[4])}:${pad(d[5])}:${pad(d[6])}${crcNote}`;
    }
    default:
      return `Unknown Command (0x${packet.command.toString(16).toUpperCase()})${crcNote}`;
  }
}
