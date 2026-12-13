import { formatReleaseDate, type ChangelogRelease } from '../lib/changelog'
import './changelog.css'

/**
 * Versions newest first, each with its date and one line per change. Used by "What's new" and the Changelog screen.
 * `limit` keeps the first lines of each version (its highlights) and says how many more there are.
 */
export function ChangelogList({ releases, limit }: { releases: readonly ChangelogRelease[]; limit?: number }) {
  return (
    <div className="m-changelog">
      {releases.map((release) => {
        const date = formatReleaseDate(release.date)
        const items = limit === undefined ? release.items : release.items.slice(0, limit)
        const more = release.items.length - items.length
        return (
          <section key={release.version} className="m-changelog__release" aria-label={`Mousse ${release.version}`}>
            <h3>
              <span className="m-changelog__version">{release.version}</span>
              {date && <span className="m-changelog__date">{date}</span>}
            </h3>
            <ul>
              {items.map((item, index) => <li key={index}>{item}</li>)}
            </ul>
            {more > 0 && <p className="m-changelog__more">{more === 1 ? '1 more change' : `${more} more changes`}</p>}
          </section>
        )
      })}
    </div>
  )
}
