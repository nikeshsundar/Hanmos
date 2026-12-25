import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, ClipboardItem, Menu, Notification, Tray, app, clipboard, globalShortcut, ipcMain, nativeImage, net, protocol, screen, session, shell } from 'electron'
import type { Code, Ending, Looks, PhoneState, Scene } from '../shared/bridge'
import { Carrying, type Load } from '../shared/carry'
import { describe, pictureType } from '../shared/names'
import { APP_POLICY } from '../shared/policy'
import { settingsFrom, type Settings } from '../shared/settings'
import { Copied, forWindows, linkIn } from '../shared/words'
import { addressFacing, addresses, lanAddress } from './address'
import { Beacon } from './beacon'
import { holdCopied, holdFiles, holdScreen, putDown, thumbOf } from './files'
import { Knocks } from './knock'
import { Link, type Held } from './link'
import { Picked } from './picked'

const APP = 'hanmos://app'
/** How long the camera waits for a hand after the hotkey. */
const CALLED_MS = 25_000
/** Long enough for the print to leave and the last words to be read. */
const FADE_MS = 4500
const MOST_FILES = 20

let settings: Settings
let inbox = ''
let layer: BrowserWindow | null = null
let codeWindow: BrowserWindow | null = null
let tray: Tray | null = null
let link: Link
let beacon: Beacon | null = null
let picked: Picked
const hand = new Carrying<Held>()
const copied = new Copied()
/** What was picked up from the clipboard, and whether it asked to be kept out of sight, like a password does. */
let copy = { id: '', secret: false }
/** The hotkey was pressed and the camera is waiting for a hand. */
let called = false
let calledTimer: NodeJS.Timeout | undefined
let hideTimer: NodeJS.Timeout | undefined
/** Finding out what a hand has closed on, or still saving what it let go of. */
let busy = false
let landed: string | null = null
/** The last thing from a phone is on the clipboard. */
let paste = false
let looks: Looks | null = null
let from: Scene['from'] = null
let whole = false
/** How many phones there were when the code was asked for. One more, and it has done its work. */
let phonesBefore = 0
/** The Android app has scanned it, or was let in. */
let appJoined = false
/** What the phone with the app calls itself, if it said so. */
let appName = ''
/** The window came up by itself, to ask about a phone. */
let cameToAsk = false
const knocks = new Knocks(knocked)
let hotkeyWorks = false

const pages = join(__dirname, '../renderer')
const resource = (name: string): string =>
  app.isPackaged ? join(process.resourcesPath, name) : join(app.getAppPath(), 'resources', name)
const hotkeyText = (): string => settings.hotkey.replace('Control', 'Ctrl')

function save(): void {
  const file = join(app.getPath('userData'), 'settings.json')
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    writeFileSync(`${file}.new`, JSON.stringify(settings, null, 2))
    renameSync(`${file}.new`, file)
  } catch (error) {
    console.error('Could not save the settings', error)
  }
}

/** Never run here before, so there cannot be a phone that knows the way. */
let firstTime = false

function load(): Settings {
  let text = ''
  try {
    text = readFileSync(join(app.getPath('userData'), 'settings.json'), 'utf8')
  } catch {
    // The first time there is nothing to read.
  }
  const read = settingsFrom(text)
  if (read.key) return read
  firstTime = true
  return { ...read, key: newKey() }
}

const newKey = (): string => randomBytes(18).toString('base64url')

// ---- What everybody should be showing -----------------------------------------

/** What it says is for this PC's own screen. A phone is told that there is a text, and gets it with a touch. */
const forShow = (one: Load<Held> | null, words = false): Load | null =>
  one && { from: one.from, items: one.items.map(({ path: _path, ...item }) => (item.text === undefined ? item : { ...item, text: words && !(copy.secret && copy.id === item.id) ? item.text.slice(0, 1500) : '' })) }

function watching(): boolean {
  return called || hand.now()?.from === 'phone' || (settings.always && link.phones() > 0)
}

function scene(): Scene {
  return { watching: watching(), called, load: forShow(hand.now(), true), phones: link.phones(), from, whole }
}

const phoneState = (): PhoneState => ({ pc: hostname(), load: forShow(hand.now()), landed, paste, looks })

function tellLayer(channel: 'scene' | 'ending' | 'say', value: Scene | Ending | string): void {
  if (layer && !layer.isDestroyed()) layer.webContents.send(channel, value)
}

/** Something changed. Everyone hears about it, and the camera goes on or off. */
function update(): void {
  const now = scene()
  tellLayer('scene', now)
  link.push()
  if (now.watching || now.load) showLayer()
  else hideSoon()
  watchEscape()
  drawTray()
  void showCode()
}

