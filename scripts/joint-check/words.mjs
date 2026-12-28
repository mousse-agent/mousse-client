// What the phone says, word for word as the app has it. `{bot}`, `{computer}` and `{owner}` are filled in. Each entry
// names the file it comes from, and steps.test.mjs checks that the words are still there.

export const WORDS = {
  // Adding a bot of one's own: addWords in src/ui/groups/ownerAdds.ts.
  confirm: 'Open Mousse on {computer} and confirm it there.',
  added: '{bot} was added.',
  notConfirmed: 'This wasn’t confirmed on {computer}, so nothing was added.',
  expired: 'Nobody confirmed this on {computer} in time, so nothing was added.',
  notAvailable: 'This isn’t possible right now. Nothing was added.',
  away: '{computer} can’t be reached now. Whether {bot} was added isn’t known yet.',
  unknown: 'Whether {bot} was added isn’t known yet.',
  // After Full access was taken away and given back, once a whole list no longer names the old request: BotSheet.tsx.
  earlierUnknown: 'What became of an earlier request for {bot} isn’t known.',
  // Private conversations: src/ui/groups/PrivateBox.tsx.
  messageGone: 'This message isn’t available.',
  privateSending: 'Sending privately…',
  privateMaybe: 'This may not have been sent.',
  privateFailed: 'This was not sent.',
  // A bot's request and its owner's OK: requestWords and the card in src/ui/groups/RequestLine.tsx.
  wantsTo: '{bot} wants to do this.',
  ended: 'This has ended. Nothing was sent.',
  steered: 'This work can’t go on any more.',
  mayHaveRun: 'This may have gone through. Check before trying again.',
}

const SOURCES = {
  'src/ui/groups/ownerAdds.ts': ['confirm', 'added', 'notConfirmed', 'expired', 'notAvailable', 'away', 'unknown'],
  'src/ui/groups/BotSheet.tsx': ['earlierUnknown'],
  'src/ui/groups/PrivateBox.tsx': ['messageGone', 'privateSending', 'privateMaybe', 'privateFailed'],
  'src/ui/groups/RequestLine.tsx': ['wantsTo', 'ended', 'steered', 'mayHaveRun'],
}
/** The app file each entry of WORDS comes from. */
export const WORD_FILES = Object.fromEntries(Object.entries(SOURCES).flatMap(([file, keys]) => keys.map((key) => [key, file])))

/** The words as the source writes them: `{bot}` is `${bot}` there. */
export const inSource = (template) => template.replace(/\{(\w+)\}/g, (_, name) => '${' + name + '}')

/** Where the source names the bot otherwise than `${bot}`. */
const SPELLED = { earlierUnknown: 'What became of an earlier request for ${nameOf(id)} isn’t known.' }
/** How the source file writes the entry `key` of WORDS. */
export const sourceText = (key) => SPELLED[key] ?? inSource(WORDS[key])

export const fill = (template, values) => template.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all)
