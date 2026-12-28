#!/usr/bin/env node
// The joint bench's reports (mousse scripts/groups-bench, `joint`) as one Markdown summary for a CI job: each run with
// its result, then each scenario as passed, failed or not offered yet, and what was simulated. A scenario that is not
// offered yet is never counted as passed.
//
//   node scripts/joint-check/ci/summary.mjs <report.json>...   >> "$GITHUB_STEP_SUMMARY"
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const cell = (text) => String(text ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ')

/** One report as lines of Markdown, and its counts. */
export function summarize(report, name = report.run) {
  const scenarios = report.scenarios ?? []
  const count = (result) => scenarios.filter((one) => one.result === result).length
  const counts = { passed: count('passed'), failed: count('failed'), notOffered: count('not offered yet') }
  const lines = [
    `### Run ${cell(name)}: ${cell(report.result)}`,
    '',
    `Chosen: ${cell((report.chosen ?? []).join(', ') || 'none')}. Passed ${counts.passed}, failed ${counts.failed}, not offered yet ${counts.notOffered}.`,
  ]
  if (report.problem) lines.push('', `Problem: ${cell(report.problem)}`)
  if (scenarios.length) {
    lines.push('', '| Scenario | Result | Why |', '| --- | --- | --- |')
    for (const one of scenarios) lines.push(`| ${cell(one.name)} | ${cell(one.result)} | ${cell(one.missing?.join('; ') ?? one.problem ?? '')} |`)
  }
  const failedSteps = (report.steps ?? []).filter((step) => !step.ok)
  if (failedSteps.length) lines.push('', 'First failed step: ' + cell(`${failedSteps[0].name} [${failedSteps[0].seenBy}]: ${failedSteps[0].problem}`))
  if (report.consent) lines.push('', `Simulated confirmations on the desktop: ${report.consent.confirmed} Confirm, ${report.consent.cancelled} Cancel.`)
  const simulated = [...(report.simulated ?? []), ...(report.phoneConfirmation ? [report.phoneConfirmation] : [])]
  if (simulated.length) lines.push('', ...simulated.map((line) => `- ${cell(line)}`))
  if (report.cleanedUp !== true) lines.push('', `Not everything was taken down: ${cell(JSON.stringify(report.cleanedUp))}`)
  return { lines, counts, result: report.result }
}

/** Every report, and a last line that says whether the job may pass: only when every run passed. */
export function summary(reports) {
  const out = ['## Groups joint bench', '']
  const totals = { passed: 0, failed: 0, notOffered: 0 }
  let allPassed = reports.length > 0
  for (const { report, name } of reports) {
    const { lines, counts, result } = summarize(report, name)
    out.push(...lines, '')
    for (const key of Object.keys(totals)) totals[key] += counts[key]
    if (result !== 'passed') allPassed = false
  }
  if (!reports.length) out.push('No report was written: the bench did not get as far as a run.', '')
  out.push(`**Total: passed ${totals.passed}, failed ${totals.failed}, not offered yet ${totals.notOffered}. ${allPassed ? 'Every run passed.' : 'Not every run passed.'}**`)
  return { text: out.join('\n') + '\n', allPassed, totals }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const reports = process.argv.slice(2).map((file) => ({ name: file.split(/[\\/]/).at(-2), report: JSON.parse(readFileSync(file, 'utf8')) }))
  process.stdout.write(summary(reports).text)
}
