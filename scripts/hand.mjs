/**
 * Puts the hand tracker where the app can load it, so it works offline and no
 * camera picture ever has a reason to leave the PC.
 *
 * Runs by itself after npm install. The program comes out of node_modules; the
 * model is downloaded once from Google and checked against a known fingerprint.
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MODEL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'
const FINGERPRINT = 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const into = join(root, 'src/renderer/public/hand')
const from = join(root, 'node_modules/@mediapipe/tasks-vision/wasm')
const fingerprint = (bytes) => createHash('sha256').update(bytes).digest('hex')

mkdirSync(into, { recursive: true })
for (const name of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
  copyFileSync(join(from, name), join(into, name))
}

const model = join(into, 'hand_landmarker.task')
if (!existsSync(model) || fingerprint(readFileSync(model)) !== FINGERPRINT) {
  const answer = await fetch(MODEL)
  if (!answer.ok) throw new Error(`Could not download the hand model: ${answer.status}`)
  const bytes = Buffer.from(await answer.arrayBuffer())
  if (fingerprint(bytes) !== FINGERPRINT) throw new Error('The hand model is not the one expected. Not using it.')
  writeFileSync(model, bytes)
}
console.log('Hand tracker ready.')
