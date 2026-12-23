export interface Settings {
  hotkey: string
  /** The secret in the QR code. Empty: make a new one. */
  key: string
  port: number
  /** Keep the camera on for as long as a phone is connected. */
  always: boolean
}

export const DEFAULTS: Settings = { hotkey: 'Control+Alt+G', key: '', port: 4747, always: false }

/** What was on disk, as far as it makes sense. A damaged file must not stop the app. */
export function settingsFrom(text: string): Settings {
  let value: Partial<Record<keyof Settings, unknown>> = {}
  try {
    const read: unknown = JSON.parse(text)
    if (typeof read === 'object' && read !== null) value = read
  } catch {
    // Missing or damaged. Start again.
  }
  const { hotkey, key, port, always } = value
  return {
    hotkey: typeof hotkey === 'string' && /^[\w+ ]{1,60}$/.test(hotkey) ? hotkey : DEFAULTS.hotkey,
    key: typeof key === 'string' && /^[\w-]{22,64}$/.test(key) ? key : '',
    port: Number.isInteger(port) && (port as number) >= 1024 && (port as number) <= 65535 ? (port as number) : DEFAULTS.port,
    always: always === true
  }
}
