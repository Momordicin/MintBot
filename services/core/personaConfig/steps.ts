// services/core/personaConfig/steps.ts — 人设一键配置各步的执行外壳：发 start / done / failed 事件，失败时写日志并抛出带步骤名和原因的错误
// 用法：personaConfig/run.ts 调 runStep(step, signal, emit, run, extra?)；各步内部抛 PersonaConfigStepError(reason, raw?)，runStep 转成 PersonaConfigStepFailed(step, reason)，由 routes/personaConfig.ts 转成 failed 事件
// 对应文件：services/core/personaConfig/run.ts / services/core/routes/personaConfig.ts / services/core/personaConfig/sources.ts / services/core/personaConfig/archive.ts / services/core/personaConfig/generate.ts / shared/types/index.ts
import type { PersonaConfigStep, PersonaConfigStepEvent } from '../../../shared/types/index.js'

export const BAD_FORMAT_REASON = '模型返回的内容不是要求的格式'

export class PersonaConfigStepError extends Error {
  constructor(readonly reason: string, readonly raw?: string) {
    super(reason)
  }
}

export class PersonaConfigStepFailed extends Error {
  constructor(readonly step: PersonaConfigStep, readonly reason: string) {
    super(reason)
  }
}

export type EmitStep = (event: PersonaConfigStepEvent) => void

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function runStep<T>(
  step: PersonaConfigStep,
  signal: AbortSignal,
  emit: EmitStep,
  run: () => Promise<T>,
  extra?: { start?: Partial<PersonaConfigStepEvent>; done?: (value: T) => Partial<PersonaConfigStepEvent> }
): Promise<T> {
  emit({ step, state: 'start', ...extra?.start })
  let value: T
  try {
    value = await run()
  } catch (err) {
    if (signal.aborted) throw err
    const reason = err instanceof PersonaConfigStepError ? err.reason : messageOf(err)
    const raw = err instanceof PersonaConfigStepError ? err.raw : undefined
    console.error(`[PersonaConfig] ${step} 失败：${reason}${raw !== undefined ? `；模型原始回复：${raw}` : ''}`)
    emit({ step, state: 'failed' })
    throw new PersonaConfigStepFailed(step, reason)
  }
  emit({ step, state: 'done', ...extra?.done?.(value) })
  return value
}