function showLayer(): void {
  clearTimeout(hideTimer)
  hideTimer = undefined
  if (!layer || layer.isVisible()) return
  layer.setBounds(screen.getPrimaryDisplay().bounds)
  layer.setAlwaysOnTop(true, 'screen-saver')
  layer.showInactive()
}

function hideSoon(): void {
  clearTimeout(hideTimer)
  hideTimer = setTimeout(() => layer?.hide(), FADE_MS)
}

function say(text: string): void {
  showLayer()
  tellLayer('say', text)
  if (!watching() && !hand.now()) hideSoon()
}

// ---- The hand -------------------------------------------------------------------

function call(on: boolean): void {
  clearTimeout(calledTimer)
  called = on
  if (on) {
    calledTimer = setTimeout(() => {
      // Still in the air: the camera can rest, the file stays where it is.
      call(false)
    }, CALLED_MS)
  }
  update()
}

function hotkeyPressed(): void {
  if (hand.now()) putBack()
  else call(!called)
}

/** Esc is only taken from everybody else while there is something to stop. */
function watchEscape(): void {
  const wanted = called || hand.now() !== null
  if (wanted === globalShortcut.isRegistered('Escape')) return
  if (!wanted) return globalShortcut.unregister('Escape')
  globalShortcut.register('Escape', () => {
    if (hand.now()) putBack()
    else call(false)
  })
}

async function take(): Promise<void> {
  if (busy || hand.now()) return
  busy = true
  const [mouse, { bounds }] = [screen.getCursorScreenPoint(), screen.getPrimaryDisplay()]
  from = { x: mouse.x - bounds.x, y: mouse.y - bounds.y }
  try {
    const paths = await picked.ask()
    if (!paths) return say('Windows did not say what is selected. Try again.')
    let items: Held[]
    const text = paths.length === 0 ? await justCopied() : null
    if (text) items = [text]
    else if (paths.length > 0) {
      items = await holdFiles(paths.slice(0, MOST_FILES))
      if (items.length === 0) return say('Folders cannot be carried yet. Select the files inside.')
      if (paths.length > MOST_FILES) say(`A hand holds ${MOST_FILES} files. Took the first ${MOST_FILES}.`)
    } else {
      // Neither the hand nor the code with the secret belongs in the picture.
      const hide = (is: boolean): void => {
        for (const one of [layer, codeWindow]) if (one && !one.isDestroyed()) one.setContentProtection(is)
      }
      hide(true)
      try {
        await new Promise((done) => setTimeout(done, 100))
        const picture = await holdScreen(inbox)
        items = picture ? [picture] : []
      } finally {
        hide(false)
      }
      if (items.length === 0) return say('Windows would not let me take a picture of the screen')
    }
    // Esc, or a phone, got there first.
    if (!watching() || !hand.lift('pc', items, Date.now())) return
    whole = paths.length === 0 && !text
    landed = null
    update()
    if (link.phones() === 0) openCode()
  } catch (error) {
    console.error('Could not pick that up', error)
    say('That slipped through. Try again.')
  } finally {
    busy = false
  }
}

/** Null, if that was too long ago or is nothing a hand can hold. */
async function justCopied(): Promise<Held | null> {
  const now = await picked.copies()
  if (now) copied.saw(now.count, Date.now())
  const one = copied.isFresh(Date.now()) ? await holdCopied(inbox) : null
  if (one) copy = { id: one.id, secret: now?.secret ?? false }
  return one
}

function end(ending: Ending): void {
  tellLayer('ending', ending)
  call(false)
}

function putBack(): void {
  const was = hand.letGo()
  if (was) end({ how: 'back', items: forShow(was, true)!.items })
}

/**
 * Files go to Downloads and a text only onto the clipboard, and all of it can be
 * pasted right away. Answers whether it can. Throws if one could not be saved.
 */
async function keep(items: Held[]): Promise<boolean> {
  const folder = app.getPath('downloads')
  const paths: string[] = []
  const texts = items.flatMap(({ text }) => text ?? [])
  for (const item of items) {
    if (item.text === undefined) paths.push(await putDown(item, folder))
    // One at a time: if the next one fails, the phone can still send the rest.
    link.forget([item])
  }
  const ready = await copyHere(texts, paths)
  const open = texts.length === 1 ? linkIn(texts[0]!) : null
  const words = ready ? 'Ctrl+V pastes it.' : ''
  const note =
    paths.length > 0
      ? new Notification({ title: 'Saved in Downloads', body: `${describe(items)}${ready ? `\n${words}` : ''}`, silent: true })
      : new Notification({ title: open ? 'A link from your phone' : 'A text from your phone', body: open ? `Click to open ${new URL(open).host}. ${words}` : words, silent: true })
  note.on('click', () => {
    if (paths[0]) shell.showItemInFolder(paths[0])
    else if (open) void shell.openExternal(open)
  })
  note.show()
  return ready
}

