# Changelog

What changed in each version of the Mousse phone app, newest first. The app shows this list in Settings and, after an update, in "What's new".

Add one line under Unreleased for each change people will notice. Write plain, simple English, one short line per change, with no jargon and no em dashes. Each build files the Unreleased lines under its own version, so nobody moves them at release time. Put the changes people will notice most first: "What's new" shows the first 8 lines of each version.

## Unreleased

- Threads and bots on Home now look the same: picture, text sizes, row height, time and computer all match.
- A thread's row starts with its title, then its project, then its computer. Its time reads like a bot's.
- When the microphone stops during voice chat and comes back, voice chat hears you again without a tap.
- When a part of a reply cannot be read at once, voice chat tries again instead of ending the reply.
- When the phone's sound fails during a reply, voice chat goes on or ends the reply, and no longer stays on Speaking.
- Leaving voice chat while it still starts now turns the microphone off at once.
- The words of a reply in a thread fade in as they come, and the page rises evenly instead of jumping line by line.
- A message you send to your agent or a bot pops in at the end of the chat, and the chat glides up to make room for it.
- In a thread, tap Worked for and its steps open right below it. The line you tapped no longer jumps off the screen.
- A thread's Pull request panel lists all open pull requests of the project. Tap one to read, review or merge it.
- A pull request has a bell: the thread gets a line when something changes on it, or its agent wakes up and acts on it.
- Swipe the bar for background work left or right to shrink it to a small bubble on that side. Tap to bring it back.
- Reminders a bot sets or changes are now one small line under its reply. Tap it for names and times, and a name for more.
- Cards a bot designs itself, like a weather card or a timetable, now show in its chat on the phone.
- While you select words in a chat, the page stays still, also when a reply is being written below.
- Tap the quote above a message in a bot's chat and the exact words it quotes light up, not the whole message.
- The line that said "Writing" no longer stands under words that are being written.
- More of what an agent does reads in plain words, like "Listed saved secrets" or "Changed Mousse's settings".
- When agents send each other their full answers, the message shows the words alone, without the tags around them.
- Paste a key into a Group and the message box warns you that whoever reads it can use it. One tap takes it out.
- When your bot asks before it sends something you asked for in a Group, the card says which Group and channel it was.
- A project without threads has a grey name and a 0 in its row. Tap it to start a thread there.
- Projects with the most threads are on top, and the thread filter can show the threads in no project.
- A thread's row shows how its pull requests stand, and its Pull request panel lists them all.
- Pictures from the web now show in a bot's chat. The bot's computer fetches them, so the website never sees your phone.
- An applet goes on where you left it on the computer, and your agent or bot sees what you do in it on the phone.
- Type @ in a Group to find your own bots that are not in it yet. Tap one to add it, and it is tagged once it is there.
- A bot's whole name typed out in a Group now tags it too, as it does for a person.
- Tap any bot in a Group to open its settings. For somebody else's bot you see what it can do and who can use it.
- While an agent works, its line says more: what it just ran, what it waits for, and a countdown before it tries again.
- That line stays long enough to read and changes softly, so it no longer flickers when the agent is quick.
- When you switch a thread's model, the note about it stands right under your message, above the agent's work.
- Under a bot's reply, a small time like 13s says how long it worked. Tap it for each step, and a step for more.
- When a command a bot left running ends, its reply now shows how it went and the last lines it wrote.
- When a bot changes Mousse's settings for you, its chat says what changed, and Undo puts it back.
- Sending a message to a bot while you read further up keeps your place. Tap Go to latest to see the answer.
- A message you reply to is quoted in plain words, without stars and web addresses.
- A reply to a message of files alone quotes their names exactly as they are. Pictures alone are quoted as photos.
- Files in a bot's chat are small cards that show how each file starts. Swipe sideways when there are several.
- Commit, push and open a pull request from a thread's Changes, in one go. The message is written for you.
- In Changes, untick a file to leave it out of the commit. It opens on what is not committed yet.
- One bar above the message box in place of a pile of them. It shows what matters most now, and +2 opens the rest.
- Long answers show up more smoothly as they are written, with less work for your phone.
- In threads and bot chats, Go to latest is a small round arrow at the side. It no longer covers what you read.
- Group channels have the same arrow now, after you scroll up. Tap it to go back to the newest messages.
- Scrolling up in a Group or bot chat shows a small spinner while earlier messages load, in place of the words.
- In the bot list, the circle behind each face is now filled with that bot's own colour.
- In the bot list, a bot's computer now has its own small line under the message, so more of the message shows.
- In the bot list, each bot's face now stands in a thin circle, and a sleeping mouse's ears are no longer cut off.
- At the top of a bot's chat and its own page, a sleeping mouse's ear is no longer cut off either.
- In a thread that a bot started, the small face beside "Started by" is whole. Some phones drew only the top of it.
- Settings has a new, shorter look: small rows, with your devices, account and voice each on a page of their own.
- Download, pick and delete a computer's voice models from your phone, and set its voice, speed and language.
- TinyASR, a small voice typing model, now knows 73 languages, like Hindi and Tamil. Pick yours in Settings, Voice.
- Add an API key for online voice models from your phone, in Settings, Voice. The key goes to your computer only.
- Add your own bot to a Group from your phone again, in the Group's info. Update Mousse on your computer too.
- Hold a message in a thread or a bot's chat and everything you can do with it comes up at the bottom, by your thumb.
- While a bot's reply is read aloud, nothing covers its words. Tap the bar above the message box to go to that reply.
- React to a bot's message with any emoji. If your thumb slips, tap Undo.
- Tap a picture, video or file in the message box to open it before you send it.
- Backspace in an empty message box no longer removes your pictures and files.
- Type /secform in a thread to share passwords and keys safely, as in a bot's chat. Revoke them right in the chat.
- More commands work in a thread: /goal, /clear, /fork, /sidechat, /rename, /archive and /usage.
- A message that starts with a / no longer fails with "Invalid workflow request identity" while the agent replies.
- Pictures you send in a thread are larger and stand above your message. Swipe sideways when there are several.
- When the agent can't start, the thread now says why and has a Retry button that sends your message again.
- A thread whose last run failed always says why at the end. Before, sometimes only a red warning sign showed.
- In voice chat, noise in the room delays a reply only until the noise stops, not until it is written down.
- Voice chat starts speaking a reply as its sound arrives, without waiting for each whole clip.
- The list of Groups shows a new message at once, and its number goes as soon as you read it on your computer.
- Group info on your own server says when you need your computer to change it, instead of showing buttons that do nothing.
- Messages in Groups show their formatting: bold, lists, links, code and tables. Wide code and tables scroll sideways.
- In Groups, every bot has its face, and a name tagged in a message shows as a chip right in the sentence.
- In Groups, tap a picture, a name or a chip to see who it is. From there, write to a person or set up your bot.
- People in a Group have their picture: the one of their Mousse ID, or another one they chose for that Group.
- Tap your own picture in a Group to use another one there, or go back to your main one.
- React to a message in a Group: hold it and tap React, or tap a reaction under it. Hold one to see who reacted.
- Reply to one message in a Group: its replies stand together on a page, and a line under the message opens them.
- A reply in a Group can go to the channel too. New replies are counted, and a button takes you to those out of sight.
- Change or delete a message in a Group: hold it and tap More. A small clock shows until the others see it too.
- After you delete your own message in a Group, Write it again brings its words and files back into the box.
- Ask something in a Group, then hold the best reply and tap the tick: it stands under your question as the answer.
- Put several emoji on one message in a Group. The new button after the last one adds another.
- Name people in a Group: type @ and pick a person or a bot, or type a person's whole name.
- @channel in a Group names everyone in the channel. A message that names you has a warm background and says @You.
- When a Group's server or this app needs an update, the Group says so. What you write there waits and then goes.
- Send photos and files in a Group channel with the new plus. Pictures show in the chat and open full screen.
- In a Group, write the next message while the last one or its pictures still go up. A failed one holds up no other.
- Send works at once in a Group, also right after you come back and without a connection. The message goes when it can.
- A Group message that has not gone out yet, and its files, survive closing the app. It goes when you open it again.
- A private message in a Group that has not gone out yet survives closing the app too.
- Without a connection you can still open a Group's channels, read what is saved and write. One line says so.
- A message you send in a Group stays in place as it arrives. It vanished for a moment and slid in again.
- A Group channel stays open when you come back to the app without a connection, and keeps a photo you picked.
- Save or share a picture you opened in a Group, with the buttons under it.
- Groups answer much faster: channels open sooner, messages go out sooner, and Send works sooner when you come back.
- The plus for files in a Group channel shows much sooner after you open it.
- Private messages in a Group go out from the phone. Each one used to say that it may not have been sent.
- The list of private conversations in a Group channel shows who is in each one.
- Writing privately in a Group no longer says it can't check who may read it before it has asked.
- Messages in a Group show when they were sent, with a line for each day.
- Group info says Forever when a Group keeps its messages for good. It used to say 0 days.
- Share on a message in a Group gives its photos and files together with its words.
- Links to your computer's threads open again when you're signed in with your account, not "Other computer".
- In voice chat, a reply that a noise paused plays on by itself 10 seconds later, from where it stopped.
- In voice chat, a noise written down as a sound, or an "mm-hmm", no longer stops a reply or goes as a message.
- Group info opens faster. It no longer waits for live updates to connect first.
- Who can read a Group channel now shows in the channel's info, not over its chat.
- Your own bot in a Group takes longer about text and more skills once all your devices are updated.
- A long turn stays folded while the agent works on, and before the phone has its first message.
- Voice chat makes no waiting sound when it is turned off on your computer, once the computer is updated.
- A pull request in a thread now shows as on the computer: pictures, videos, checks and their logs, files and commits.
- Set labels, reviewers and assignees, comment on lines of code, review and merge a pull request from your phone.
- Links to GitHub issues in a thread open in the app too.
- Debug builds of the Android app open Groups connections much faster, so Group reads no longer run out of time there.
- Voice chat starts reading a reply aloud after its first few words, as on the computer, not after a whole sentence.
- Group info shows a Group's roles the first time you open it. Before, you had to tap Try again.
- Bots now ask you one simple thing at a time. The rest waits above the message box, with a button to answer each.
- Type your own answer right under a bot's question. When it asks several at once, you now see and answer them all.
- A bot's answer no longer disappears when you write again while it replies. Every answer stays where you read it.
- You now see a bot's words while it writes them, as on the computer, not only once the whole answer is done.
- What you write to a bot at its usage limit is no longer lost. It answers all of it once the limit ends.
- Retry in a bot's chat now answers what got no answer, once. The new answer takes the place of the one that stopped.
- Stop in a bot's chat now stops everything you asked there, also messages that wait. Retry answers them after all.
- In voice chat, your bot says each answer once, and only to what you asked. Before, it could repeat or mix them up.
- A bot's reply you stop now says "Stopped", and a message that could not be sent stays where you wrote it.
- Group, channel and role names can be as long as you like on servers that take long names.
- Groups have a new look, as on the computer: messages in rows, round pictures, one-line replies and a simpler list.
- Holding a message in a Group shows Reply, Copy and Share right over it, with everything else under More.
- Voice Learning left the phone's Settings. Each computer has its own switch and model, so set it there, under Labs.
- In a Group whose server allows it, mention as many bots as you like in one message.
- A video, picture or file you send while a reply runs shows at once, with how far it has come, also when you come back.
- A queued message keeps the previews of its videos and files. Before, they shrank to a paperclip and a number.
- Voice chat lets you finish. Pause to think, or add something while it works, and all of it is heard.
- While you wait for a reply, voice chat sounds three soft falling notes instead of saying "Hmm" and other phrases.
- In voice chat, you hear your bot's reply while it is being written. Before, you waited until all of it was there.
- Copy a thread's reference from the thread list, Projects or the open thread. Paste it in a chat to point an agent at it.
- A thread reference in the message box now shows the thread's name instead of a long link.
- "Interrupted" and "Stopped" now show on the answer that was cut off, and an answer before a restart stays in view.
- When finished tasks wake a thread, its older answers become a row each, with a title and pictures. Tap one to read it.
- Scroll up in a Group chat to read all its older messages, page by page, not only the newest 240.
- Groups on the phone set no limits of their own: all your Groups show, and you can add many bots at once.
- "Worked for" in a thread now leaves out the time it waited for you, as on the computer.
- A reply cut off by a restart or crash no longer counts the time until Mousse started again as work.
- While a message waits for your computer, the message box no longer shows Stop or Queue a message.
- A picture in a bot's chat that fails to load, for example after the computer restarts, is now tried again by itself.
- What your bot says before it starts on something now shows in its chat right away.
- "Worked for" in a thread now counts the time a reply took to write. Before, a long reply could say less than a second.
- The thread you used last now has a faint shade in the thread list, so you can find it again.
- On a new phone, join a Group on your own server with a link, right from the first screen and without signing in.
- Closing an applet you opened full screen leaves the thread where you were, instead of jumping to its end.
- Ask a bot privately in a Group with Ask privately, instead of in front of the whole channel.
- When your bot needs your OK in a Group, you see its whole answer and choose Allow Once, Allow for Today or Reject.
- A small applet in a thread or bot chat takes only the space it needs, with no empty space below it.
- What you read stays in place when an applet near it loads, also as you open a thread that ends in one.
- Add your own bot to a Group from your phone with Add your bot.
- In a Group you can make roles and choose who can ask each bot, where the Group’s server supports it.
- A change in a Group, like who can use a bot or an Allow, first asks for your fingerprint, face or screen lock.
- Turn on a notification for when a bot needs your OK while the app runs. It never says what it is about.
- A picture in a reply stands on its own line, whole and as wide as the words, and nothing moves when it loads.
- A message you send no longer says Working before your computer has it, for example when the connection is gone.
- Take control of a bot's browser and its page now fits your phone. Desktop site makes it wide again.
- A Group channel says who can read it, over its messages. Tap the line to see every reader and why.
- Groups are now a standard part of the app, in every build.
- Scroll up in a long thread and the text stays under your finger as older messages load.
- "Worked for" under a bot's reply now says how long the bot really worked. Before, time it waited for you counted too.
- Attached Markdown, text, code, PDFs, sounds and videos open in Mousse. Open in another app is one tap away.
- Type @ in a Group channel and pick a bot to ask it. Its answer shows to everyone in the channel.
- Your own bots no longer answer in Groups, and their questions there are only to read. Chats with them stay the same.
- What bots wrote in a Group stays there to read, with each question's choices and what became of it.
- A Group chat keeps the messages it already showed when it reads new ones, instead of only the newest page.
- After a restart, a Group chat keeps the messages saved on your phone, also when new ones load first.
- New Group messages show at once while older ones still load, and a chat recovers when a read gets no answer.
- A Group chat you scrolled up in stays where you are when messages come in, and what you selected stays selected.
- When a Group's server does not know a request, the chat stays open to write in, instead of being taken away.
- Press and hold a Group message to reply, copy, share or hear it read aloud. Swipe left on it to reply.
- Group chats use the bot chat's message box, so you can dictate with the microphone.
- A Group message you send shows in the chat at once. One that wasn't sent offers Retry and Remove.
- A Group message you send no longer shows up twice when the connection drops before the server's answer arrives.
- Leave a Group chat while a message is being sent and come back: it now shows when it went, or Retry if it did not.
- Group chats show messages as bubbles, with who wrote each one, a bot's face and colour, and the bots a message names.
- A phone set up for several private servers now shows the Groups from all of them.
- With messages selected, a narrow phone shows how many in full, instead of cutting it to "1 sel…".
- Voice chat on your phone uses the words Voice Learning learned on your computer. Dictation stays as it was.
- When a computer stops a recording because the phone changed hands, the phone says so and never sends it again.
- A thread keeps the access you start it with. To go on with another, fork the thread with one tap in its settings.
- A model without the access of your thread now offers a fork that runs on it.
- New threads offer only the access modes that the picked model has.
- A computer's owner now gives you Full, Read-only or no access. With Read-only you can read threads, not change them.
- When someone lowers your access to their computer, what the phone kept of it goes too.
- When an owner gives your phone to someone else, or takes it back, nothing left unsent goes out as theirs.
- Then the words left in that computer's message boxes go too, so the next person never sees them.
- Files shared from another app that weren't added yet go too.
- A share not yet put into a chat goes whenever any of your paired computers changes hands. Share it again.
- This also works when you forgot that computer and the app restarted before it was paired again.
- Words left for that computer's bots go too, also after the app restarted or the bot was deleted.
- New bots no longer ask which devices may use them.
- Voice chat now reads the last sentence of a finished message at once, instead of waiting up to a second.
- Voice chat says a soft "Hmm" when a reply takes over 3 seconds, and it fades out as soon as the answer is ready.
- Voice chat starts getting your computer's speech models ready when you open it.
- Voice chat keeps your computer's speech models ready for five minutes after each answer.
- Voice chat also gets the agent ready on your computer when you open it and after each answer.
- Turn on Voice Learning and pick its model under Labs in Settings. It stays in step with Labs on your computer.
- Voice chat reads a reply to its end when work that finished in the background shows up in the middle of it.
- A thread's status no longer gets stuck until you reopen the app after the phone changes network or connection.
- Messages still go out while several long threads are being read at once.
- When a computer doesn't allow your phone over a route, the app says so instead of only "Offline".
- A message sent while the computer is out of reach now waits until it is back; Delete takes it back.
- Messages to a thread, with files or as a steer too, now go in the order you wrote them, also after a lost connection.
- A thread you open while its computer is out of reach now has its message box. What you write there waits.
- A bot chat stays on the message you are reading when older messages load. Before, it jumped far down.
- Scroll up even a little in a bot chat and it stays there while the bot works and replies.
- After a long time away, a bot chat stays where you were reading. Before, over 50 new messages replaced it all.
- A bot chat opens at its newest message, also when much came since you last had it open.
- When you clear a bot's chat on the computer, its messages leave the phone at once too.
- Drag a table in a chat sideways and only the table moves. The message no longer slides away with it.
- A message you swipe while its text changes goes back to its place. Before, it could stay pushed to the left.
- If you lose access to a Group channel, what you were typing stays, so you can copy it or remove it.
- A Group deleted or left on another device no longer stays on the phone as "Unnamed Group".
- Groups show at once when you reopen the app, and channels show recent messages while new ones load.
- Tapping a Group channel opens its chat full screen. Channel info opens on its own page.
- New messages in an open Group show in about a second, and keep coming after the connection drops or you were away.
- A new message no longer closes what you have open in a Group, or loses what you were typing.
- Group info no longer calls a bot Offline when that is not known, as with a bot that answers its mentions.
- Changing a Group's settings, or adding a bot elsewhere, no longer closes your channel or loses what you typed.
- A Group you make or join on another device shows on the phone by itself, within a few seconds.
- Such a Group now shows its real name by itself, instead of a code until you open it.
- Groups with more than 256 people or bots open on the phone.
- When a Group's server needs an update to show all new messages by itself, the phone says so.
- The words now show while you speak, in the message box and in voice chat, and a recording can go on past five minutes.
- When the connection drops while you dictate, nothing you said is lost. It goes on once the connection is back.
- In voice chat, ask for a faster voice, a longer pause or no waiting sound, or to end it, and the phone does so.
- When an agent needs you on a page, to sign in or solve a captcha, the browser screen says why. Tap it to take control.
- When you hand a page back and the connection drops just then, the agent now goes on by itself. Before, it could wait.
- A computer that stops sharing its browser with this phone no longer leaves the last page on the bot's Panels tab.
- Archive a thread and its row slides away while the ones below move up. If your computer says no, it slides back.
- When a thread can't be archived because something is left in it, the phone says what, and you can hide it instead.
- Swipe back while you pick threads and the picking ends. It no longer closes the app. A search ends the same way.
- Undo on a short message at the bottom now works wherever you tap it. Taps on its right side used to do nothing.
- Usage limits show what you can use now: each account on one line, its 5-hour and weekly limits side by side.
- Forget a computer that is off, and it takes this phone off its list once both are on again. Before, it kept the phone.
- One Group that can't be reached no longer hides your other Groups. It stays in the list, and opening it says why.
- When Groups can’t load, the phone says why. Trying again really starts over, and signed out it offers to sign in.
- Groups have their own tab now, next to Bots. Its round button makes a Group or joins one.
- Usage limits open from the gauge next to Settings: one line per limit, and each account once across your computers.
- A picture you send into a running reply shows at once and stays, with or without words.
- With Steer on, a message with pictures goes into the running reply too, instead of waiting for the next one.
- A new thread's project list has a search at the bottom once it is long, and shows more projects at a time.
- Pin, archive or rename a thread while its computer is offline. The computer gets it when it is back.
- YouTube, Instagram and Facebook links you send now show a preview. Press × above the text to send only the link.
- Opening or closing the keyboard no longer flashes a white or black block at the bottom of the screen.
- Voice chat reads the last line an agent writes before it goes on working. Before, it waited for the agent's next words.
- An agent's replies in a thread show in full, with no Show more to tap. A bot's newest reply does too.
- When a bot sets a reminder or an automation, its chat shows it in one line. Pause, cancel or undo right there.
- Hold a message, then tap a word in it to select text from there. Swipe back to leave the selection.
- When a thread's agent needs you to sign in or solve a captcha, a card shows it. Tap Done and it goes on by itself.
- When a workflow step waits for you, a card in the thread shows it. Allow or refuse it, or answer its question, there.
- The phone also connects directly over IPv6, which helps on mobile networks that block it over IPv4.
- On another Wi-Fi than your computer's, the phone connects about 3 seconds sooner.
- With a VPN on, the phone still finds your computer on the same Wi-Fi.
- Connection and speed calls a route Available only once it worked on the network you are on now.
- The terminal is a real one now: full color, programs like vim, copy and paste, and swiping between terminals.
- The terminal stays open when the connection drops for a moment, and goes on where it was.
- A terminal open on both your phone and your computer fits the one you use last.
- While you use a terminal on your computer, the phone shows all of it, in small text until you tap it.
- The Terminal page now notices by itself when you open or close a terminal on your computer.
- After Wi-Fi comes back or the network changes, the phone looks for your computers again at once.
- New project lists your computer's folders to tap through, and no longer says it failed after adding one.
- Tag a bot by its name in a Group from your phone and it now answers.
- Your computers now list this phone by its model, like Pixel 8, instead of Phone.
- When Direct QUIC does not work, Connection and speed now says why, in plain words.
- Right after pairing over a relay, on mobile data, the phone can connect directly without being reopened first.
- A message you send while a reply runs shows once, not twice, and shows its pictures, which open on a tap.
- No more box over your lists when a computer is offline. Its rows are marked, and Settings, Devices says why.
- A steered message stops looking like it waits once the agent has it. Until then, it says what it waits for.
- A steered message that waits says for how long too, and Stop and send now gets it in at once.
- When a computer goes offline, its threads stop counting and say they were working when it went offline.
- Queued messages no longer say they wait for compacting when they do not, and it stops spinning when offline.
- A message still waiting after you stop a reply says it was not sent, with a Send now button.
- On the same Wi-Fi, the phone finds your computer sooner and gets back to it more easily after a dropped link.
- The phone leaves the relay for a direct connection again, once Mousse on the computer is updated too.
- A computer paired by invitation now connects directly by itself over your own relay. Direct QUIC can be turned off.
- Tapping Edit twice on a waiting message no longer closes the editor again.
- A subagent that runs on another of your computers opens its thread there when you tap it.
- A message another agent sends to a thread is now one small line you can tap to read, not a big message in your chat.
- A message from an agent on another of your computers opens that agent's thread, also when your list doesn't show it.
- You can dictate a reply again: the microphone stays until you type, then slides away.
- A message you steer into a running reply shows once, not also as a queued message, and stays in view until it is read.
- A message that may not have arrived stays in view, so you can send it again or remove it.
- Forgetting a computer now also takes the phone off that computer's list, so it no longer stays there as offline.
- When a computer has removed this phone, the app says so and how to fix it, instead of calling the computer offline.
- Threads, bot chats and terminals update faster, and catch up without reloading after a lost connection.
- Connection and speed shows since when it is connected again, instead of "Address hidden" where the time belongs.
- Pairing steps and bot messages now use the same button and access names as Mousse on the computer.
- Opening the app no longer sometimes says "Lost the connection" to a computer that is there until you tap Try again.
- "Lost the connection" stays until your computer is back, instead of going away for a moment at each try.
- When something goes wrong, the app says it in plain words and never shows an internal code like "peer_offline".
- In voice chat, a reply can put an email or other long text in the chat without reading it aloud.
- In voice chat, stop a spoken reply halfway and the agent knows what you missed. It decides what to say again.
- When an agent asks to run a command, it shows in color where you type, with Allow and Reject under your thumb.
- Applets no longer stop with "Unknown Mousse icon", and they draw the same icons as on the computer.
- On Android, read aloud keeps going when you leave the app or lock the phone, with pause and stop on the lock screen.
- On Android, voice chat keeps going when you leave the app or lock the phone, with a notification to mute or end it.
- On Android, a small pill can show voice chat over your other apps. Turn it on or off in Settings under Voice.
- When Android keeps the switch for that pill grey, Mousse now says how to turn it on and opens the right page.
- Voice chat ends by itself after 10 minutes with nothing said and no reply on its way.
- Pasting a pairing link, or tapping one in another app, now pairs the phone. The Pair button stays above the keyboard.
- Settings says your connections are end-to-end encrypted, and an info button explains what Direct QUIC means.
- Opening the app right after an update no longer leaves it waiting forever to connect.
- The phone reaches your computers through Mousse Plus again when they run an older Mousse build.
- Connection and speed shows when your phone uses a Mousse relay through your Mousse ID.
- Changing a thread's model or reasoning level from the phone works again, and a refused change says why.
- A computer on your Mousse ID that has not said its name shows as Windows PC or Mac, not as Windows x64.
- Choose your Mousse ID: a username and a picture, shown instead of your email. Change both in Settings.
- On the same Wi-Fi as your computer, the phone finds the direct local route again after you return to the app.
- Your phone can try another way through Mousse Plus when a network blocks the usual connection.
- A file you send keeps its connection until it is done, unless that connection is slow and a faster one is ready.
- Voice chat hears short replies like "yes" or "stop".
- Talking over a spoken reply always pauses it, and noise or one stray word lets it carry on.
- Voice chat says a short "One moment" while a slow reply is on its way.
- Voice chat reads a reply from its first sentence, with natural pauses, and bots answer in a spoken style.
- Archived threads show under Archived again with newer Mousse on your computer, not with the open ones.
- The Browser screen has one slim bar, a ⋮ menu, a tab grid, and a switch for control that stays yours until you tap it.
- In the Browser screen, a tap while the page is updating says so, and refused typing says why.
- Bot chats keep messages on screen during reconnects and show recent messages right away when reopened.
- Uploads show a moving ring while a file is prepared, then progress from the first part the computer gets.
- Animations such as the upload ring and Working… no longer stutter while a large file goes up.
- Quote the same words from two places and both stay, and your agent or bot now knows which place each came from.

