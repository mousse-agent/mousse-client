// The Mousse ID account as the phone shows it: its email is never shown in the clear.

/**
 * The account email as Settings › Account shows it until the eye is tapped: the first letters of the name and of the
 * domain, the rest dots, and the ending kept (`alex.morgan@gmail.com` → `al•••@g•••.com`).
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@')
  const local = at < 0 ? email : email.slice(0, at)
  const head = (text: string, keep: number) => `${Array.from(text).slice(0, keep).join('')}•••`
  const name = head(local, local.length > 3 ? 2 : 1)
  if (at < 0) return name
  const labels = email.slice(at + 1).split('.')
  const ending = labels.length > 1 ? `.${labels[labels.length - 1]}` : ''
  return `${name}@${head(labels[0], 1)}${ending}`
}
