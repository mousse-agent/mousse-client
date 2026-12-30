// TEST ONLY (ci/voice-opening-live). `node rows.mjs <events.json>...`: one compact line per turn, for a quick look.
import { readFileSync } from 'node:fs'
import { turnsOf } from './analyze.mjs'

for (const file of process.argv.slice(2)) {
  console.log(`== ${file}`)
  for (const row of turnsOf(JSON.parse(readFileSync(file, 'utf8')))) {
    const { case: name, onsetMs, firstPiece, pieces, spokenEqualsReply, repeats, gapsMs, clipsCutShort, tapAfterSoundMs, tapInClip, voiceStoppedMs, playedAfterTap, requestsAfterTap } = row
    console.log(JSON.stringify({ name, onsetMs, pieces, spokenEqualsReply, repeats, gapsMs, clipsCutShort, tapAfterSoundMs, tapInClip, voiceStoppedMs, playedAfterTap, requestsAfterTap, firstPiece: firstPiece?.slice(0, 70) }))
  }
}
