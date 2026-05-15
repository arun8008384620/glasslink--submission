import { useState, useCallback, useRef, useEffect } from 'react'
import {
  buildPacket,
  parsePacket,
  interpretPacket,
  CommandCode,
  Direction,
  type ParsedPacket,
} from './protocol'
import './App.css'

// ─── Types ───────────────────────────────────────────────────────────────────

interface LogEntry {
  id: number;
  timestamp: string;
  direction: Direction;
  interpretation: string;
  rawHex: string;
  crcValid: boolean;
  corrupted: boolean;
  corruptionType?: string;
}

interface DeviceState {
  battery: number;
  charging: boolean;
  ledBrightness: 'Off' | 'Low' | 'Medium' | 'High';
  worn: boolean;
  photoCount: number;
  lastAction: string;
}

interface AppState {
  battery: number;
  charging: boolean;
  ledBrightness: 'Off' | 'Low' | 'Medium' | 'High';
  lastEvent: string;
  photoCount: number;
}

// ─── Chaos corruption ────────────────────────────────────────────────────────

type CorruptionType = 'byte-flip' | 'truncate' | 'bad-crc'

function corruptPacket(raw: Uint8Array): { corrupted: Uint8Array; type: CorruptionType } {
  const types: CorruptionType[] = ['byte-flip', 'truncate', 'bad-crc'];
  const type = types[Math.floor(Math.random() * types.length)];
  const copy = new Uint8Array(raw);

  if (type === 'byte-flip') {
    const idx = Math.floor(Math.random() * copy.length);
    copy[idx] ^= 0xff;
    return { corrupted: copy, type };
  }
  if (type === 'truncate') {
    const cutAt = Math.max(2, Math.floor(copy.length * 0.6));
    return { corrupted: copy.slice(0, cutAt), type };
  }
  // bad-crc: flip the last byte
  copy[copy.length - 1] ^= 0x01;
  return { corrupted: copy, type };
}

// ─── Utility ─────────────────────────────────────────────────────────────────

let entryId = 0

function ts() {
  const now = new Date()
  return `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}.${String(now.getMilliseconds()).padStart(3,'0')}`
}

// ─── App ─────────────────────────────────────────────────────────────────────

