// The Mousse ID picture: the profile's avatar, or the username's first letter on the accent when there is none.
import type { PlusProfile } from '../../net/engine/contract'
import { MousseLogo } from './primitives'

export function ProfileAvatar({ profile, size = 32 }: { profile?: Pick<PlusProfile, 'username' | 'avatarUrl'> | null; size?: number }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.45) }
  if (profile?.avatarUrl) {
    return <img className="m-avatar" src={profile.avatarUrl} alt="" style={style} draggable={false} />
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
