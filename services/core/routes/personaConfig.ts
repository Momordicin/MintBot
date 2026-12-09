// services/core/routes/personaConfig.ts — 人设一键配置的接口：查找角色、收集资料并生成新人设（SSE 推送进度与结果）
// 用法：core/index.ts 注册 personaConfigRoutes；POST /presets/:presetId/persona-config/lookup（事件 step / result）、POST /presets/:presetId/persona-config/generate { mainName, work, runId? }（事件 run / step / result / failed）
// 对应文件：services/core/roleConfig/lookup.ts / services/core/personaConfig/run.ts / services/core/personaConfig/sources.ts / services/core/personaConfig/store.ts / services/core/personaConfig/steps.ts / services/core/config/index.ts / shared/types/index.ts / shared/errorCodes.ts / services/core/routes/personaConfig.test.ts
import type { OutgoingHttpHeaders } from 'http'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { PersonaConfigFailedEvent, PersonaConfigRunEvent } from '../../../shared/types/index.js'
import { getMemoryConfig } from '../config/index.js'
import { getPresetById } from '../session/queries.js'
import { lookupRoleConfig } from '../roleConfig/lookup.js'
import { runPersonaConfig } from '../personaConfig/run.js'
import { NO_SOURCES_REASON } from '../personaConfig/sources.js'
import { PersonaConfigStepFailed } from '../personaConfig/steps.js'
import { createRun, openRun } from '../personaConfig/store.js'
import { ERROR_CODES, errorBody, invalidRequest } from '../../../shared/errorCodes.js'

function abortOnClose(reply: FastifyReply): AbortController {
  const abortController = new AbortController()
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) abortController.abort()
  })
  return abortController
}

async function streamSteps<T>(
  reply: FastifyReply,
  run: (signal: AbortSignal, send: (event: string, data: unknown) => void) => Promise<T>,
  abortController: AbortController = abortOnClose(reply)
): Promise<void> {

  const send = (event: string, data: unknown) => {
    if (reply.raw.writableEnded || reply.raw.destroyed) return
    reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  reply.hijack()
  reply.raw.writeHead(200, {
    ...(reply.getHeaders() as OutgoingHttpHeaders),
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  })
  reply.raw.flushHeaders()

  try {
    send('result', await run(abortController.signal, send))
  } catch (err) {
    if (!abortController.signal.aborted && !(err instanceof PersonaConfigStepFailed)) throw err
  } finally {
    if (!reply.raw.writableEnded) reply.raw.end()
  }
}

export async function personaConfigRoutes(fastify: FastifyInstance) {
  fastify.post<{ Params: { presetId: string } }>('/presets/:presetId/persona-config/lookup', async (request, reply) => {
    const preset = getPresetById(request.params.presetId)
    if (!preset) return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
    await streamSteps(reply, (signal, send) => lookupRoleConfig(preset, signal, (step, state) => send('step', { step, state })))
  })

  fastify.post<{ Params: { presetId: string }; Body: { mainName?: unknown; work?: unknown; runId?: unknown } }>('/presets/:presetId/persona-config/generate', async (request, reply) => {
    const { presetId } = request.params
    const preset = getPresetById(presetId)
    if (!preset) return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))

    const abortController = abortOnClose(reply)
    const limit = getMemoryConfig().contextBudget.systemPrompt
    const body = request.body ?? {}
    let runId: string
    let mainName: string
    let work: string
    if (body.runId !== undefined) {
      const saved = await openRun(presetId, body.runId)
      if (!saved) return reply.status(404).send(errorBody(ERROR_CODES.PERSONA_CONFIG_RUN_NOT_FOUND))
      runId = body.runId as string
      mainName = saved.mainName
      work = saved.work
    } else {
      mainName = typeof body.mainName === 'string' ? body.mainName.trim() : ''
      if (!mainName) return reply.status(400).send(invalidRequest('mainName is required'))
      if (body.work !== undefined && typeof body.work !== 'string') return reply.status(400).send(invalidRequest('work must be a string'))
      work = typeof body.work === 'string' ? body.work.trim() : ''
      runId = await createRun(presetId, { mainName, work })
    }
    if (abortController.signal.aborted) return reply

    await streamSteps(reply, async (signal, send) => {
      send('run', { runId, limit } satisfies PersonaConfigRunEvent)
      try {
        return await runPersonaConfig({ preset, runId, mainName, work, limit, signal, emit: event => send('step', event) })
      } catch (err) {
        if (err instanceof PersonaConfigStepFailed) send('failed', { step: err.step, reason: err.reason, runId, noSources: err.reason === NO_SOURCES_REASON } satisfies PersonaConfigFailedEvent)
        throw err
      }
    }, abortController)
  })
}
