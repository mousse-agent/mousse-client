/** Only one video or sound plays at a time: one that starts pauses every other one on the page. */
export function pauseOtherMedia(playing: HTMLMediaElement): void {
  for (const media of document.querySelectorAll<HTMLMediaElement>('video, audio')) {
    if (media !== playing && !media.paused) media.pause()
  }
}