export default function App() {
  const [chaosMode, setChaosMode] = useState(false)
  const [log, setLog] = useState<LogEntry[]>([])
  const [deviceState, setDeviceState] = useState<DeviceState>({
    battery: 82,
    charging: false,
    ledBrightness: 'Off',
    worn: true,
    photoCount: 0,
    lastAction: 'Device idle',
  })
  const [appState, setAppState] = useState<AppState>({
    battery: 82,
    charging: false,
    ledBrightness: 'Off',
    lastEvent: 'Waiting...',
    photoCount: 0,
  })
  const [selectedLED, setSelectedLED] = useState<'Low' | 'Medium' | 'High'>('Medium')

  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight
    }
  }, [log])

  // ── Send packet through the "channel" ──────────────────────────────────────

  const sendPacket = useCallback((
    raw: Uint8Array,
    direction: Direction,
    onReceive: (parsed: ParsedPacket | null, corrupted: boolean, corruptionType?: string) => void
  ) => {
    let toSend = raw
    let didCorrupt = false
    let corruptionType: string | undefined

    if (chaosMode && Math.random() < 0.10) {
      const result = corruptPacket(raw)
      toSend = result.corrupted
      didCorrupt = true
      corruptionType = result.type
    }

    const parsed = parsePacket(toSend)
    const rawHex = Array.from(toSend)
      .map(b => b.toString(16).padStart(2,'0').toUpperCase())
      .join(' ')

    const entry: LogEntry = {
      id: ++entryId,
      timestamp: ts(),
      direction,
      interpretation: parsed
        ? interpretPacket(parsed)
        : didCorrupt
          ? `[CORRUPTED — ${corruptionType}] Packet dropped`
          : '[PARSE ERROR] Malformed packet',
      rawHex,
      crcValid: parsed?.crcValid ?? false,
      corrupted: didCorrupt,
      corruptionType,
    }

    setLog(prev => [...prev.slice(-199), entry])
    onReceive(parsed, didCorrupt, corruptionType)
  }, [chaosMode])

  // ── Device → App sends ────────────────────────────────────────────────────

  const deviceSendBattery = useCallback(() => {
    const raw = buildPacket(
      CommandCode.CHARGING_STATUS,
      new Uint8Array([deviceState.charging ? 0x01 : 0x00, deviceState.battery]),
      Direction.DeviceToApp
    )
    sendPacket(raw, Direction.DeviceToApp, (parsed, corrupted) => {
      if (!corrupted && parsed && parsed.crcValid) {
        setAppState(prev => ({
          ...prev,
          battery: deviceState.battery,
          charging: deviceState.charging,
          lastEvent: `Battery update: ${deviceState.battery}%`,
        }))
      }
    })
  }, [deviceState, sendPacket])

  const deviceSendPhoto = useCallback(() => {
    const actions = new Uint8Array(9)
    actions[0] = 1 // photo
    const raw = buildPacket(CommandCode.ACTION_SYNC, actions, Direction.DeviceToApp)
    sendPacket(raw, Direction.DeviceToApp, (parsed, corrupted) => {
      if (!corrupted && parsed && parsed.crcValid) {
        setDeviceState(prev => ({ ...prev, photoCount: prev.photoCount + 1, lastAction: 'Photo captured' }))
        setAppState(prev => ({ ...prev, lastEvent: 'Photo taken!', photoCount: prev.photoCount + 1 }))
      }
    })
  }, [sendPacket])

  const deviceSendNod = useCallback(() => {
    const actions = new Uint8Array(9)
    actions[5] = 1 // nod
    const raw = buildPacket(CommandCode.ACTION_SYNC, actions, Direction.DeviceToApp)
    sendPacket(raw, Direction.DeviceToApp, (parsed, corrupted) => {
      if (!corrupted && parsed && parsed.crcValid) {
        setDeviceState(prev => ({ ...prev, lastAction: 'Nod gesture' }))
        setAppState(prev => ({ ...prev, lastEvent: 'Nod detected' }))
      }
    })
  }, [sendPacket])

  const deviceSendShake = useCallback(() => {
    const actions = new Uint8Array(9)
    actions[6] = 1 // shake
    const raw = buildPacket(CommandCode.ACTION_SYNC, actions, Direction.DeviceToApp)
    sendPacket(raw, Direction.DeviceToApp, (parsed, corrupted) => {
      if (!corrupted && parsed && parsed.crcValid) {
        setDeviceState(prev => ({ ...prev, lastAction: 'Shake gesture' }))
        setAppState(prev => ({ ...prev, lastEvent: 'Shake detected' }))
      }
    })
  }, [sendPacket])

  const deviceToggleCharging = useCallback(() => {
    const newCharging = !deviceState.charging
    const raw = buildPacket(
      CommandCode.CHARGING_STATUS,
      new Uint8Array([newCharging ? 0x01 : 0x00, deviceState.battery]),
      Direction.DeviceToApp
    )
    setDeviceState(prev => ({ ...prev, charging: newCharging, lastAction: newCharging ? 'Charging started' : 'Charging stopped' }))
    sendPacket(raw, Direction.DeviceToApp, (parsed, corrupted) => {
      if (!corrupted && parsed && parsed.crcValid) {
        setAppState(prev => ({
          ...prev,
          charging: newCharging,
          lastEvent: newCharging ? 'Charging started' : 'Charging stopped',
        }))
      }
    })
  }, [deviceState, sendPacket])

  const deviceToggleWorn = useCallback(() => {
    const newWorn = !deviceState.worn
    const actions = new Uint8Array(9)
    actions[8] = newWorn ? 1 : 0
    const raw = buildPacket(CommandCode.ACTION_SYNC, actions, Direction.DeviceToApp)
    setDeviceState(prev => ({ ...prev, worn: newWorn, lastAction: newWorn ? 'Glasses put on' : 'Glasses removed' }))
    sendPacket(raw, Direction.DeviceToApp, () => {})
  }, [deviceState, sendPacket])

  // ── App → Device sends ────────────────────────────────────────────────────

  const appSendLED = useCallback(() => {
    const levelMap: Record<string, number> = { Low: 0x30, Medium: 0x31, High: 0x32 }
    const raw = buildPacket(
      CommandCode.SET_LED_BRIGHTNESS,
      new Uint8Array([levelMap[selectedLED]]),
      Direction.AppToDevice
    )
    sendPacket(raw, Direction.AppToDevice, (parsed, corrupted) => {
      if (!corrupted && parsed && parsed.crcValid) {
        setDeviceState(prev => ({ ...prev, ledBrightness: selectedLED, lastAction: `LED set to ${selectedLED}` }))
        setAppState(prev => ({ ...prev, ledBrightness: selectedLED }))
      }
    })
  }, [selectedLED, sendPacket])

  const appSendTakePhoto = useCallback(() => {
    const raw = buildPacket(CommandCode.TAKE_PHOTO, new Uint8Array([0x31]), Direction.AppToDevice)
    sendPacket(raw, Direction.AppToDevice, (parsed, corrupted) => {
      if (!corrupted && parsed && parsed.crcValid) {
        setDeviceState(prev => ({ ...prev, lastAction: 'Remote photo triggered' }))
      }
    })
  }, [sendPacket])

  const appSyncTime = useCallback(() => {
    const now = new Date()
    const y = now.getFullYear()
    const data = new Uint8Array([
      (y >> 8) & 0xff, y & 0xff,
      now.getMonth() + 1,
      now.getDate(),
      now.getHours(),
      now.getMinutes(),
      now.getSeconds(),
    ])
    const raw = buildPacket(CommandCode.SYNC_PHONE_TIME, data, Direction.AppToDevice)
    sendPacket(raw, Direction.AppToDevice, (parsed, corrupted) => {
      if (!corrupted && parsed && parsed.crcValid) {
        setDeviceState(prev => ({ ...prev, lastAction: 'Time synced' }))
      }
    })
  }, [sendPacket])

  const appRequestBattery = useCallback(() => {
    const raw = buildPacket(CommandCode.GET_BATTERY, new Uint8Array(0), Direction.AppToDevice)
    sendPacket(raw, Direction.AppToDevice, () => {})
    // simulate device replying
    setTimeout(() => {
      deviceSendBattery()
    }, 120)
  }, [sendPacket, deviceSendBattery])

  const clearLog = useCallback(() => setLog([]), [])

  // ─── Render ───────────────────────────────────────────────────────────────

  const batteryColor = (pct: number) =>
    pct > 50 ? 'var(--accent-success)' : pct > 20 ? 'var(--accent-warn)' : 'var(--accent-error)'

  return (
    <div className="simulator">
      {/* Header */}
      <header className="sim-header">
        <div className="sim-title">
          <span className="sim-logo">◈</span>
          <span>GlassLink G1</span>
          <span className="sim-subtitle">BLE Device Simulator</span>
        </div>
        <div className="sim-controls">
          <button
            className={`btn btn-chaos ${chaosMode ? 'active' : ''}`}
            onClick={() => setChaosMode(p => !p)}
          >
            ⚡ Chaos Mode {chaosMode ? 'ON' : 'OFF'}
          </button>
          {chaosMode && (
            <span className="chaos-badge">10% packet corruption active</span>
          )}
        </div>
      </header>

      <div className="sim-body">
        {/* ── Device Panel ─────────────────────────────────────────────── */}
        <div className="panel panel-device">
          <div className="panel-header">
            <span className="panel-icon">🥽</span>
            <div>
              <div className="panel-title">GlassLink G1</div>
              <div className="panel-subtitle">Smart Glasses (Device)</div>
            </div>
            <span className="tag tag-device">device→app</span>
          </div>

          {/* Device Status */}
          <div className="status-grid">
            <div className="status-item">
              <span className="status-label">Battery</span>
              <div className="battery-bar">
                <div
                  className="battery-fill"
                  style={{ width: `${deviceState.battery}%`, background: batteryColor(deviceState.battery) }}
                />
              </div>
              <span className="status-value" style={{ color: batteryColor(deviceState.battery) }}>
                {deviceState.battery}%
              </span>
            </div>
            <div className="status-item">
              <span className="status-label">Charging</span>
              <span className="status-value" style={{ color: deviceState.charging ? 'var(--accent-success)' : 'var(--text-secondary)' }}>
                {deviceState.charging ? '⚡ Yes' : '— No'}
              </span>
            </div>
            <div className="status-item">
              <span className="status-label">Worn</span>
              <span className="status-value">{deviceState.worn ? '✓ Yes' : '— No'}</span>
            </div>
            <div className="status-item">
              <span className="status-label">Photos</span>
              <span className="status-value">{deviceState.photoCount}</span>
            </div>
          </div>

          <div className="last-action">⟩ {deviceState.lastAction}</div>

          {/* Device battery slider */}
          <div className="control-group">
            <label className="control-label">Battery Level</label>
            <div className="slider-row">
              <input
                type="range" min={0} max={100}
                value={deviceState.battery}
                onChange={e => setDeviceState(prev => ({ ...prev, battery: +e.target.value }))}
                className="slider"
              />
              <span className="slider-val">{deviceState.battery}%</span>
            </div>
          </div>

          {/* Device event buttons */}
          <div className="control-group">
            <label className="control-label">Push Events</label>
            <div className="btn-grid">
              <button className="btn btn-device" onClick={deviceSendPhoto}>📷 Photo</button>
              <button className="btn btn-device" onClick={deviceSendNod}>↕ Nod</button>
              <button className="btn btn-device" onClick={deviceSendShake}>↔ Shake</button>
              <button className="btn btn-device" onClick={deviceToggleWorn}>
                {deviceState.worn ? '😶 Remove' : '🥽 Wear'}
              </button>
              <button className="btn btn-device" onClick={deviceSendBattery}>🔋 Battery Status</button>
              <button className="btn btn-device" onClick={deviceToggleCharging}>
                {deviceState.charging ? '🔌 Unplug' : '⚡ Plug In'}
              </button>
            </div>
          </div>
        </div>

        {/* ── Packet Log ────────────────────────────────────────────────── */}
        <div className="panel panel-log">
          <div className="panel-header">
            <span className="panel-icon">📡</span>
            <div>
              <div className="panel-title">Packet Log</div>
              <div className="panel-subtitle">{log.length} packets exchanged</div>
            </div>
            <button className="btn btn-app" style={{ marginLeft: 'auto' }} onClick={clearLog}>Clear</button>
          </div>

          <div className="log-legend">
            <span className="tag tag-app">→ app to device</span>
            <span className="tag tag-device">← device to app</span>
            <span className="tag tag-error">✗ corrupt</span>
          </div>

          <div className="log-scroll" ref={logRef}>
            {log.length === 0 && (
              <div className="log-empty">
                <span>No packets yet.</span>
                <span>Press a button on either panel to begin.</span>
              </div>
            )}
            {log.map(entry => (
              <div
                key={entry.id}
                className={`log-entry ${entry.direction === Direction.AppToDevice ? 'log-app' : 'log-device'} ${entry.corrupted ? 'log-corrupt' : ''}`}
              >
                <div className="log-meta">
                  <span className="log-ts">{entry.timestamp}</span>
                  <span className={`tag ${entry.direction === Direction.AppToDevice ? 'tag-app' : 'tag-device'}`}>
                    {entry.direction === Direction.AppToDevice ? '→' : '←'}
                  </span>
                  {entry.corrupted && (
                    <span className="tag tag-error">⚡ {entry.corruptionType}</span>
                  )}
                  {!entry.crcValid && !entry.corrupted && (
                    <span className="tag tag-error">⚠ CRC</span>
                  )}
                </div>
                <div className="log-interp">{entry.interpretation}</div>
                <div className="log-hex">{entry.rawHex}</div>
              </div>
            ))}
          </div>
        </div>

        {/* ── App Panel ─────────────────────────────────────────────────── */}
        <div className="panel panel-app">
          <div className="panel-header">
            <span className="panel-icon">📱</span>
            <div>
              <div className="panel-title">Companion App</div>
              <div className="panel-subtitle">Phone (App)</div>
            </div>
            <span className="tag tag-app">app→device</span>
          </div>

          {/* App Status */}
          <div className="status-grid">
            <div className="status-item">
              <span className="status-label">Battery</span>
              <div className="battery-bar">
                <div
                  className="battery-fill"
                  style={{ width: `${appState.battery}%`, background: batteryColor(appState.battery) }}
                />
              </div>
              <span className="status-value" style={{ color: batteryColor(appState.battery) }}>
                {appState.battery}%
              </span>
            </div>
            <div className="status-item">
              <span className="status-label">Charging</span>
              <span className="status-value" style={{ color: appState.charging ? 'var(--accent-success)' : 'var(--text-secondary)' }}>
                {appState.charging ? '⚡ Yes' : '— No'}
              </span>
            </div>
            <div className="status-item">
              <span className="status-label">LED</span>
              <span className="status-value">{appState.ledBrightness}</span>
            </div>
            <div className="status-item">
              <span className="status-label">Photos</span>
              <span className="status-value">{appState.photoCount}</span>
            </div>
          </div>

          <div className="last-action" style={{ borderColor: 'rgba(0,229,255,0.2)' }}>⟩ {appState.lastEvent}</div>

          {/* LED Control */}
          <div className="control-group">
            <label className="control-label">Set LED Brightness</label>
            <div className="led-row">
              {(['Low', 'Medium', 'High'] as const).map(level => (
                <button
                  key={level}
                  className={`btn btn-app led-btn ${selectedLED === level ? 'active' : ''}`}
                  onClick={() => setSelectedLED(level)}
                >
                  {level}
                </button>
              ))}
            </div>
            <button className="btn btn-app full-btn" onClick={appSendLED}>
              💡 Send LED Command
            </button>
          </div>

          {/* App command buttons */}
          <div className="control-group">
            <label className="control-label">Send Commands</label>
            <div className="btn-grid">
              <button className="btn btn-app" onClick={appSendTakePhoto}>📷 Take Photo (HD)</button>
              <button className="btn btn-app" onClick={appSyncTime}>🕐 Sync Time</button>
              <button className="btn btn-app" onClick={appRequestBattery}>🔋 Request Battery</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
