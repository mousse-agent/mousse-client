// The composer's emoji picker: a compact catalog kept in the app (a selection of Unicode's groups, in Unicode's
// order, each emoji with its CLDR short name), search by name, and the recent picks kept on this phone.
// Behaviour follows mousse-mobile core/src/emoji.rs. Every emoji here is Emoji 13.0 or older, so current Android
// and iOS draw them all.

export interface Emoji {
  emoji: string
  name: string
}

export interface EmojiGroup {
  id: string
  title: string
  items: Emoji[]
}

/** `emoji name|emoji name|…` per group. */
const GROUPS: Array<[id: string, title: string, entries: string]> = [
  ['smileys', 'Smileys', '😀 grinning face|😃 grinning face with big eyes|😄 grinning face with smiling eyes|😁 beaming face|😆 grinning squinting face|😅 grinning face with sweat|🤣 rolling on the floor laughing|😂 face with tears of joy|🙂 slightly smiling face|🙃 upside down face|😉 winking face|😊 smiling face with smiling eyes|😇 smiling face with halo|🥰 smiling face with hearts|😍 heart eyes|🤩 star struck|😘 face blowing a kiss|😋 face savoring food|😛 face with tongue|😜 winking face with tongue|🤪 zany face|🤑 money mouth face|🤗 hugging face|🤭 face with hand over mouth|🤫 shushing face|🤔 thinking face|🤐 zipper mouth face|🤨 face with raised eyebrow|😐 neutral face|😑 expressionless face|😶 face without mouth|😏 smirking face|😒 unamused face|🙄 face with rolling eyes|😬 grimacing face|😌 relieved face|😔 pensive face|😪 sleepy face|😴 sleeping face|😷 face with medical mask|🤒 face with thermometer|🤢 nauseated face|🤧 sneezing face|🥵 hot face|🥶 cold face|🥴 woozy face|😵 dizzy face|🤯 exploding head|🤠 cowboy hat face|🥳 partying face|😎 smiling face with sunglasses|🤓 nerd face|🧐 face with monocle|😕 confused face|😟 worried face|🙁 slightly frowning face|😮 face with open mouth|😲 astonished face|😳 flushed face|🥺 pleading face|😦 frowning face with open mouth|😨 fearful face|😰 anxious face with sweat|😢 crying face|😭 loudly crying face|😱 face screaming in fear|😖 confounded face|😣 persevering face|😞 disappointed face|😓 downcast face with sweat|😩 weary face|😫 tired face|🥱 yawning face|😤 face with steam from nose|😡 pouting face|😠 angry face|🤬 face with symbols on mouth|😈 smiling face with horns|💀 skull|💩 pile of poo|🤡 clown face|👻 ghost|👽 alien|🤖 robot|😺 grinning cat|😹 cat with tears of joy|😻 smiling cat with heart eyes|🙈 see no evil monkey|🙉 hear no evil monkey|🙊 speak no evil monkey'],
  ['people', 'People', '👋 waving hand|🤚 raised back of hand|✋ raised hand|🖖 vulcan salute|👌 ok hand|🤌 pinched fingers|🤏 pinching hand|✌️ victory hand|🤞 crossed fingers|🤟 love you gesture|🤘 sign of the horns|🤙 call me hand|👈 backhand index pointing left|👉 backhand index pointing right|👆 backhand index pointing up|👇 backhand index pointing down|☝️ index pointing up|👍 thumbs up|👎 thumbs down|✊ raised fist|👊 oncoming fist|👏 clapping hands|🙌 raising hands|👐 open hands|🤲 palms up together|🤝 handshake|🙏 folded hands|✍️ writing hand|💪 flexed biceps|🧠 brain|👀 eyes|👁️ eye|👶 baby|🧒 child|🧑 person|👩 woman|👨 man|🧓 older person|🧑‍💻 technologist|🧑‍🔬 scientist|🧑‍🎨 artist|🧑‍🚀 astronaut|🕵️ detective|🤷 person shrugging|🤦 person facepalming|🙋 person raising hand|🙆 person gesturing ok|🙅 person gesturing no|💁 person tipping hand|🏃 person running|🚶 person walking|💃 woman dancing|🕺 man dancing|🧘 person in lotus position|👥 busts in silhouette|👪 family'],
  ['nature', 'Animals & nature', '🐶 dog face|🐱 cat face|🐭 mouse face|🐹 hamster|🐰 rabbit face|🦊 fox|🐻 bear|🐼 panda|🐨 koala|🐯 tiger face|🦁 lion|🐮 cow face|🐷 pig face|🐸 frog|🐵 monkey face|🐔 chicken|🐧 penguin|🐦 bird|🐤 baby chick|🦆 duck|🦅 eagle|🦉 owl|🦇 bat|🐺 wolf|🐴 horse face|🦄 unicorn|🐝 honeybee|🐛 bug|🦋 butterfly|🐌 snail|🐞 lady beetle|🐢 turtle|🐍 snake|🦖 t-rex|🐙 octopus|🦀 crab|🐠 tropical fish|🐬 dolphin|🐳 spouting whale|🦈 shark|🐘 elephant|🦒 giraffe|🐿️ chipmunk|🦔 hedgehog|💐 bouquet|🌸 cherry blossom|🌹 rose|🌻 sunflower|🌷 tulip|🌱 seedling|🌲 evergreen tree|🌳 deciduous tree|🌴 palm tree|🌵 cactus|🍀 four leaf clover|🍁 maple leaf|🍂 fallen leaf|🍄 mushroom|🌍 globe showing europe africa|🌙 crescent moon|⭐ star|🌟 glowing star|✨ sparkles|⚡ high voltage|🔥 fire|🌈 rainbow|☀️ sun|⛅ sun behind cloud|☁️ cloud|🌧️ cloud with rain|⛈️ cloud with lightning and rain|❄️ snowflake|☃️ snowman|🌊 water wave|💧 droplet'],
  ['food', 'Food & drink', '🍏 green apple|🍎 red apple|🍐 pear|🍊 tangerine|🍋 lemon|🍌 banana|🍉 watermelon|🍇 grapes|🍓 strawberry|🫐 blueberries|🍒 cherries|🍑 peach|🥭 mango|🍍 pineapple|🥥 coconut|🥝 kiwi fruit|🍅 tomato|🥑 avocado|🍆 eggplant|🥕 carrot|🌽 ear of corn|🌶️ hot pepper|🥦 broccoli|🧄 garlic|🥐 croissant|🍞 bread|🥨 pretzel|🧀 cheese wedge|🥚 egg|🍳 cooking|🥞 pancakes|🥓 bacon|🍔 hamburger|🍟 french fries|🍕 pizza|🌭 hot dog|🌮 taco|🌯 burrito|🥗 green salad|🍝 spaghetti|🍜 steaming bowl|🍣 sushi|🍱 bento box|🍤 fried shrimp|🍙 rice ball|🍦 soft ice cream|🍩 doughnut|🍪 cookie|🎂 birthday cake|🍰 shortcake|🧁 cupcake|🍫 chocolate bar|🍬 candy|🍯 honey pot|🍿 popcorn|☕ hot beverage|🍵 teacup without handle|🧃 beverage box|🥤 cup with straw|🧋 bubble tea|🍺 beer mug|🍻 clinking beer mugs|🍷 wine glass|🥂 clinking glasses|🍸 cocktail glass|🍹 tropical drink|🧊 ice'],
  ['activities', 'Activities', '🎃 jack o lantern|🎄 christmas tree|🎆 fireworks|🎇 sparkler|🎈 balloon|🎉 party popper|🎊 confetti ball|🎁 wrapped gift|🎗️ reminder ribbon|🏆 trophy|🥇 first place medal|🥈 second place medal|🥉 third place medal|🏅 sports medal|⚽ soccer ball|🏀 basketball|🏈 american football|⚾ baseball|🎾 tennis|🏐 volleyball|🏓 ping pong|🏸 badminton|⛳ flag in hole|🎣 fishing pole|🎿 skis|🛹 skateboard|🥊 boxing glove|🎯 bullseye|🎮 video game|🕹️ joystick|🎲 game die|🧩 puzzle piece|♟️ chess pawn|🎨 artist palette|🎭 performing arts|🎬 clapper board|🎤 microphone|🎧 headphone|🎵 musical note|🎶 musical notes|🎹 musical keyboard|🎸 guitar|🥁 drum|🎻 violin'],
  ['travel', 'Travel & places', '🚗 automobile|🚕 taxi|🚌 bus|🏎️ racing car|🚓 police car|🚑 ambulance|🚒 fire engine|🚚 delivery truck|🚲 bicycle|🛴 kick scooter|🏍️ motorcycle|🚨 police car light|🚦 vertical traffic light|🚧 construction|⛽ fuel pump|🚂 locomotive|🚆 train|🚇 metro|✈️ airplane|🛫 airplane departure|🛬 airplane arrival|🚁 helicopter|🚀 rocket|🛸 flying saucer|⛵ sailboat|🚤 speedboat|🚢 ship|⚓ anchor|🗺️ world map|🧭 compass|🏔️ snow capped mountain|🌋 volcano|🏕️ camping|🏖️ beach with umbrella|🏝️ desert island|🏠 house|🏡 house with garden|🏢 office building|🏥 hospital|🏦 bank|🏨 hotel|🏫 school|🏭 factory|🏰 castle|🗼 tokyo tower|🗽 statue of liberty|⛲ fountain|🌃 night with stars|🌅 sunrise|🌇 sunset|🎡 ferris wheel|🎢 roller coaster'],
  ['objects', 'Objects', '⌚ watch|📱 mobile phone|💻 laptop|⌨️ keyboard|🖥️ desktop computer|🖨️ printer|🖱️ computer mouse|💾 floppy disk|💿 optical disk|📷 camera|🎥 movie camera|📺 television|📻 radio|🔋 battery|🔌 electric plug|💡 light bulb|🔦 flashlight|🕯️ candle|💸 money with wings|💰 money bag|💳 credit card|💎 gem stone|⚖️ balance scale|🔧 wrench|🔨 hammer|🛠️ hammer and wrench|⚙️ gear|🔩 nut and bolt|🧰 toolbox|🧲 magnet|🧪 test tube|🔬 microscope|🔭 telescope|💊 pill|🩹 adhesive bandage|🧹 broom|🛒 shopping cart|🔑 key|🗝️ old key|🔒 locked|🔓 unlocked|🚪 door|🛏️ bed|📦 package|📫 closed mailbox with raised flag|✉️ envelope|📧 e-mail|📝 memo|✏️ pencil|🖊️ pen|📁 file folder|📂 open file folder|📅 calendar|📆 tear off calendar|📈 chart increasing|📉 chart decreasing|📊 bar chart|📋 clipboard|📌 pushpin|📎 paperclip|✂️ scissors|🗑️ wastebasket|📚 books|📖 open book|🔖 bookmark|🏷️ label|📰 newspaper|🔔 bell|🔕 bell with slash|📣 megaphone|⏰ alarm clock|⏳ hourglass not done|⌛ hourglass done|🔍 magnifying glass tilted left|🔗 link|🧾 receipt'],
  ['symbols', 'Symbols', '❤️ red heart|🧡 orange heart|💛 yellow heart|💚 green heart|💙 blue heart|💜 purple heart|🖤 black heart|🤍 white heart|🤎 brown heart|💔 broken heart|❣️ heart exclamation|💕 two hearts|💖 sparkling heart|💯 hundred points|💢 anger symbol|💥 collision|💫 dizzy|💬 speech balloon|💭 thought balloon|💤 zzz|✅ check mark button|☑️ check box with check|✔️ check mark|❌ cross mark|❎ cross mark button|➕ plus|➖ minus|➗ divide|✖️ multiply|❓ red question mark|❔ white question mark|❗ red exclamation mark|‼️ double exclamation mark|⁉️ exclamation question mark|⚠️ warning|🚫 prohibited|⛔ no entry|🔴 red circle|🟠 orange circle|🟡 yellow circle|🟢 green circle|🔵 blue circle|🟣 purple circle|⚫ black circle|⚪ white circle|🟥 red square|🟩 green square|🟦 blue square|⬆️ up arrow|⬇️ down arrow|⬅️ left arrow|➡️ right arrow|↩️ right arrow curving left|🔄 counterclockwise arrows button|🔁 repeat button|▶️ play button|⏸️ pause button|⏹️ stop button|⏩ fast forward button|🆕 new button|🆗 ok button|🆒 cool button|🆘 sos button|ℹ️ information|♻️ recycling symbol|🏁 chequered flag|🚩 triangular flag|🏳️ white flag|🏴 black flag'],
]

