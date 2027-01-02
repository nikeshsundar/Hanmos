import { dayText, lengthText, type GalleryState, type Kind, type Photo, type Saved } from '../../shared/gallery'
import { describe, sizeText } from '../../shared/names'

const element = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const all = element('all')
const [empty, emptyTitle, emptyLead, again] = [element('empty'), element('empty-title'), element('empty-lead'), element<HTMLButtonElement>('again')]
const [bar, said, part, clear, save] = [element('bar'), element('said'), element<HTMLProgressElement>('part'), element<HTMLButtonElement>('clear'), element<HTMLButtonElement>('save')]
const [viewer, large, caption, take] = [element<HTMLDialogElement>('viewer'), element<HTMLImageElement>('large'), element('caption'), element<HTMLButtonElement>('take')]
const others = element<HTMLSelectElement>('others')
const kinds = [...document.querySelectorAll<HTMLButtonElement>('#kinds button')]

let state: GalleryState | null = null
let kind: Kind = 'all'
let photos: Photo[] = []
let more = false
/** Counts up whenever everything starts again. What was asked for before that is not wanted any more. */
let round = 0
let loading = false
let saving = false
let quiet: number | undefined
const chosen = new Set<string>()
const prints = new Map<string, HTMLElement>()
/** Which one fills the window. */
let open = -1

const address = (photo: Photo, what: 'thumb' | 'view'): string => `/~phone/${state!.phone!.id}/${what}/${photo.id}?${photo.version}`

// ---- The photos ------------------------------------------------------------------

/** Only what is on the screen, and a little beyond, is asked of the phone. */
const watcher = new IntersectionObserver(
  (seen) => {
    for (const { target, isIntersecting } of seen) {
      const picture = target as HTMLImageElement
      if (isIntersecting && !picture.src) picture.src = picture.dataset['from']!
      // Scrolled past before it came. Without an address nobody waits for it.
      else if (!isIntersecting && picture.src && !picture.complete) picture.removeAttribute('src')
    }
  },
  { root: all, rootMargin: '500px 0px' }
)
const end = document.createElement('div')
new IntersectionObserver((seen) => seen.some((one) => one.isIntersecting) && void load(), { root: all, rootMargin: '1200px 0px' }).observe(end)

function printOf(photo: Photo): HTMLElement {
  const print = document.createElement('div')
  print.className = 'print'
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'open'
  const what = `${photo.video ? 'Video' : 'Photo'} ${photo.name}, ${new Date(photo.when).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`
  button.setAttribute('aria-label', what)
  const picture = document.createElement('img')
  picture.alt = ''
  picture.draggable = false
  picture.dataset['from'] = address(photo, 'thumb')
  let tried = false
  picture.addEventListener('load', () => picture.classList.add('there'))
  picture.addEventListener('error', () => {
    if (!picture.getAttribute('src')) return
    picture.removeAttribute('src')
    // The phone may just have been busy. Once more, and then it says what it is instead.
    if (!tried) {
      tried = true
      setTimeout(() => (picture.src = picture.dataset['from']!), 1500)
      return
    }
    const name = document.createElement('span')
    name.className = 'kind'
    name.textContent = photo.name.split('.').pop()?.slice(0, 5).toUpperCase() ?? ''
    print.append(name)
  })
  button.append(picture)
  button.addEventListener('click', (event) => {
    if (event.ctrlKey || chosen.size > 0) choose(photo.id, !chosen.has(photo.id))
    else look(photos.findIndex((one) => one.id === photo.id))
  })
  const tick = document.createElement('input')
  tick.type = 'checkbox'
  tick.setAttribute('aria-label', `Choose ${photo.name}`)
  tick.addEventListener('change', () => choose(photo.id, tick.checked))
  print.append(button, tick)
  if (photo.video) {
    const length = document.createElement('span')
    length.className = 'length'
    length.textContent = `▶ ${lengthText(photo.length)}`
    print.append(length)
  }
  prints.set(photo.id, print)
  watcher.observe(picture)
  return print
}

function lay(added: Photo[]): void {
  for (const photo of added) {
    const day = dayText(photo.when, Date.now())
    let last = end.previousElementSibling as HTMLElement | null
    if (last?.dataset['day'] !== day) {
      const heading = document.createElement('h2')
      heading.textContent = day
      last = document.createElement('div')
      last.className = 'day'
      last.dataset['day'] = day
      end.before(heading, last)
    }
    last.append(printOf(photo))
  }
}

