import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from '../shared/bridge'

const on = <T>(channel: string, call: (value: T) => void): void => {
  ipcRenderer.on(channel, (_event, value: T) => call(value))
}

const bridge: Bridge = {
  layerReady: () => ipcRenderer.send('layer-ready'),
  moved: (move) => ipcRenderer.send('moved', move),
  handGone: () => ipcRenderer.send('hand-gone'),
  cameraFailed: (why) => ipcRenderer.send('camera-failed', why),
  looks: (looks) => ipcRenderer.send('looks', looks),
  onScene: (call) => on('scene', call),
  onEnding: (call) => on('ending', call),
  onSay: (call) => on('say', call),
  codeReady: () => ipcRenderer.send('code-ready'),
  onCode: (call) => on('code', call),
  answer: (yes) => ipcRenderer.send('answer', yes),
  seePhotos: () => ipcRenderer.send('see-photos'),
  galleryReady: () => ipcRenderer.send('gallery-ready'),
  onGallery: (call) => on('gallery', call),
  onPhotos: (call) => on('photos-changed', call),
  photos: (kind, before) => ipcRenderer.invoke('photos', kind, before) as ReturnType<Bridge['photos']>,
  savePhotos: (ids) => ipcRenderer.invoke('save-photos', ids) as ReturnType<Bridge['savePhotos']>,
  stopSaving: () => ipcRenderer.send('stop-saving'),
  onSaving: (call) => on('saving', call),
  showPhone: (id) => ipcRenderer.send('show-phone', id)
}

contextBridge.exposeInMainWorld('hanmos', bridge)
