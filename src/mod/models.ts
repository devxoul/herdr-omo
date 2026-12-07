// The model and thinking-level pickers: `/model <query>` and `/thinking <query>` in the composer list what omo offers
// in the command menu's place.
import type { Model, ThinkingLevel } from './rpc'

export type Picker = { kind: 'model' | 'thinking'; query: string }

export function pickerOf(typed: string): Picker | null {
  const [, kind, query] = /^\/(model|thinking)\s+(.*)$/.exec(typed) ?? []
  return kind ? { kind: kind as Picker['kind'], query: query! } : null
}

// Every word of the query, anywhere in `provider/id name`.
export function matchModels(models: Model[], query: string): Model[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return models.filter((m) => {
    const text = `${m.provider}/${m.id} ${m.name ?? ''}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

export function matchLevels(levels: ThinkingLevel[], query: string): ThinkingLevel[] {
  const typed = query.trim().toLowerCase()
  return levels.filter((l) => l.startsWith(typed))
}

// A model by `provider/id`, or by id alone when only one provider offers it.
export function findModel(models: Model[], ref: string): Model | undefined {
  const exact = models.find((m) => `${m.provider}/${m.id}` === ref)
  if (exact) return exact
  const byId = models.filter((m) => m.id === ref)
  return byId.length === 1 ? byId[0] : undefined
}