- The phone moves to the cheapest working route, from local Wi-Fi to relay.
- Connection and speed lets you add, switch off, or remove routes and forget a computer.

- iPhones with an enrolled profile can now open Groups.
- A message on its way shows a small clock by its time instead of Sending…, and a failed one says Not sent with Retry.
- Signed in to Mousse ID, the phone now connects to your computers by itself once you choose Allow on each.
- Applets start by themselves just before you scroll to them, with no Run button to tap.
- Settings › Devices lists your account's computers this phone isn't connected to, with Connect.
- Connection settings show your own relay's address. Mousse's relays still only say Mousse relay.
- Flinging up a long thread no longer jumps back as older messages load, and the end of a fling stretches softly.
- Sign-in is now called Mousse ID, as on the desktop and in the dashboard. Plus is only the paid plan.
- The Browser screen can switch, open and close tabs on computers that share pages.
- Your Mousse ID email is scrambled and blurred until you tap its eye, and hides again when you leave.
- A message you send in a thread shows at once, with Thinking under it, not under the reply before.
- Closing a tab with unsaved changes asks Stay or Leave on the phone, and says when a tab didn’t close.
- A phone that may only view a computer’s threads sees its browser without Take control or page buttons.
- A message to a bot no longer stays on Sending… when the computer is slow to answer.
- Resume lets the agent go on from the page it asked you about; tabs where it waits for you are marked.
- A phone unlinked in the Mousse Plus dashboard signs out by itself, and Sign out always works.
- A reply's quote is one short line above your words. Tap it to go to that message, or see "Original not found".
- A computer you can't reach for a while says it may be offline or may have declined, with Stop trying.
- Connect to your Mousse Plus computers without pairing: tap Connect, then choose Allow on the computer.
- The Browser screen keeps the page still while you tap and type, types each letter once, and shows icons, not words.
- After signing in to create a Group, check its status from Home if the reply was interrupted.
- On supported phones, open Groups from the welcome screen and use your own server without signing in.
- A new thread opens at once with your message, and says Starting… or Creating worktree… while it gets ready.
- On supported phones, create a Group from the Groups tab even without a paired computer.
- On phones with Groups support, expand a Group in Chats to see channels and choose who can read them.
- Restart on a full-screen applet runs it again instead of stopping it with an error.
- Mousse Plus sign-in says when the browser sent back too many codes, and finishes on the Plus address it started on.
- Mousse ID sign-in is gone: sign in with Mousse Plus, or pair a computer with a code.
- Pair with IP takes the 12-character code the computer shows, like GRSW-XB1Z-218M.
- Report a problem from Settings or an error. You see the cleaned draft first, and it is sent anonymously.
- Pairing again with a computer that removed this phone now connects right away, without restarting the app.
- Sign in with Mousse Plus: the sign-in page opens in your browser and brings you back to the app when you approve.
- Settings shows your Mousse Plus account and plan, with Manage in dashboard and Sign out.
- A secret an agent asks for is a slim row in the chat now, and shrinks to one line once answered.
- Questions stay as cards in the chat; only a page that needs you goes in the chips above the message box.
- Coming back to the app gets the direct link back within 1.5 s, or stays on the relay and tries again later.
- A direct link stays up through short pauses, and closes cleanly 20 s after you leave the app, saving battery.
- Terminal tabs show when they are closing and disappear as soon as the computer confirms.
- Anything waiting on you leads the chips above the message box, one tap away.
- Your recent threads and bot chats show in Android's share sheet, so a share goes straight to one.
- When you remove a shared file before it's added, the other shared files get its room.
- Coming back to the app reconnects quickly, without the long wait before "Could not reach this computer".
- A bot's page has a Panels tab with its live browser and its files. Open page takes you to a page it needs you in.
- With a direct link up, the app stops searching for another path every few seconds, which saves battery.
- The thread browser has an address bar with back, forward and reload. Back goes back in the page while you have control.
- A pasted key or token shows in your sent message exactly as pasted, with no italics or strikethrough.
- You can answer an agent's request for a secret from your phone, once your computer has the newer Mousse.
- A steer shows at the end of the reply at once, not in the queue first, and steers sent one after another sit together.
- Tapping the quote in a reply jumps to the original quickly, even far back, with a button to go back.
- A bot's picture opens full size faster, in one go, once your computer has the newer Mousse.
- The thread browser shows the page sized for your phone, with a Wider page option.
- A usage limit shows one calm line saying when it is back, not a stack of red errors.
- The thread browser fills the screen, with pinch zoom, landscape and a fullscreen button.
- Turning your phone sideways keeps the screen you were on, full width, instead of showing the thread list beside it.
- Take control of the thread browser from your phone, and hand it back when done.
- With control of the thread browser, tap, hold and scroll its page, and answer its dialogs and dropdowns.
- Keep the thread browser in a small floating window (picture-in-picture) while you use other apps.
- Type into the thread browser's page from your phone, with passwords kept out of keyboard suggestions.
- Send videos and files up to about 2 GB to threads and bots, once Mousse on your computer is updated.
- The thread list shows "Waiting for your secret" while a secret request is still open.
- Share photos, videos, files, text or links from any app into a thread or bot chat.
- A key pasted in a chat gets a quiet hint to save it as a secret instead, or send it as is.
- The keyboard stays open after you press Send, so you can type the next message straight away.
- A message sent while a reply is just starting waits in the queue and joins it, instead of showing an error.
- Pictures and files from your computer load faster over a slow connection.
- Pictures in bot chats load as small copies, so they show sooner.
- Tapping a picture in a bot chat shows it right away, then the full picture loads faster, with a progress bar.
- A bot chat picture you opened before opens again instantly.
- Answers to approvals and questions keep trying quietly when your computer is busy or offline, and go through once.
- Pictures from a bot's files show sooner.
- When your computer is busy for a moment, the app waits quietly instead of showing an error.
- Pictures and files in bot chats open several times faster over a slow connection.
- Press and hold a link in a chat to copy, open or share it.
- Large photos sent from your computer now show as pictures in bot chats, not just their names.
- Photos you send to a bot go much faster, most of all over the relay.
- Photos and files go to a bot as they are, without the photo's location.
- Photos and files keep sending when you leave the app, with a Sending notification.
- A send cut off by a dropped connection goes on from where it stopped, not from the start.
- The camera on Android sends its own photo, at full quality.
- After an update, the app shows what changed since the version you used before.
- Settings lists what changed in every version.
- The phone tries again on its own to reach your computer directly while the app is open.
- Save as secret now works for a key you paste in a thread or a bot's chat.
- Try direct now has moved under Advanced in a computer's connection page.
- Your computers can see which app version this phone runs.
- When a bot asks for a key or a password, its chat shows the card to type it in. Before, it only said "Working…".
- You can change a bot's Work model from the phone again, and make a new bot with the models you pick.
- Going back from a bot's chat no longer ends in "Something went wrong in Mousse".
- Group info and Channel info look like they do on the computer, with the main actions together at the top.
- Declining a key a bot or agent asked for now reaches it at once. Before, leaving the chat too soon undid it.
- A card for a key no longer says the agent is waiting once it went on. You can still enter the key.
- A key you type stays out of screenshots and recordings until its box is gone. Before, it could show for a moment.
- The question of a review you started shows as your own message, not as one from an agent.
- A turn that ends while you read its earlier steps stays open. It folds once you go to the latest message.
- The chat no longer jumps to the end when your computer connects or after a long time away. You stay where you read.
- A Group channel stays open when you come back to the app, for example after allowing the microphone.
- A Group chat that missed many messages reads a few older pages to fill the gap, so earlier messages stay in view.
- After the phone changes hands, a Group channel drops a draft with the last person's dictated words, and its Retry.
- You can dictate into a message that already has text, as on the desktop. The words go where the cursor is.
- What you read in a thread no longer jumps when the line about a lost connection comes or goes.
- What you hand back from an applet goes straight into your message, with nothing to confirm first.
- In a bot's chat, the line about a lost connection sits below the bot's face, and what you read no longer jumps.
- After a turn, its "Context compacted" lines fold into the work behind "Worked for". One you start stays in view.
- An applet that arrives while you watch a thread now runs, instead of stopping at once with an error.
- Compacting a thread yourself no longer opens the turn before it again or adds to its "Worked for" time.
- A picture an agent shows in a thread now has its own shape as soon as you open the thread, with no grey bars around it.
- Your own bot's sheet in a Group now opens, and quickly. Names show when the computer your bot is on can be reached.
- `/compact` in a thread summarizes its context now, as on the computer. Before, it was sent as a message.
- A button in an applet at the end of a chat stays under your finger when the applet grows.
- A bot chat that opens on an applet no longer jumps right after it shows.
- Scroll up with your finger on an applet and the chat stays there. Before, the next words took you back to the end.
- A thread reference in the message box is now a chip with the thread's name, not plain text or a long link.
- Copy reference now also opens from chats on your other computers. Update Mousse on the computer too.

