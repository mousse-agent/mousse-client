// A message the phone sent with files, for the demo thread (`VITE_FAKE_CONNECTION=1`) and screenshots: two pictures,
// a video and two other files, named in the message's `[Attached files: …]` line as the computer writes it, with the
// size, length and poster the composer keeps for files it sent (`sentAttachments.ts`). The pictures are made up.
import type { ChatItem } from '../../connection/types'
import { formatAttachedFilesMarker } from '../../connection/attachedFilesMarker'
import { parseUserContent } from '../../connection/timelineItems'
import { keepSentAttachments } from '../lib/sentAttachments'

const SUNSET = 'iVBORw0KGgoAAAANSUhEUgAAAFwAAAA/CAIAAADi7Tj7AAABv0lEQVR42u3QSyvEcRTG8ecdWFp5AygpKUlEUihEUii5yyX3XBp3chvGuFtosrCwsLCwsLCwIRGRGF7MWExJZwb///jN/A899Vmc3dP5IjOxgQRkJzeRgLyUZhJQkNpKAorS2khAaXo7CajI6CQBVZldJKAmq5sE1OX0koDG3D4S0Jo/QAI6CgZJQHfhEAnoLx4hAcMloyTAVeYiAZPlYyRgtnKCBCxUTZEAd/U0CVirnSUBm3VzJGC3fp4E7DcukoCDliUScNjmJgFHHask4LjLQwJOerwk4LRvXb+A3xcqenM4G9hULmyRD9FYxPnQtmbfFwkyPoqLkR21rBQJMruLS9eeTtaLBPw+s9O4Gt/VyVaUgN9ncBrXkzs62Y1icBo309s62Y1icBq3M1s62Y1icBp3cxs62Y1icBr38+s62SqSmJD/I+vTeFj0qhXx/9aF3cXj8ppa0ajwveAunlY8CsUyRCh8XM+eVWc5GyJ8lM9evO4Y0FPBUhThdWPZCLUVIonylbetpbD+yvNRifJfMQqjOBglPi4pYv8nym8qON4odBSqEsQgk5UJOPuhTozCKIzCKIzCKIzCKFq9A/iXEZrp8tTmAAAAAElFTkSuQmCC'
const SCREEN = 'iVBORw0KGgoAAAANSUhEUgAAAFwAAAA/CAIAAADi7Tj7AAAAnklEQVR42u3YoQ2AMBBAUZZBIdmJYRiEBUiwKAQLsAUCgwVfTaG0r/kTvOTuklZN3SqoQgAFChQoUKBASRXl2E8FQYECBcorKH03pRMUKFCg5Iji+ggKlCdR1nnLLygRUIyPoNgpFi0U18eihQLl3yhXAQ8KFCifoYzDEjsoWaAYHyhQoECBAgUKFChQoEApBcUfraBAgQIFChQo6XUDLJmB+NbCrvsAAAAASUVORK5CYII='
const STREET = 'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA8CAIAAAAWtijjAAABeklEQVR42u3Vz0qCQRQF8LNvkWZZmmVmUfSPwrKsLDGSypIoirCiRZtMCEII6hF8P1/FdYs2rs5cahpEDvxWw8e5l8PHDIbnc0IgsrAlBCKLeSEQXdoRAiPLBSEQW90TArG1ohAYXT8QAmMbJSEQz5WFQHzzSAiM54+FwMR2RQgkCidCILF7JgSS+1UhMFm8EAKpw9pAGkrOOVlykCpdOpmGGXJC8rUzpspXTpZhlpyQfO2M6aNrJ8swS05IP1t1O+1up927Z++JJQfp4xsnyzBLjn0WF3JnpCu3TqalDTkhZ/nKwczJnZNlmIWvWSFzkDmtO/kqyNesYDtnTuvIVO+dvBUUcJavhWH/ml94lpPZ80cne7KvnbmgBWVrT07hC+In6Ktfug+pIBWkgkIU9PfLbFBPVJBeMd1BKkgF6RXTK6ZXTHeQqKBfFfTw1hQCz++vQqDZagiB1kdDCHx9vgiBaHZFCBWkglSQClJBKkgFqSAVJCpIBf2Db6fyim7BBFWtAAAAAElFTkSuQmCC'

const FOLDER = (threadId: string) => `/tmp/mousse-attachments/${threadId}`

/** The sent message, and the reply to it, at `at` and a little after. */
export function sentFilesDemoItems(nodeId: string, threadId: string, at: number): ChatItem[] {
  const files = [
    { name: 'site-walkthrough.mp4', size: 9_800_000, mimeType: 'video/mp4', durationMs: 42_000, poster: `data:image/png;base64,${STREET}` },
    { name: 'Q4 report.pdf', size: 1_250_000, mimeType: 'application/pdf' },
    { name: 'logs-2026-12-08.zip', size: 2_480_000, mimeType: 'application/zip' },
  ]
  const marker = formatAttachedFilesMarker(files.map(({ name }, index) => ({ name, path: `${FOLDER(threadId)}/f${index}a2c-${name}` })))
  const { text, files: named } = parseUserContent(`Here’s the walkthrough and the files from today. Can you check the checklist against the video?\n\n${marker}`)
  const items: ChatItem[] = [
    {
      id: 'i3-files',
      role: 'user',
      kind: 'message',
      text,
      createdAt: at,
      status: 'done',
      images: [
        { name: 'IMG_2041.png', mimeType: 'image/png', data: SUNSET },
        { name: 'Screenshot 2026-12-08 at 10.14.png', mimeType: 'image/png', data: SCREEN },
      ],
      files: named,
    },
    { id: 'i3-files-reply', role: 'assistant', kind: 'message', text: 'I’ll watch the walkthrough first, then go through the checklist one item at a time.', createdAt: at + 20_000, status: 'done' },
  ]
  // As if this phone had sent it: its files keep their size, and the video its length and poster.
  keepSentAttachments(`${nodeId}.${threadId}`, { content: marker }, files.map(({ name: _name, ...kept }) => kept))
  return items
}
