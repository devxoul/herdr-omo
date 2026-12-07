// Live views of the session's long background jobs, from the `job_widget_state` extension event (rpc.md "Job widgets",
// senpi job-widgets view-types.ts). The tab shows them as omo's TUI does (job-widgets tui-widget.ts): one line per job,
// newest first, at most three plus "+N more", while some job is live or pending or a finished one still lingers.

export type JobTone = 'success' | 'error' | 'warning' | 'pending' | 'info' | 'muted' | 'neutral'
export type JobBlock =
  | { kind: 'spark'; label: string; values: number[]; min: number; max: number; last: string }
  | { kind: 'meter'; label: string; value: number; text: string }
  | { kind: 'bars' | 'stat' | 'grid' | 'text' }
export interface JobView {
  title: string
  headline?: { text: string; label?: string; trend?: { text: string; tone: JobTone } }
  stage?: string
  blocks: JobBlock[]
  lines?: number
}
export interface Job {
  id: string
  kind: 'bash' | 'task'
  state: 'pending' | 'live' | 'done' | 'skipped' | 'fallback'
  view?: JobView
  updatedAtMs: number
}
export interface JobState {
  v: number
  jobs: Job[]
}

// A piece of a job's line and the omo theme color it takes; none is the text color.
export type Segment = { text: string; token?: 'accent' | 'success' | 'error' | 'muted' }
export type JobLine = { id: Segment; title: string; label?: string; chart: Segment[]; metrics: Segment[] }

const MAX_LINES = 3
const DONE_LINGER_MS = 10_000
const SPARK = '▁▂▃▄▅▆▇█'
const SPARK_COLUMNS = 12
const METER_CELLS = 10

export class JobWidgets {
  jobs: Job[] = []
  // When each finished job was first seen done; the jobs already done in the first state have long expired.
  doneSince = new Map<string, number>()
  seen = false

  update(state: JobState, now: number) {
    this.jobs = state.jobs
    const doneAt = this.seen ? now : Number.NEGATIVE_INFINITY
    this.seen = true
    const present = new Set(state.jobs.map((job) => job.id))
    for (const job of state.jobs)
      if (job.state !== 'done') this.doneSince.delete(job.id)
      else if (!this.doneSince.has(job.id)) this.doneSince.set(job.id, doneAt)
    for (const id of this.doneSince.keys()) if (!present.has(id)) this.doneSince.delete(id)
  }

  shown(now: number): { jobs: Job[]; more: number } | null {
    const shown = [...this.jobs]
      .reverse()
      .filter((job) => job.state !== 'skipped' && job.view)
      .filter((job) => job.state !== 'done' || now - (this.doneSince.get(job.id) ?? -Infinity) < DONE_LINGER_MS)
    if (!shown.some((job) => job.state === 'live' || job.state === 'pending' || job.state === 'done')) return null
    return { jobs: shown.slice(0, MAX_LINES), more: Math.max(0, shown.length - MAX_LINES) }
  }

  // When the next lingering job goes, so the tab redraws then without being sent anything.
  expiry(now: number): number | null {
    const ends = [...this.doneSince.values()].map((since) => since + DONE_LINGER_MS).filter((end) => end > now)
    return ends.length ? Math.min(...ends) : null
  }
}

export function jobLine(job: Job & { view: JobView }): JobLine {
  const view = job.view
  const id: Segment = {
    text: job.id,
    token: job.state === 'live' ? 'accent' : job.state === 'done' ? 'success' : 'muted',
  }
  const line = { id, title: oneLine(view.title) }
  if (job.state === 'pending') {
    const lines = view.lines ?? 0
    return {
      ...line,
      chart: [],
      metrics: [{ text: `reading output · ${lines} ${lines === 1 ? 'line' : 'lines'}`, token: 'muted' }],
    }
  }
  if (job.state === 'fallback')
    return { ...line, chart: [], metrics: view.stage ? [{ text: oneLine(view.stage), token: 'muted' }] : [] }
  const primary = view.blocks[0]
  const chartToken = job.state === 'done' ? 'muted' : 'accent'
  if (primary?.kind === 'spark' && primary.values.length > 0)
    return {
      ...line,
      label: oneLine(primary.label),
      chart: [{ text: sparkGlyphs(primary.values, primary.min, primary.max), token: chartToken }],
      metrics: metrics(view, primary.last),
    }
  if (primary?.kind === 'meter') {
    const filled = Math.round(Math.min(1, Math.max(0, primary.value)) * METER_CELLS)
    return {
      ...line,
      label: oneLine(primary.label),
      chart: [
        { text: '[', token: 'muted' },
        { text: '█'.repeat(filled), token: chartToken },
        { text: '░'.repeat(METER_CELLS - filled), token: 'muted' },
        { text: ']', token: 'muted' },
        { text: ` ${oneLine(primary.text)}` },
      ],
      metrics: metrics(view),
    }
  }
  return { ...line, chart: [], metrics: metrics(view) }
}

function metrics(view: JobView, extra?: string): Segment[] {
  const segments: Segment[] = []
  const headline = view.headline
  if (headline) {
    if (headline.label) segments.push({ text: `${oneLine(headline.label)} `, token: 'muted' })
    segments.push({ text: oneLine(headline.text) })
    if (headline.trend) segments.push({ text: ` ${headline.trend.text}`, token: trendToken(headline.trend.tone) })
  }
  if (extra) {
    if (segments.length) segments.push({ text: ' · ', token: 'muted' })
    segments.push({ text: extra })
  }
  return segments
}

function sparkGlyphs(values: number[], min: number, max: number): string {
  const span = max - min
  const top = SPARK.length - 1
  return values
    .slice(-SPARK_COLUMNS)
    .map((value) => {
      const level = span > 0 ? Math.round(((value - min) / span) * top) : Math.ceil(top / 2)
      return SPARK[Math.min(top, Math.max(0, level))]
    })
    .join('')
}

function trendToken(tone: JobTone): Segment['token'] {
  return tone === 'success' ? 'success' : tone === 'error' ? 'error' : 'muted'
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}
