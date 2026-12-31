import { deepseek } from './deepseek.ts'
import { kimi } from './kimi.ts'
import { opencode } from './opencode.ts'
import { openai } from './openai.ts'
import { newapi } from './newapi.ts'
import { openrouter } from './openrouter.ts'
import { siliconflow } from './siliconflow.ts'
import { minimax } from './minimax.ts'
import { stepfun } from './stepfun.ts'
import { mimo } from './mimo.ts'
import { sub2api } from './sub2api.ts'
import type { UsageSource } from './types.ts'
import { volcengine } from './volcengine.ts'
import { zai } from './zai.ts'

/** Every data source shipped in v1, in the order the settings page lists them. */
export const ALL_SOURCES: readonly UsageSource[] = [
  deepseek, zai, kimi, opencode, sub2api, newapi, openai, volcengine, openrouter,
  siliconflow, minimax, stepfun, mimo,
]

export function findSource(id: string): UsageSource | undefined {
  return ALL_SOURCES.find(source => source.id === id)
}

export { deepseek, kimi, minimax, mimo, newapi, opencode, openai, openrouter, siliconflow, stepfun, sub2api, volcengine, zai }
export type { UsageSource }
export { SourceError } from './types.ts'
export type { RequestInput, SourceFailureKind, UsageRequest } from './types.ts'