let catalog: EmojiGroup[] | undefined

/** Every group, in Unicode's order. */
export function emojiGroups(): EmojiGroup[] {
  catalog ??= GROUPS.map(([id, title, entries]) => ({
    id,
    title,
    items: entries.split('|').map((entry) => {
      const space = entry.indexOf(' ')
      return { emoji: entry.slice(0, space), name: entry.slice(space + 1) }
    }),
  }))
  return catalog
}

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** How well one typed word matches a name: the same word (0), the start of one (1), inside one (2). */
function tier(query: string, nameWords: string[]): number | undefined {
  let best: number | undefined
  for (const word of nameWords) {
    const found = word === query ? 0 : word.startsWith(query) ? 1 : word.includes(query) ? 2 : undefined
    if (found !== undefined && (best === undefined || found < best)) best = found
  }
  return best
}

/**
 * The emoji whose name matches every typed word, at most `limit`: names with a typed word as a whole word first, then
 * as the start of a word, then inside one. Among equals, shorter names come first, then the catalog's order.
 */
export function emojiSearch(query: string, limit = 120): Emoji[] {
  const typed = words(query.slice(0, 64))
  if (!typed.length || limit <= 0) return []
  const found: Array<{ rank: number; length: number; index: number; item: Emoji }> = []
  let index = 0
  for (const group of emojiGroups()) {
    for (const item of group.items) {
      const nameWords = words(item.name)
      let worst = 0
      for (const word of typed) {
        const rank = tier(word, nameWords)
        if (rank === undefined) { worst = -1; break }
        worst = Math.max(worst, rank)
      }
      if (worst >= 0) found.push({ rank: worst, length: nameWords.length, index, item })
      index += 1
    }
  }
  found.sort((a, b) => a.rank - b.rank || a.length - b.length || a.index - b.index)
  return found.slice(0, limit).map((entry) => entry.item)
}

const RECENT_KEY = 'mousse.emoji.recent'
export const MAX_RECENT = 32
const MAX_EMOJI_LENGTH = 32

/** The recent emoji after a pick: the pick first, then the earlier ones without it, at most 32; blanks and repeats go. */
export function recentAfter(recent: readonly string[], picked: string): string[] {
  const out: string[] = []
  for (const entry of [picked, ...recent]) {
    if (out.length === MAX_RECENT) break
    const emoji = typeof entry === 'string' ? entry.trim() : ''
    if (emoji && emoji.length <= MAX_EMOJI_LENGTH && !out.includes(emoji)) out.push(emoji)
  }
  return out
}

/** The recent picks kept on this phone, newest first. */
export function loadRecentEmoji(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === 'string').slice(0, MAX_RECENT) : []
  } catch {
    return []
  }
}

/** Remembers a pick and gives the new recent list. */
export function rememberEmoji(picked: string): string[] {
  const next = recentAfter(loadRecentEmoji(), picked)
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch { /* private mode: recents last this visit only */ }
  return next
}