## 0.5.3 (2026-12-30)

- A thread's earlier answers stay in view when a finished task wakes it. Replies with pictures never fold away.

## 0.4.9-rc.2 (2026-12-13)

- The Usage tab checks each computer itself and groups limits by account, with each account shown once.
- Reminders on a bot's Now tab are short rows.
- Very long chat messages fold, with Show more to read the rest.
- Permission rows in a bot's settings show a short line, and the full text when you tap.
- Messages from your other bots fold behind one line in a bot chat, as on the computer.

## 0.4.9-rc.1 (2026-12-13)

- Each try at a direct connection to your computer shows its result in the speed log.

## 0.4.8 (2026-12-12)

- Pictures and videos you send show in the chat at once, with a ring that fills as they upload.
- A send that fails stays in place, with Retry and Delete.
- Files you sent or opened once open again without downloading.
- Settings, Storage shows how much room saved files take, with a Clear button.
- Bot chats show videos, GIFs, PDFs and sounds in place.
- Your own messages show bold, lists, code and links, and keep your line breaks.
- New bot has Close on every step and asks before throwing away your changes.
- Read aloud tries again when part of a reply fails, then skips it with no error.
- The mascot on the Bots tab is the same size as the other tab icons.

## 0.4.7 (2026-12-11)

- Make a new bot from the phone, step by step, with its computer and models.
- A bot chat stays on screen when the connection drops, and sends wait until it is back.
- A bot's running work shows as chips over the chat, and Stop is on its page.
- The checklist pill counts only open tasks, and finished ones fold under Done.
- A long new reply shows from its top.
- The Bots tab shows the Mousse mascot, which wiggles when you pick it.