async function load(): Promise<void> {
  if (loading || !more || !state?.photos || state.photos === 'none') return
  loading = true
  const mine = round
  const last = photos.at(-1)
  const found = await window.hanmos.photos(kind, last ? { id: last.id, when: last.when } : null)
  if (mine !== round) return
  loading = false
  if (!found) {
    more = false
    return explain('It did not answer')
  }
  const added = found.photos.filter(({ id }) => !prints.has(id))
  more = found.more && added.length > 0
  photos.push(...added)
  lay(added)
  explain()
  // Still room on the screen: the end has not moved out of sight, so nothing else would ask for more.
  if (more && end.getBoundingClientRect().top < innerHeight + 1200) void load()
}

/** Everything from the start. [keep]: the same photos as before, as far as they are still there. */
function restart(keep = false): void {
  round++
  loading = false
  photos = []
  more = true
  prints.clear()
  watcher.disconnect()
  const at = all.scrollTop
  all.replaceChildren(end)
  if (!keep) {
    chosen.clear()
    all.scrollTop = 0
  }
  explain()
  void load().then(() => {
    if (!keep) return
    for (const id of [...chosen]) if (prints.has(id)) tick(id, true)
      else chosen.delete(id)
    all.scrollTop = at
    drawBar()
  })
}

/** When there is nothing to see, why that is. */
function explain(problem = ''): void {
  const { phone, photos: lets } = state ?? { phone: null, photos: null }
  const name = phone?.name ?? ''
  let words: [title: string, lead: string] | null = null
  if (!phone) words = ['No phone is linked yet', 'Open the Hanmos app on your Android phone, on the same Wi-Fi as this PC, and press Connect.']
  else if (lets === null) words = [`${name} is not here`, 'It has to be on the same Wi-Fi as this PC. If it is, open Hanmos on it once.']
  else if (lets === 'none') words = [`${name} keeps its photos to itself`, `To see them here, open Hanmos on the phone, press ${state!.pc} at the top and turn on Photos.`]
  else if (problem && photos.length === 0) words = [problem, 'The phone may have gone to sleep or left the Wi-Fi.']
  else if (photos.length === 0 && !loading && !more) words = [{ all: 'No photos yet', videos: 'No videos yet', screenshots: 'No screenshots yet' }[kind], lets === 'some' ? 'The phone only shows this PC the ones you have chosen there.' : 'New ones turn up here by themselves.']
  empty.hidden = !words
  all.hidden = words !== null
  again.hidden = !problem
  if (words) [emptyTitle.textContent, emptyLead.textContent] = words
}

// ---- Choosing and saving -----------------------------------------------------------

function tick(id: string, on: boolean): void {
  const box = prints.get(id)?.querySelector('input')
  if (box) box.checked = on
}

function choose(id: string, on: boolean): void {
  if (on) chosen.add(id)
  else chosen.delete(id)
  tick(id, on)
  drawBar()
}

function drawBar(words = ''): void {
  document.body.classList.toggle('choosing', chosen.size > 0)
  // It says how far it is, whatever happens to the list in the meantime.
  if (saving && !words) return
  clearTimeout(quiet)
  if (!saving) {
    part.hidden = true
    save.hidden = chosen.size === 0
    clear.hidden = chosen.size === 0
    clear.textContent = 'Cancel'
    if (words) quiet = window.setTimeout(drawBar, 6000)
  }
  said.textContent = words || (chosen.size === 1 ? '1 chosen' : `${chosen.size} chosen`)
  bar.hidden = !saving && !words && chosen.size === 0
}

function outcome(saved: Saved | null): string {
  if (!saved) return 'That did not work. Try it again.'
  if ('why' in saved) return { away: 'The phone did not answer. Is it still on the Wi-Fi?', full: 'Could not save that in Downloads. Is the disk full?', stopped: 'Stopped' }[saved.why]
  const what = describe(Array.from({ length: saved.saved }, () => ({ name: saved.name })))
  return `${what} ${saved.saved === 1 ? 'is' : 'are'} in Downloads${saved.saved < saved.of ? `, ${saved.of - saved.saved} did not come over` : ''}.${saved.paste ? ' Ctrl+V pastes it.' : ''}`
}

async function keep(ids: string[]): Promise<void> {
  if (saving || ids.length === 0) return
  saving = true
  take.disabled = true
  save.hidden = true
  clear.hidden = false
  clear.textContent = 'Stop'
  part.hidden = false
  part.value = 0
  drawBar(ids.length === 1 ? 'Saving' : `Saving 1 of ${ids.length}`)
  let saved: Saved | null = null
  try {
    saved = await window.hanmos.savePhotos(ids)
  } finally {
    saving = false
    take.disabled = false
    refresh()
  }
  if (saved && 'saved' in saved) for (const id of ids) choose(id, false)
  const words = outcome(saved)
  drawBar(words)
  // The bar is behind the large picture.
  if (viewer.open) caption.textContent = words
}

