import { useEffect, useRef, useState } from 'react'
import { browserPictureTools } from '../../plus/avatarImage'
import { Button } from '../components/primitives'
import { nativePhotoSources, photoCancelled, pickPhotos } from '../lib/nativePhotos'
import { showToast } from '../toast/toastStore'
import { useOwnChoice, type PeopleOfGroup } from './groupPictures'
import { choose, lookAtMain, useMain, type OwnGroupPicture } from './ownPicture'
import { codeOf } from './problems'

/** What a Group takes: a still WebP with sides of the same length. */
const SIDE = 256
const QUALITY = 0.8

const UNREADABLE = 'That file can’t be read as a picture. Choose a PNG, JPEG or WebP.'
/** Why somebody's picture stays as it was. */
const REFUSED: Record<string, string> = {
  invalid_request: UNREADABLE,
  limit: 'That picture is too large for this Group. Choose another one.',
  unreachable: 'Mousse ID can’t be reached. Try again in a moment.',
}
const NOT_CHANGED = 'Your picture could not be changed. Try again.'

/** Safari's canvas can't: it hands back a PNG. */
let writes: boolean | undefined
function writesWebp() {
  if (writes === undefined) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    writes = !!canvas.toDataURL('image/webp')?.startsWith('data:image/webp')
  }
  return writes
}

/** The middle square of a photo as WebP in base64. Throws when the file is no picture. */
async function squarePhoto(file: Blob): Promise<string> {
  const photo = await browserPictureTools.decode(file)
  try {
    const cut = Math.min(photo.width, photo.height), side = Math.min(cut, SIDE)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = side
    const context = canvas.getContext('2d')!
    context.imageSmoothingQuality = 'high'
    context.drawImage(photo as ImageBitmap, (photo.width - cut) / 2, (photo.height - cut) / 2, cut, cut, 0, 0, side, side)
    return canvas.toDataURL('image/webp', QUALITY).split(',')[1]!
  } finally {
    photo.close?.()
  }
}

/** What this person can do with their picture in one Group, on their own card and nowhere else. `changed`: the Group has it. */
export function OwnPicture({ group, changed }: { group: PeopleOfGroup; changed(): void }) {
  const { groupId, myMemberId, members } = group, me = members.find(member => member.memberId === myMemberId)!
  const main = useMain(), own = useOwnChoice(group)
  const [problem, setProblem] = useState<string>()
  const file = useRef<HTMLInputElement>(null), body = useRef<HTMLDivElement>(null), open = useRef(false)
  useEffect(() => {
    open.current = true
    void lookAtMain()
    return () => { open.current = false }
  }, [])

  const has = own ? own.url !== undefined : me.picture !== undefined
  // Until it can be told whose picture it follows, it is not said to be another one.
  const isMain = own ? own.main : me.follows !== undefined && (!main || me.follows === main.mark)
  const back = !has || isMain || main === undefined ? undefined : main?.picture ? 'main' : 'none'
  async function change(picture: OwnGroupPicture | Blob) {
    setProblem(undefined)
    let why = UNREADABLE
    try {
      const made = picture instanceof Blob ? { data: await squarePhoto(picture) } : picture
      why = NOT_CHANGED
      await choose(groupId, made)
      changed()
    } catch (reason) {
      const said = REFUSED[codeOf(reason)] ?? why
      if (open.current) setProblem(said)
      else showToast({ key: 'group-picture', tone: 'error', message: said })
    }
  }
  function pick() {
    if (!nativePhotoSources().library) return file.current!.click()
    pickPhotos(1).then(([photo]) => { if (photo) void change(photo) }, reason => { if (!photoCancelled(reason)) setProblem(UNREADABLE) })
  }
  return (
    <div ref={body} className="mg-own-picture" tabIndex={-1}>
      {writesWebp() && (
        <>
          <input ref={file} type="file" accept="image/*" hidden onChange={({ currentTarget }) => {
            const [photo] = currentTarget.files ?? []
            // The same file can be chosen again.
            currentTarget.value = ''
            if (photo) void change(photo)
          }} />
          <Button onClick={pick}>{has ? 'Another picture for this Group' : 'Add a picture for this Group'}</Button>
        </>
      )}
      {/* The button that was pressed goes. */}
      {back && <Button onClick={() => { body.current?.focus(); void change(back) }}>{back === 'main' ? 'Back to my main picture' : 'Remove picture'}</Button>}
      {problem && <p role="alert">{problem}</p>}
    </div>
  )
}