## 0.4.6 (2026-12-11)

- Read a bot's reply aloud.
- Share secrets with a bot from the phone.
- Pick which computer handles speech, with the thread's computer as backup.
- Queue or Steer is in a thread's list of panels.
- Tapping a bot file downloads it with progress and opens it in its app.
- On the web, a bot file opens in a new tab so the chat stays put.
- Dictation and read aloud now run only on your computer, not on the phone.

## 0.4.5 (2026-12-10)

- Answer a bot's requests from the phone: folders, servers, memory exports, kept commands and held messages.
- A bot's About shows its instructions, command sandbox and file access.
- Choose Queue or Steer once in Settings, and the mic stays during a reply.
- Pictures a bot names in its files folder show in its chat.
- Stop on the phone only ends the reply you saw, never a newer one.
- An open thread carries on quietly when the connection switches to a direct one.
- A busy computer no longer shows an error in an open thread.
- A swipe opens the list of panels, not the last panel used.
- The Interrupt by voice setting explains itself in one short line.

## 0.4.4 (2026-12-10)

- Coming back to the app reconnects quietly instead of flashing an error.
- Dictation keeps listening through pauses and puts the cursor back in the text box.

## 0.4.3 (2026-12-10)

- Run quick actions from a thread's Actions panel, for this project and the whole computer.
- Send videos and any other file in a thread, each shown as a tile.
- A run paused by a usage limit says why, when it resets, and offers Try now and Cancel.
- Short messages show in one stack of pop-ups above the bottom bar or the text box.
- A computer reached through the relay can switch to a faster direct connection.
- Subagents show their provider's logo in the chat, the side rail and their notices.
- Archived threads you pick can be unarchived.
- Stop works on a reply started on another device.
- Voice chat marks its messages as spoken.
- An attached picture shows as a large preview.