window.hanmos.onSaving(({ done, of, part: now }) => {
  if (!saving) return
  part.value = (done + now) / of
  const words = of === 1 ? 'Saving' : `Saving ${done + 1} of ${of}`
  said.textContent = words
  if (viewer.open) caption.textContent = `${words}, ${Math.round(part.value * 100)}%`
})
save.addEventListener('click', () => void keep([...chosen]))
clear.addEventListener('click', () => {
  if (saving) return window.hanmos.stopSaving()
  for (const id of [...chosen]) choose(id, false)
})

// ---- One of them, as large as the window ---------------------------------------------

function look(at: number): void {
  const photo = photos[at]
  if (!photo) return
  open = at
  large.classList.remove('there')
  // The small one is there already, until the large one has come over.
  const small = prints.get(photo.id)?.querySelector('img')
  large.src = small?.complete && small.src ? small.src : address(photo, 'view')
  const full = new Image()
  full.src = address(photo, 'view')
  full.addEventListener('load', () => {
    if (photos[open] !== photo) return
    large.src = full.src
    large.classList.add('there')
  })
  full.addEventListener('error', () => photos[open] === photo && large.classList.add('there'))
  large.alt = photo.name
  const size = photo.size > 0 ? `, ${sizeText(photo.size)}` : ''
  caption.textContent = `${photo.name}, ${new Date(photo.when).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })}${photo.video ? `, ${lengthText(photo.length)}` : ''}${size}`
  take.textContent = photo.video ? 'Save to watch it' : 'Save'
  element<HTMLButtonElement>('before').disabled = at === 0
  element<HTMLButtonElement>('after').disabled = at === photos.length - 1 && !more
  if (!viewer.open) {
    viewer.showModal()
    take.focus()
  }
  if (at > photos.length - 10) void load()
}

element('before').addEventListener('click', () => look(open - 1))
element('after').addEventListener('click', () => look(open + 1))
element('close').addEventListener('click', () => viewer.close())
take.addEventListener('click', () => void keep([photos[open]!.id]))
viewer.addEventListener('close', () => {
  const id = photos[open]?.id
  open = -1
  large.removeAttribute('src')
  if (id) prints.get(id)?.querySelector('button')?.focus()
})

addEventListener('keydown', (event) => {
  if (viewer.open) {
    if (event.key === 'ArrowLeft') look(open - 1)
    else if (event.key === 'ArrowRight') look(open + 1)
    else if (event.ctrlKey && (event.key === 's' || event.key === 'c')) void keep([photos[open]!.id])
  } else if (event.key === 'Escape' && !saving) for (const id of [...chosen]) choose(id, false)
  else if (event.ctrlKey && (event.key === 's' || event.key === 'c')) void keep([...chosen])
})

// ---- The phone ------------------------------------------------------------------------

for (const button of kinds) {
  button.addEventListener('click', () => {
    kind = button.dataset['kind'] as Kind
    for (const one of kinds) one.setAttribute('aria-pressed', String(one === button))
    restart()
  })
}
again.addEventListener('click', () => restart())
others.addEventListener('change', () => window.hanmos.showPhone(others.value))

window.hanmos.onGallery((now) => {
  const was = state
  state = now
  element('name').textContent = now.phone?.name ?? 'Photos on your phone'
  document.title = now.phone ? `Photos on ${now.phone.name}` : 'Photos on your phone'
  others.hidden = now.others.length === 0
  others.replaceChildren(...[...(now.phone ? [now.phone] : []), ...now.others].map(({ id, name }) => new Option(name, id, false, id === now.phone?.id)))
  const same = was?.phone?.id === now.phone?.id
  // It went to sleep for a moment. What is on the screen is still right.
  if (same && now.photos === null && photos.length > 0) return
  if (!same || was?.photos !== now.photos) restart(same)
  else explain()
})
/** There are new ones, but somebody is busy with the old ones, or looking further down. */
let stale = false
function refresh(): void {
  if (!stale || viewer.open || saving || all.scrollTop > 300) return
  stale = false
  restart(true)
}
window.hanmos.onPhotos(() => {
  stale = true
  refresh()
})
all.addEventListener('scroll', refresh, { passive: true })
viewer.addEventListener('close', refresh)
window.hanmos.galleryReady()