/** What came from a phone, where Ctrl+V finds it. */
async function copyHere(texts: string[], paths: string[]): Promise<boolean> {
  let ready = true
  if (paths.length === 0) await clipboard.writeText(forWindows(texts.join('\n')))
  else if (!(await picked.paste(paths))) {
    // Without the helper a picture still works. Files need Windows itself.
    const picture = paths.length === 1 && pictureType(paths[0]!) ? nativeImage.createFromPath(paths[0]!) : null
    ready = picture !== null && !picture.isEmpty()
    if (ready) await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(picture!.toPNG())], { type: 'image/png' }) })])
  }
  // It came from a phone. The next hand that closes is not reaching for this one.
  copied.done((await picked.copies())?.count ?? null)
  return ready
}

/** From the Android app. The swipe was the yes, so there is no hand to wait for and no camera. */
async function swiped(items: Held[]): Promise<{ paste: boolean } | null> {
  try {
    // While they are still where they were sent to.
    await Promise.all(items.slice(0, 3).map(async (item) => (item.thumb ||= await thumbOf(item.path))))
    const ready = await keep(items)
    showLayer()
    tellLayer('ending', { how: 'swiped', items: forShow({ from: 'phone', items }, true)!.items, paste: ready })
    if (!watching() && !hand.now()) hideSoon()
    return { paste: ready }
  } catch (error) {
    console.error('Could not save', error)
    say('Could not save that in Downloads')
    return null
  }
}

async function landHere(): Promise<void> {
  const items = hand.land('pc')
  if (!items) return
  // A long video takes a while. Closing the hand again must not pick up something else.
  busy = true
  try {
    paste = await keep(items)
    landed = items[0]!.id
    end({ how: 'pc', items: forShow({ from: 'phone', items }, true)!.items, paste })
  } catch (error) {
    console.error('Could not save', error)
    call(false)
    say('Could not save that in Downloads')
  } finally {
    busy = false
  }
}

function listen(): void {
  const fromLayer = (event: Electron.IpcMainEvent): boolean => event.sender === layer?.webContents

  ipcMain.on('layer-ready', (event) => {
    if (!fromLayer(event)) return
    update()
    if (!firstTime) say(hotkeyWorks ? `Hanmos is ready. ${hotkeyText()} to grab something.` : 'Hanmos is ready. Click its icon by the clock.')
  })
  ipcMain.on('moved', (event, move: unknown) => {
    if (!fromLayer(event)) return
    const now = hand.now()
    if (move === 'close' && !now) void take()
    else if (move === 'open' && now?.from === 'pc') putBack()
    else if (move === 'open' && now?.from === 'phone') void landHere()
  })
  ipcMain.on('hand-gone', (event) => {
    // On its way to the phone. No need to keep watching an empty chair.
    if (fromLayer(event) && called && hand.now()?.from === 'pc') call(false)
  })
  ipcMain.on('looks', (event, seen: unknown) => {
    const { tone, left } = (seen ?? {}) as Partial<Looks>
    if (!fromLayer(event) || !Array.isArray(tone) || tone.length !== 3 || !tone.every(Number.isFinite)) return
    looks = { tone: tone.map((one) => Math.round(Math.min(Math.max(one, 0), 255))) as Looks['tone'], left: left === true }
  })
  ipcMain.on('camera-failed', (event, why: unknown) => {
    if (!fromLayer(event)) return
    console.error('Camera:', why)
    call(false)
    const busy = why === 'NotReadableError' || why === 'AbortError'
    if (why === 'NotFoundError') say('I cannot find a camera on this PC')
    else if (busy) say('Another program is using the camera')
    else if (why === 'NotAllowedError') say('Windows is blocking the camera. Look in Settings, Privacy, Camera.')
    else say('The camera did not start')
  })
  ipcMain.on('code-ready', () => void showCode())
  ipcMain.on('answer', (event, yes: unknown) => {
    if (event.sender === codeWindow?.webContents) letIn(yes === true)
  })
}

// ---- Windows -----------------------------------------------------------------------

