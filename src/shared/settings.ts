export interface Settings {
  hotkey: string
  /** The secret in the QR code. Empty: make a new one. */
  key: string
  port: number
  /** Keep the camera on for as long as a phone is connected. */
  always: boolean
  /** The port of the encrypted line for the app. */
  line: number
  /** What is copied here goes to the linked phones too. */
  share: boolean
  /** See Linked in src/main/line.ts. */
  linked: { id: string; name: string; hash: string }[]
}

const isPort = (port: unknown): port is number => Number.isInteger(port) && (port as number) >= 1024 && (port as number) <= 65535

export const DEFAULTS: Settings = { hotkey: 'Control+Alt+G', key: '', port: 4747, always: false, line: 4748, share: true, linked: [] }

/** What was on disk, as far as it makes sense. A damaged file must not stop the app. */
export function settingsFrom(text: string): Settings {
  let value: Partial<Record<keyof Settings, unknown>> = {}
  try {
    const read: unknown = JSON.parse(text)
    if (typeof read === 'object' && read !== null) value = read
  } catch {
    // Missing or damaged. Start again.
  }
  const { hotkey, key, port, always, line, share, linked } = value
  return {
    hotkey: typeof hotkey === 'string' && /^[\w+ ]{1,60}$/.test(hotkey) ? hotkey : DEFAULTS.hotkey,
    key: typeof key === 'string' && /^[\w-]{22,64}$/.test(key) ? key : '',
    port: isPort(port) ? port : DEFAULTS.port,
    always: always === true,
    line: isPort(line) ? line : DEFAULTS.line,
    share: share !== false,
    linked: (Array.isArray(linked) ? linked : []).flatMap((one: unknown) => {
      const { id, name, hash } = (one ?? {}) as Record<string, unknown>
      return typeof id === 'string' && /^[\w-]{1,64}$/.test(id) && typeof name === 'string' && typeof hash === 'string' && /^[\w-]{43}$/.test(hash) ? [{ id, name, hash }] : []
    })
  }
}
