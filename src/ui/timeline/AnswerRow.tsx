// An older answer of a turn that wake-ups made say several (Timeline.tsx): one row with its title and small previews of
// the pictures, applets and files it shows. A tap shows the whole answer in its place.
import { HugeiconsIcon } from '@hugeicons/react'
import type { ChatItem } from '../../connection/types'
import { ChevronRight, LayoutGrid } from '../components/icons'
import { answerTitle, replyPictures } from './format'
import { fileIconOf } from './ReplyFiles'
import { hasPreview, PicturePreview } from './ReplyImages'
import { localImagePath } from './replyImageSources'
import './answerRow.css'

/** How many pictures a row shows, and how many applets and files it names; more are counted. */
const PICTURES_MAX = 4
const NAMED_MAX = 2

/** `said`: the replies the row stands for, its answer last. `end`: that the answer was cut off, in words. `name`: which answer of the turn it is. */
export function AnswerRow({ name, said, end, onOpen }: { name: string; said: readonly ChatItem[]; end?: string; onOpen: () => void }) {
  const title = answerTitle(said.at(-1)!)
  const pictures = said.flatMap((item) => replyPictures(item).map(({ src }) => ({ messageId: item.id, src, size: item.pictures?.[localImagePath(src) ?? src] }))).filter(({ src, size }) => hasPreview(src, size))
  const named = said.flatMap((item) => [
    ...(item.parts ?? []).flatMap((part) => (part.type === 'applet' ? [{ id: part.applet.revisionId, name: part.applet.title, icon: <LayoutGrid size={15} /> }] : [])),
    ...(item.handedFiles ?? []).map((file) => ({ id: file.id, name: file.name, icon: <HugeiconsIcon icon={fileIconOf(file)} size={15} strokeWidth={1.5} aria-hidden className="mousse-icon" /> })),
  ]).filter(({ name }) => name !== title)
  return (
    <button type="button" className="m-tl-older" data-testid="older-answer" data-answer={name} aria-expanded={false} onClick={onOpen}>
      <span className="m-tl-older__body">
        <span className="m-tl-older__title">{title}</span>
        {end && <span className="m-tl-older__end">{end}</span>}
        {pictures.length > 0 && (
          <span className="m-tl-older__pictures">
            {pictures.slice(0, PICTURES_MAX).map(({ messageId, src, size }, index) => <PicturePreview key={index} messageId={messageId} src={src} size={size} />)}
            {pictures.length > PICTURES_MAX && <span className="m-tl-older__more">+{pictures.length - PICTURES_MAX}</span>}
          </span>
        )}
        {named.length > 0 && (
          <span className="m-tl-older__named">
            {named.slice(0, NAMED_MAX).map(({ id, name, icon }) => <span key={id} className="m-tl-older__name">{icon}<span>{name}</span></span>)}
            {named.length > NAMED_MAX && <span className="m-tl-older__more">+{named.length - NAMED_MAX}</span>}
          </span>
        )}
      </span>
      <ChevronRight size={15} />
    </button>
  )
}