## 0.4.3-rc.2 (2026-12-09)

- Quick chat starts a thread with no project on any online computer.
- A pull request link in a thread opens in its Pull request panel.
- Back from a panel goes to the list of panels, not the thread.
- Long threads open faster and load older messages as you scroll up.
- The chat follows new messages only while you are at the bottom.
- Dictation and voice chat use your computer's model without asking.

## 0.4.3-rc.1 (2026-12-09)

- Watch the agent's browser live in a thread's Browser panel.
- Dictation keeps the text in view and shows where the words will go.
- Light mode looks as polished as dark mode.
- Work steps and thoughts in a reply look like they do on the computer.
- Background work notes fold into the reply they belong to.
- A No project chip sets no project in one tap.
- Wide tables scroll, and their columns wrap at words.
- Sending a message takes you to the end of the chat.
- The live Thinking line shimmers, as on the computer.
- Bot faces move more, and a long press on a bot message offers reactions.
- A model you pick stays with the provider you picked it under.

## 0.4.2 (2026-12-09)

- Hidden threads and threads bots started are left out of the lists unless you choose to see them.
- The thread filter has Show (My threads, Bot threads, All) and a bot picker.

## 0.4.1 (2026-12-09)

- The app is about a third smaller.
- The connection works on phones that use 16 KB memory pages.
- Quick switches between apps no longer confuse the connection.
- Phones whose secure chip fails to make a key use the normal key store instead.

