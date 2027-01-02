import type { IncomingMessage, ServerResponse } from 'node:http'

/** What the web server for the page (link.ts) and the line to the app (line.ts) both need. */

export const isAbout = (error: unknown, ...codes: string[]): boolean => codes.includes((error as NodeJS.ErrnoException | null)?.code ?? '')

export function say(answer: ServerResponse, status: number, text: string): void {
  answer.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text)
}

/** A no to something that is still coming in. Nobody should go on sending ten gigabytes that are thrown away. */
export function refuse(request: IncomingMessage, answer: ServerResponse, status: number, text: string): void {
  answer.once('finish', () => setTimeout(() => request.destroy(), 200))
  answer.setHeader('Connection', 'close')
  say(answer, status, text)
}

export function json(answer: ServerResponse, status: number, value: unknown): void {
  answer.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value))
}

/** All of it as text, or null if it is longer than anybody should need. */
export async function textOf(from: IncomingMessage, most: number): Promise<string | null> {
  let text = ''
  for await (const chunk of from.setEncoding('utf8')) {
    text += chunk as string
    if (text.length > most) return null
  }
  return text
}

/** What was said, as far as it makes sense. */
export async function bodyOf(request: IncomingMessage, most = 10_000): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse((await textOf(request, most)) ?? '')
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  } catch (error) {
    if (error instanceof SyntaxError) return {}
    throw error
  }
}

/** Somebody hanging up is not worth a word. Anything else is, and gets an answer. */
export function failed(who: string, error: unknown, answer: ServerResponse): void {
  if (!isAbout(error, 'ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET', 'ERR_STREAM_DESTROYED')) console.error(`${who}:`, error)
  if (!answer.headersSent) say(answer, 500, 'Something went wrong')
  else answer.destroy()
}
