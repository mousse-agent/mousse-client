// The Mousse ID picture: the profile's avatar, or the username's first letter on the accent when there is none.
// A picture URL is loaded only from the signed-in Plus address (`pictureUrl`); a local preview of a picked photo (a
// `blob:` URL the app made) is the one other picture it shows.
import type { PlusProfile } from '../../net/engine/contract'
import { pictureUrl } from '../../plus/profile'
import { usePlus } from '../hooks/plus'
import { HiddenEmail } from './HiddenEmail'
import { MousseLogo } from './primitives'

export interface ProfileAvatarProps {
  profile?: Pick<PlusProfile, 'username' | 'avatarUrl'> | null
  size?: number
  /** The Plus address whose pictures may load; the signed-in one by default. */
  plusUrl?: string
  /** A picked photo's local preview (`blob:`), shown instead of the profile's picture. */
  preview?: string
}

export function ProfileAvatar({ profile, size = 32, plusUrl, preview }: ProfileAvatarProps) {
  const plus = usePlus()
  const style = { width: size, height: size, fontSize: Math.round(size * 0.45) }
  const src = preview?.startsWith('blob:') ? preview : pictureUrl(profile?.avatarUrl, plusUrl ?? plus.status?.url ?? undefined)
  if (src) {
    return <img className="m-avatar" src={src} alt="" style={style} draggable={false} />
  }
  const letter = profile?.username?.[0]?.toUpperCase()
  if (letter) return <span className="m-avatar m-avatar--letter" style={style} aria-hidden="true">{letter}</span>
  return <span className="m-avatar m-avatar--none" style={style} aria-hidden="true"><MousseLogo size={Math.round(size * 0.7)} /></span>
}

/** The account as the phone shows it outside Settings: its picture and Mousse ID, never the email. */
export function AccountBadge({ profile }: { profile?: PlusProfile | null }) {
  if (!profile?.username) return null
  return (
    <span className="m-account-badge" data-testid="account-badge">
      <ProfileAvatar profile={profile} size={24} />
      <span className="m-account-badge__name">{profile.username}</span>
    </span>
  )
}

/**
 * The account over Your computers: its picture and Mousse ID once it has one; until then (no profile, as from a Plus
 * with no profiles yet, or no Mousse ID chosen) the email, scrambled and blurred until its eye is tapped.
 */
export function AccountLine({ profile, email }: { profile?: PlusProfile | null; email?: string }) {
  if (profile?.username) return <AccountBadge profile={profile} />
  return email ? <HiddenEmail email={email} /> : null
}
