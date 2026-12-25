import type { Item, Load } from './carry'

/** Everything the see-through layer needs to know to draw itself. */
export interface Scene {
  watching: boolean
  /** Asked for with the hotkey, so the person is waiting for it to say something. */
  called: boolean
  load: Load | null
  phones: number
  /** Where the mouse was when something was picked up: most likely on the file. */
  from: { x: number; y: number } | null
  /** The load is a picture of the whole screen, and not a file that was selected. */
  whole: boolean
}

/** The hand in front of the camera, so the phone can show the same one. Never written down. */
export interface Looks {
  tone: [red: number, green: number, blue: number]
  left: boolean
}

export interface Ending {
  /** Where it came down: on the phone, on this PC, or back where it was. Swiped ones never were in the hand. */
  how: 'phone' | 'pc' | 'back' | 'swiped'
  items: Item[]
  /** It is on the clipboard of this PC too. */
  paste?: boolean
}

export interface Code {
  /** What the QR code says. Null: this PC is not on any network. */
  address: string | null
  /** What has connected since the code was asked for: a phone's browser, or the Android app. */
  joined: 'page' | 'app' | null
  /** What the phone with the app calls itself. Empty: it did not say. */
  name: string
  /** This phone has pressed Connect. Is that right? */
  asking: { name: string; number: number } | null
  hotkey: string
}

export interface Bridge {
  // The layer
  layerReady(): void
  moved(move: 'close' | 'open'): void
  handGone(): void
  cameraFailed(why: string): void
  looks(looks: Looks): void
  onScene(call: (scene: Scene) => void): void
  onEnding(call: (ending: Ending) => void): void
  onSay(call: (text: string) => void): void
  // The window with the code
  codeReady(): void
  onCode(call: (code: Code) => void): void
  /** Let the phone in that is being asked about, or not. */
  answer(yes: boolean): void
}

/** What a phone is told. */
export interface PhoneState {
  pc: string
  load: Load | null
  /** The last thing from a phone that came down on the PC. */
  landed: string | null
  /** And Ctrl+V pastes it there. */
  paste: boolean
  looks: Looks | null
}
