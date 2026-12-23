/**
 * What the app's own windows may load: the app's own files. The hand tracker
 * tries to send reports to Google, and this is what stops it. It goes out with
 * every file, because a thread follows the rules of its file, not of its page.
 */
export const APP_POLICY =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: mediastream:; base-uri 'none'; form-action 'none'"
