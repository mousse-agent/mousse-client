// Settings › Account: the Mousse ID, its email (hidden until its eye is tapped), the plan, and Sign out.
import { useState } from 'react'
import { plusLinked, type PlusStatus } from '../../net/engine/contract'
import { isHostedPlus, PLUS_DASHBOARD_URL } from '../../plus/plusAddress'
import { plusErrorText } from '../../plus/plusApi'
import { HiddenEmail } from '../components/HiddenEmail'
import { ChevronRight, ExternalLink, Globe, LogOut, Mail, Monitor, Star } from '../components/icons'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { Button, MousseLogo, Spinner } from '../components/primitives'
import { useConnection } from '../hooks/connection'
import { usePlus } from '../hooks/plus'
import { useRouter } from '../state/router'
import { openLink } from '../timeline/actions'
import { showToast } from '../toast/toastStore'
import { Group, Row, SettingsPage, Tile } from './parts'
import '../theme/plus.css'

const endsOn = (status: Pick<PlusStatus, 'periodEndsAt'>, locale?: string): string | undefined =>
  status.periodEndsAt ? new Date(status.periodEndsAt * 1000).toLocaleDateString(locale, { day: 'numeric', month: 'short' }) : undefined

/** A Plus plan in a few words, with its date when it has one (`Active · renews 1 Jan`). */
export function plusPlanText(status: Pick<PlusStatus, 'plan' | 'periodEndsAt'>, locale?: string): string | undefined {
  const date = endsOn(status, locale)
  switch (status.plan) {
    case 'active': return date ? `Active · renews ${date}` : 'Active'
    case 'past_due': return 'Payment due'
    case 'cancelled': return date ? `Cancelled · ends ${date}` : 'Cancelled'
    case 'none': return 'Free'
    default: return undefined
  }
}

/** The line under the account's name on its card: what comes next with the plan. */
function planLine(status: PlusStatus): string {
  const date = endsOn(status)
  if (status.plan === 'active' && date) return `Renews ${date}`
  if (status.plan === 'cancelled' && date) return `Ends ${date}`
  if (status.plan === 'past_due') return 'Payment due'
  return status.plan === 'none' ? 'Free' : 'Signed in'
}

/** The account at the top of Settings, never with its email; or, not signed in, that nothing needs an account. */
export function AccountCard({ status }: { status: PlusStatus }) {
  const plus = usePlus()
  const router = useRouter()
  if (!plusLinked(status)) {
    return (
      <section className="s-glass" aria-label="Account">
        <div className="s-glass__main">
          <MousseLogo size={40} />
          <span className="s-glass__text">
            <span className="s-glass__name">Mousse</span>
            <span className="s-glass__line">No account needed</span>
          </span>
          <Button aria-label="Sign in with Mousse ID" onClick={() => router.push({ name: 'plusSignIn' })}>Sign in</Button>
        </div>
      </section>
    )
  }
  const { profile } = plus
  const paid = status.plan === 'active' || status.plan === 'cancelled' || status.plan === 'past_due'
  return (
    <section className="s-glass" aria-label="Account">
      <button type="button" className="s-glass__main" onClick={() => router.push({ name: 'settings', page: 'account' })} data-testid="account-card">
        {profile ? <ProfileAvatar profile={profile} size={42} /> : <MousseLogo size={40} />}
        <span className="s-glass__text">
          <span className="s-glass__name"><span>{profile?.username ?? 'Mousse ID'}</span></span>
          <span className="s-glass__line">{profile && !profile.username ? 'Choose your Mousse ID' : planLine(status)}</span>
        </span>
        {paid && <span className="s-pill" data-tone={status.plan === 'past_due' ? 'warning' : undefined}>Plus</span>}
        <ChevronRight size={17} className="s-glass__arrow" aria-hidden="true" />
      </button>
    </section>
  )
}

export function AccountPage() {
  const plus = usePlus()
  const connection = useConnection()
  const router = useRouter()
  const [signingOut, setSigningOut] = useState(false)
  const status = plus.api ? plus.status ?? undefined : undefined
  const linked = !!status && plusLinked(status)
  // Null where this engine has no profiles yet: the page shows the account without one.
  const profile = linked ? plus.profile ?? undefined : undefined
  const plan = linked ? plusPlanText(status) : undefined

  async function signOut() {
    if (!plus.api || !status || signingOut) return
    setSigningOut(true)
    try {
      // The account shown: if a returned code switched Plus URLs meanwhile, this fails instead of signing out another.
      await plus.api.unlink(status.url)
    } catch (cause) {
      showToast({ key: 'plus-sign-out', tone: 'error', message: `Couldn’t sign out: ${plusErrorText(cause)}` })
      setSigningOut(false)
      return
    }
    await plus.refresh()
    setSigningOut(false)
    router.reset()
  }

  if (!linked) {
    return (
      <SettingsPage title="Account">
        {status && <AccountCard status={status} />}
      </SettingsPage>
    )
  }
  return (
    <SettingsPage title="Account">
      <Group label="Account" testId="plus-account">
        {profile && (
          <Row
            lead={<ProfileAvatar profile={profile} size={28} />}
            name={profile.username ?? 'Choose your Mousse ID'}
            value={profile.username ? 'ID and picture' : undefined}
            testId="plus-profile"
            onClick={() => router.push({ name: 'profile', ...(profile.username ? {} : { choose: true }) })}
          />
        )}
        {status.linkedAccount && <Row lead={<Tile icon={Mail} hue={5} />} name="Email" value={<HiddenEmail email={status.linkedAccount} />} />}
        {plan && <Row lead={<Tile icon={Star} hue={1} />} name="Plan" value={plan} testId="plus-plan" />}
        {connection.accounts && <Row lead={<Tile icon={Monitor} hue={2} />} name="Your computers" testId="plus-computers" onClick={() => router.push({ name: 'computers' })} />}
        {/* The account shown is on the Plus it was linked through, not the address kept for the next sign-in. */}
        {isHostedPlus(status.url) && (
          <Row lead={<Tile icon={Globe} hue={3} />} name="Manage in dashboard" arrow={<ExternalLink size={16} className="s-row__arrow" aria-hidden="true" />} onClick={() => void openLink(PLUS_DASHBOARD_URL)} />
        )}
      </Group>
      <Group label="Sign out">
        <Row lead={<Tile icon={LogOut} hue={6} />} name="Sign out" tone="danger" arrow={signingOut ? <Spinner size={16} label="Signing out" /> : null} onClick={() => void signOut()} />
      </Group>
    </SettingsPage>
  )
}