## 0.4.0 (2026-12-09)

- Pair with your computer without an account: on the same network, over Tailscale or through the relay.
- A new connection engine links the phone to your computer.
- The app has a new look that follows the computer app.
- Threads are saved on the phone, so they open quickly.

## 0.3.1 (2026-12-07)

- A bot's status shows as an icon beside its name.
- The checklist pill floats above the text box.
- A spinner shows while a picture loads in the image viewer.
- Action icons no longer cover the text of a bot's next message.

## 0.3.0 (2026-12-07)

- Use a thread's terminals from the phone.
- Attach from Camera, Photos or Files.
- Select several messages to copy or share, swipe to reply, and select text.
- Filter threads, change many at once, and swipe to archive.
- New threads start by picking a project.
- Open thread and bot links from messages.
- Run applets and save shared files in a bot chat.
- See a bot's models and usage left, and a Usage tab across computers.
- Dictate with the phone's own speech typing, and control read aloud from a bar.
- Zoom pictures with a pinch, a double tap or the Zoom button.
- An emoji picker, and @ mentions for files, skills and bots.
- React to bot messages.
- Bot chats open from a saved copy, so they show at once.
- The phone no longer redials a computer over and over.
- An empty Bots list says why.

## 0.2.1 (2026-12-07)

- Talk with a thread or bot hands-free with voice chat.
- Attach files and dictate in a bot chat.
- The bot chat header floats with no band behind it.

## 0.2.0 (2026-11-24)

- The first public release of Mousse for phones.
- See and reply to your computer's threads and bots from your phone.
- Bots show their faces, status, checklists and reminders.
