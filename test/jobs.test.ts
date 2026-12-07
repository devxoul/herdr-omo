import { describe, expect, test } from 'bun:test'

import { jobLine, JobWidgets } from '../src/mod/jobs'
import type { Job, JobView } from '../src/mod/jobs'

const job = (id: string, state: Job['state'], view: Partial<JobView> = {}): Job & { view: JobView } => ({
  id,
  kind: 'bash',
  state,
  updatedAtMs: 0,
  view: { title: id, blocks: [], ...view },
})

describe('JobWidgets', () => {
  test('shows the newest three of the jobs and counts the rest', () => {
    const widgets = new JobWidgets()
    widgets.update({ v: 1, jobs: ['a', 'b', 'c', 'd'].map((id) => job(id, 'live')) }, 0)
    const shown = widgets.shown(0)!
    expect(shown.jobs.map((j) => j.id)).toEqual(['d', 'c', 'b'])
    expect(shown.more).toBe(1)
  })

  test('keeps a job that finishes for ten seconds, but not one already done when first seen', () => {
    const widgets = new JobWidgets()
    widgets.update({ v: 1, jobs: [job('old', 'done'), job('new', 'live')] }, 0)
    widgets.update({ v: 1, jobs: [job('old', 'done'), job('new', 'done')] }, 1_000)

    expect(widgets.shown(5_000)?.jobs.map((j) => j.id)).toEqual(['new'])
    expect(widgets.expiry(5_000)).toBe(11_000)
    expect(widgets.shown(11_000)).toBeNull()
  })

  test('shows nothing while every job is skipped', () => {
    const widgets = new JobWidgets()
    widgets.update({ v: 1, jobs: [{ id: 'a', kind: 'task', state: 'skipped', updatedAtMs: 0 }] }, 0)
    expect(widgets.shown(0)).toBeNull()
  })
})

describe('jobLine', () => {
  test('draws a meter with its count and the headline', () => {
    const line = jobLine(
      job('bash_3', 'live', {
        title: 'Blender\nrender',
        headline: { text: '120', label: 'rendered', trend: { text: '+4', tone: 'success' } },
        blocks: [{ kind: 'meter', label: 'frames', value: 0.48, text: '120 / 250' }],
      }),
    )
    expect(line.title).toBe('Blender render')
    expect(line.label).toBe('frames')
    expect(line.chart.map((s) => s.text).join('')).toBe('[█████░░░░░] 120 / 250')
    expect(line.metrics).toEqual([
      { text: 'rendered ', token: 'muted' },
      { text: '120' },
      { text: ' +4', token: 'success' },
    ])
  })

  test('draws the last values of a spark', () => {
    const spark = { kind: 'spark' as const, label: 'fps', values: [0, 5, 10], min: 0, max: 10, last: '10' }
    const line = jobLine(job('bash_1', 'done', { blocks: [spark] }))
    expect(line.id.token).toBe('success')
    expect(line.chart).toEqual([{ text: '▁▅█', token: 'muted' }])
    expect(line.metrics).toEqual([{ text: '10' }])
  })

  test('says how much output a pending job has read', () => {
    expect(jobLine(job('bash_2', 'pending', { lines: 1 })).metrics).toEqual([
      { text: 'reading output · 1 line', token: 'muted' },
    ])
  })
})