/** Our own pages, from our own address, so they can load the tracker and nothing else. */
function servePages(): void {
  protocol.handle('hanmos', async (request) => {
    const path = normalize(join(pages, decodeURIComponent(new URL(request.url).pathname)))
    if (!path.startsWith(pages + sep)) return new Response('Nothing here', { status: 404 })
    const file = await net.fetch(pathToFileURL(path).toString())
    const headers = new Headers(file.headers)
    headers.set('Content-Security-Policy', APP_POLICY)
    return new Response(file.body, { status: file.status, headers })
  })
  // And if that ever had a hole: none of these windows has any business on the web.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_request, answer) => answer({ cancel: true }))
  const mayWatch = (from: Electron.WebContents | null, what: string): boolean =>
    what === 'media' && from !== null && from === layer?.webContents
  session.defaultSession.setPermissionRequestHandler((from, what, answer) => answer(mayWatch(from, what)))
  session.defaultSession.setPermissionCheckHandler((from, what) => mayWatch(from, what))
}

const SAFE = { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, nodeIntegration: false }

function lockDown(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
}

function openLayer(): void {
  layer = new BrowserWindow({
    ...screen.getPrimaryDisplay().bounds,
    title: 'Hanmos',
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: { ...SAFE, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
  })
  layer.setIgnoreMouseEvents(true)
  lockDown(layer)
  void layer.loadURL(`${APP}/index.html`)
}

function openCode(): void {
  cameToAsk = false
  bringCode()
  codeWindow?.show()
}

/** [quietly]: without taking the keyboard away from whatever somebody is typing into. */
function bringCode(quietly = false): void {
  phonesBefore = link.phones()
  appJoined = false
  if (codeWindow) {
    void showCode()
    return
  }
  codeWindow = new BrowserWindow({
    width: 420,
    height: 640,
    useContentSize: true,
    title: 'Connect your phone',
    icon: resource('icon.png'),
    backgroundColor: '#2443d6',
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: SAFE
  })
  lockDown(codeWindow)
  codeWindow.once('ready-to-show', () => {
    if (quietly) codeWindow?.showInactive()
    else codeWindow?.show()
    keepOnTop()
  })
  codeWindow.on('closed', () => {
    codeWindow = null
    letIn(false)
  })
  void codeWindow.loadURL(`${APP}/connect.html`)
}

let stillOnTop: NodeJS.Timeout | undefined
/** A question must not be hidden behind other windows. Windows does not always do this when it is told to, so it is told again. */
function keepOnTop(): void {
  clearTimeout(stillOnTop)
  if (!codeWindow?.isVisible()) return
  const asking = knocks.asking() !== null
  if (codeWindow.isAlwaysOnTop() !== asking) codeWindow.setAlwaysOnTop(asking)
  if (asking) stillOnTop = setTimeout(keepOnTop, 300)
}

/** A phone has knocked, or has gone away again. */
function knocked(): void {
  const asking = knocks.asking()
  if (asking) {
    if (!codeWindow) cameToAsk = true
    const open = codeWindow
    bringCode(true)
    if (open?.isMinimized()) open.restore()
    open?.showInactive()
  }
  keepOnTop()
  void showCode()
  // Nothing came of it, so it goes the way it came.
  if (!asking && cameToAsk && !appJoined) codeWindow?.close()
}

/** What somebody at this PC said about the phone that knocked. */
function letIn(yes: boolean): void {
  const asking = knocks.asking()
  if (!asking) return
  if (yes) {
    appJoined = true
    appName = asking.name
    // It came up by itself, so it goes by itself, once that has been read.
    const mine = codeWindow
    if (cameToAsk) setTimeout(() => !mine?.isDestroyed() && cameToAsk && !knocks.asking() && mine?.close(), 12_000)
  }
  knocks.answer(yes)
}

async function showCode(): Promise<void> {
  if (!codeWindow) return
  const address = await lanAddress()
  const asking = knocks.asking()
  phonesBefore = Math.min(phonesBefore, link.phones())
  const code: Code = {
    // After the #, where a browser keeps it to itself until the page asks to pair.
    address: address && `http://${address}:${link.port}/#${settings.key}`,
    joined: link.phones() > phonesBefore ? 'page' : appJoined ? 'app' : null,
    name: appName,
    asking: asking && { name: asking.name, number: asking.number },
    hotkey: hotkeyText()
  }
  if (codeWindow && !codeWindow.isDestroyed()) codeWindow.webContents.send('code', code)
}

let trayText = ''
function drawTray(): void {
  if (!tray) return
  const phones = link.phones()
  const status = phones === 0 ? 'No phone connected' : phones === 1 ? '1 phone connected' : `${phones} phones connected`
  const text = JSON.stringify([status, watching(), settings.always])
  if (text === trayText) return
  trayText = text
  tray.setToolTip(`Hanmos: ${watching() ? 'the camera is on' : status}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: status, enabled: false },
      { label: hotkeyWorks ? `Grab something (${hotkeyText()})` : 'Grab something', click: () => call(true) },
      { label: 'Connect a phone…', click: openCode },
      { type: 'separator' },
      {
        label: 'Keep the camera on while a phone is connected',
        type: 'checkbox',
        checked: settings.always,
        click: (item) => {
          settings.always = item.checked
          save()
          update()
        }
      },
      ...(app.isPackaged
        ? [
            {
              label: 'Start with Windows',
              type: 'checkbox' as const,
              checked: app.getLoginItemSettings().openAtLogin,
              click: (item: { checked: boolean }) => app.setLoginItemSettings({ openAtLogin: item.checked })
            }
          ]
        : []),
      {
        label: 'Forget all phones',
        click: () => {
          settings.key = newKey()
          save()
          link.forgetPhones()
          void showCode()
        }
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ])
  )
}

// ---- Starting ------------------------------------------------------------------------

protocol.registerSchemesAsPrivileged([
  { scheme: 'hanmos', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.setAppUserModelId('com.hanmos.desktop')
  // Starting it again is another way to say "I want to grab something".
  app.on('second-instance', () => call(true))
  app.on('window-all-closed', () => {})
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    picked?.stop()
    beacon?.close()
    link?.close()
    // Screenshots and half-sent files. Everything that landed has been moved out.
    if (inbox) rmSync(inbox, { recursive: true, force: true })
  })
  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    settings = load()
    // Emptied now as well as at the end. A crash must not leave pictures of the screen lying about.
    inbox = join(app.getPath('userData'), 'passing')
    rmSync(inbox, { recursive: true, force: true })
    mkdirSync(inbox, { recursive: true })
    picked = new Picked(resource('picked.ps1'))
    link = new Link({
      pages,
      inbox,
      key: () => settings.key,
      hosts: () => ['127.0.0.1', 'localhost', ...addresses().map((one) => one.address)].map((one) => `${one}:${link.port}`),
      state: phoneState,
      caught: () => {
        const items = hand.land('phone')
        if (items) {
          if (items[0]!.id === copy.id) copied.done()
          end({ how: 'phone', items: forShow({ from: 'pc', items }, true)!.items })
        }
        return items
      },
      lifted: (items) => {
        if (busy || !hand.lift('phone', items, Date.now())) return false
        landed = null
        update()
        // The small pictures can follow. The hand is already on its way.
        void Promise.all(items.map(async (item) => (item.thumb ||= await thumbOf(item.path)))).then(update)
        return true
      },
      letGo: () => {
        if (hand.now()?.from === 'phone') putBack()
      },
      swiped,
      name: hostname,
      knock: (name, from) => knocks.knock(name, from),
      waitFor: (id, left) => knocks.wait(id, left),
      appJoined: () => {
        appJoined = true
        appName = ''
        void showCode()
      },
      phones: () => update()
    })
    servePages()
    listen()
    try {
      settings.port = await link.open(settings.port)
    } catch (error) {
      console.error('Could not open the door for phones', error)
    }
    beacon = new Beacon((from) => ({ name: hostname(), port: link.port, key: settings.key, address: addressFacing(from) }))
    void beacon.open()
    save()
    try {
      hotkeyWorks = globalShortcut.register(settings.hotkey, hotkeyPressed)
    } catch {
      // Not a key Electron knows. The icon by the clock still works.
    }
    tray = new Tray(nativeImage.createFromPath(resource('icon.png')).resize({ width: 32, height: 32, quality: 'best' }))
    tray.on('click', () => call(!called))
    drawTray()
    openLayer()
    picked.start()
    // When something was copied is only known from asking again and again how often that has happened.
    setInterval(() => void picked.copies().then((now) => now && copied.saw(now.count, Date.now())), 1000)
    if (firstTime) openCode()
    setInterval(() => {
      if (hand.tired(Date.now())) putBack()
    }, 1000)
    const moved = (): void => {
      layer?.setBounds(screen.getPrimaryDisplay().bounds)
      void showCode()
    }
    screen.on('display-metrics-changed', moved)
    screen.on('display-added', moved)
    screen.on('display-removed', moved)
    // The Wi-Fi changes and the code with it.
    setInterval(() => void showCode(), 5000)
  })
}
