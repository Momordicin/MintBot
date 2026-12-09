// services/core/routes/presets.ts — 预设（角色人设档案）的增删改、切换与壁纸上传路由
// 用法：core/index.ts 里 fastify.register(presetRoutes)，并取其导出的 WALLPAPER_DIR 作 /wallpapers/ 静态目录；GET /presets、GET /presets/:presetId/model-keys、POST /presets、POST /switch-preset、POST /presets/:presetId/wallpaper、PATCH /presets/:presetId、DELETE /presets/:presetId、GET /presets/:presetId/persona-versions、POST /presets/:presetId/persona-versions/:versionId/restore、DELETE /presets/:presetId/persona-versions/:versionId；广播 preset-pet-display-changed；切换、壁纸、PATCH、DELETE /presets/:presetId、恢复历史版本的响应为 buildStatePayload() 的状态载荷
// 对应文件：src/settings/CharacterPanel.tsx（调用方）/ src/settings/usePersonaHistory.ts（调用方）/ src/overlay/OverlayApp.tsx（消费 preset-pet-display-changed）/ services/core/session/queries.ts / services/core/session/index.ts / services/core/session/displayConfig.ts / services/core/personaConfig/store.ts / services/core/state.ts / services/core/providers/envCredentials.ts / services/core/config/keySummary.ts / services/core/routes/presets.test.ts / services/core/routes/wallpaperGuard.test.ts / shared/errorCodes.ts
import type { FastifyInstance } from 'fastify'
import path from 'path'
import os from 'os'
import fs from 'fs'
import crypto from 'crypto'
import * as dotenv from 'dotenv'
import { getAllPresets, getPresetById, createPreset, updatePresetWallpaper, updatePresetName, updatePresetDisplayConfig, replacePresetSystemPrompt, listPersonaVersions, getPersonaVersion, deletePersonaVersion, updatePresetModelConfig, deletePresetWithData, getMostRecentOtherPresetId, getPresetApiKeys, upsertPresetApiKey, type PresetKeyProvider, type PresetApiKeyUpdate, type PresetModelType } from '../session/queries.js'
import { ENV_VAR_BY_PROVIDER, isEnvCredentialDetected, type KeyProvider } from '../providers/envCredentials.js'
import { getModelProviderConfig } from '../config/index.js'
import { summarizeSavedKey } from '../config/keySummary.js'
import { switchPreset, refreshCurrentPresetIfActive, getCurrentState, PresetNotFoundError } from '../session/index.js'
import { buildStatePayload } from '../state.js'
import { PERSONA_SOURCES_DIR } from '../personaConfig/store.js'
import { broadcastEvent } from '../events/broadcast.js'
import {
  isValidChatBgRgb,
  isValidChatBgOpacity,
  isValidThemeMode,
  isValidAccentRgb,
  isValidTintStrength,
  isValidCurrentPortrait,
  isValidPetScale,
  clampTintStrength,
  DEFAULT_DISPLAY_CONFIG,
} from '../session/displayConfig.js'
import type { PresetDisplayConfig } from '../../../shared/types/index.js'
import { ERROR_CODES, errorBody, invalidRequest } from '../../../shared/errorCodes.js'

dotenv.config({ quiet: true })

export const WALLPAPER_DIR = path.resolve(process.cwd(), process.env.WALLPAPER_PATH ?? './data/wallpapers')

if (process.env.VITEST && !WALLPAPER_DIR.startsWith(os.tmpdir() + path.sep)) {
  throw new Error(`[Wallpaper] refusing WALLPAPER_PATH "${WALLPAPER_DIR}" under vitest; it must resolve inside ${os.tmpdir()}`)
}

const ALLOWED_WALLPAPER_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
const VALID_MODEL_TYPES: readonly string[] = ['anthropic', 'openai', 'ollama', 'deepseek', 'custom']

function isKeyProvider(type: string | null): type is KeyProvider {
  return type === 'anthropic' || type === 'openai' || type === 'deepseek'
}

function isGlobalCustomUrlSaved(): boolean {
  try {
    return !!getModelProviderConfig().customUrl
  } catch {
    return false
  }
}

function parseVersionId(raw: string): number | null {
  if (!/^[1-9][0-9]*$/.test(raw)) return null
  const id = Number(raw)
  return Number.isSafeInteger(id) ? id : null
}

export async function presetRoutes(fastify: FastifyInstance) {
  fastify.get('/presets', async () => {
    return getAllPresets().map(p => ({ presetId: p.presetId, name: p.name }))
  })

  fastify.get<{
    Params: { presetId: string }
  }>('/presets/:presetId/model-keys', async (request, reply) => {
    const { presetId } = request.params
    if (!getPresetById(presetId)) {
      return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
    }

    const credentials = getPresetApiKeys(presetId)
    const summarize = (provider: PresetKeyProvider) => {
      const { apiKey, fromEnv, summaryApiKey, summaryFromEnv } = credentials[provider]
      return {
        ...summarizeSavedKey(apiKey),
        fromEnv,
        summary: { ...summarizeSavedKey(summaryApiKey), fromEnv: summaryFromEnv },
      }
    }
    return {
      anthropic: summarize('anthropic'),
      openai: summarize('openai'),
      deepseek: summarize('deepseek'),
      custom: summarize('custom'),
    }
  })

  fastify.post<{
    Body: { name: string; characterId: string; systemPrompt: string }
  }>('/presets', async (request, reply) => {
    const { name, characterId, systemPrompt } = request.body

    const trimmedName = name?.trim()
    if (!trimmedName) {
      return reply.status(400).send(invalidRequest('name is required'))
    }

    const trimmedCharacterId = characterId?.trim()
    if (!trimmedCharacterId) {
      return reply.status(400).send(invalidRequest('characterId is required'))
    }

    const trimmedSystemPrompt = systemPrompt?.trim()
    if (!trimmedSystemPrompt) {
      return reply.status(400).send(invalidRequest('systemPrompt is required'))
    }

    const presetId = crypto.randomUUID()
    createPreset({
      presetId,
      name: trimmedName,
      characterId: trimmedCharacterId,
      modelType: null,
      modelName: null,
      wallpaperPath: undefined,
      displayConfig: DEFAULT_DISPLAY_CONFIG,
      systemPrompt: trimmedSystemPrompt,
      addressForms: [],
    })

    return { presetId, name: trimmedName }
  })

  fastify.post<{
    Body: { presetId: string }
  }>('/switch-preset', async (request, reply) => {
    const { presetId } = request.body
    if (!presetId?.trim()) {
      return reply.status(400).send(invalidRequest('presetId is required'))
    }

    try {
      switchPreset(presetId)
    } catch (err) {
      if (!(err instanceof PresetNotFoundError)) {
        console.error('[Presets] Switch preset failed:', err)
        throw err
      }
      return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
    }

    return buildStatePayload()
  })

  fastify.delete<{
    Params: { presetId: string }
  }>('/presets/:presetId', async (request, reply) => {
    const { presetId } = request.params
    if (!getPresetById(presetId)) {
      return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
    }
    if (getAllPresets().length <= 1) {
      return reply.status(409).send(errorBody(ERROR_CODES.LAST_PRESET_UNDELETABLE))
    }

    if (getCurrentState()?.session.presetId === presetId) {
      try {
        switchPreset(getMostRecentOtherPresetId(presetId)!)
      } catch (err) {
        if (!(err instanceof PresetNotFoundError)) {
          console.error('[Presets] Switch before delete failed:', err)
          throw err
        }
        return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
      }
    }

    deletePresetWithData(presetId)

    for (const ext of ALLOWED_WALLPAPER_EXTENSIONS) {
      try {
        fs.rmSync(path.join(WALLPAPER_DIR, `${presetId}-wallpaper.${ext}`), { force: true })
      } catch (err) {
        request.log.error(err, 'Failed to remove wallpaper')
      }
    }
    try {
      fs.rmSync(path.join(PERSONA_SOURCES_DIR, presetId), { recursive: true, force: true })
    } catch (err) {
      request.log.error(err, 'Failed to remove persona sources')
    }

    return await buildStatePayload()
  })

  fastify.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body)
  })

  fastify.post<{
    Params: { presetId: string }
    Body: Buffer
  }>('/presets/:presetId/wallpaper', { bodyLimit: 10 * 1024 * 1024 }, async (request, reply) => {
    const { presetId } = request.params
    if (!getPresetById(presetId)) {
      return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
    }

    const rawFilename = request.headers['x-filename']
    let filename = ''
    if (typeof rawFilename === 'string') {
      try {
        filename = decodeURIComponent(rawFilename)
      } catch {
        filename = ''
      }
    }
    const ext = path.extname(filename).slice(1).toLowerCase()
    if (!ALLOWED_WALLPAPER_EXTENSIONS.has(ext)) {
      return reply.status(400).send(errorBody(ERROR_CODES.WALLPAPER_UNSUPPORTED_EXTENSION))
    }

    const savedFilename = `${presetId}-wallpaper.${ext}`
    const finalPath = path.join(WALLPAPER_DIR, savedFilename)
    const tempPath = `${finalPath}.tmp-${crypto.randomUUID()}`

    try {
      fs.mkdirSync(WALLPAPER_DIR, { recursive: true })
      fs.writeFileSync(tempPath, request.body)
      fs.renameSync(tempPath, finalPath)
      updatePresetWallpaper(presetId, savedFilename)
    } catch (err) {
      try {
        fs.rmSync(tempPath, { force: true })
      } catch {
      }
      request.log.error(err, 'Failed to save wallpaper')
      return reply.status(500).send(errorBody(ERROR_CODES.WALLPAPER_SAVE_FAILED))
    }

    return await buildStatePayload()
  })

  fastify.patch<{
    Params: { presetId: string }
    Body: {
      name?: string
      displayConfig?: Partial<PresetDisplayConfig>
      systemPrompt?: string
      systemPromptSource?: 'manual' | 'autoconfig'
      modelType?: PresetModelType | null
      modelName?: string | null
      apiKey?: string
      apiKeyFromEnv?: boolean
      summaryModelType?: PresetModelType | null
      summaryModelName?: string | null
      summaryApiKey?: string
      summaryApiKeyFromEnv?: boolean
      applyNow?: boolean
    }
  }>('/presets/:presetId', async (request, reply) => {
    const { presetId } = request.params
    const preset = getPresetById(presetId)
    if (!preset) {
      return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
    }

    const { name, displayConfig, systemPrompt, systemPromptSource, modelType, modelName, apiKeyFromEnv, summaryModelType, summaryModelName, summaryApiKeyFromEnv, applyNow } = request.body
    if (request.body.apiKey !== undefined && typeof request.body.apiKey !== 'string') {
      return reply.status(400).send(invalidRequest('apiKey must be a string'))
    }
    if (apiKeyFromEnv !== undefined && typeof apiKeyFromEnv !== 'boolean') {
      return reply.status(400).send(invalidRequest('apiKeyFromEnv must be a boolean'))
    }
    if (request.body.summaryApiKey !== undefined && typeof request.body.summaryApiKey !== 'string') {
      return reply.status(400).send(invalidRequest('summaryApiKey must be a string'))
    }
    if (summaryApiKeyFromEnv !== undefined && typeof summaryApiKeyFromEnv !== 'boolean') {
      return reply.status(400).send(invalidRequest('summaryApiKeyFromEnv must be a boolean'))
    }
    const apiKey = request.body.apiKey?.trim() || undefined
    const summaryApiKey = request.body.summaryApiKey?.trim() || undefined
    if (
      name === undefined &&
      displayConfig === undefined &&
      systemPrompt === undefined &&
      modelType === undefined &&
      modelName === undefined &&
      apiKey === undefined &&
      apiKeyFromEnv === undefined &&
      summaryModelType === undefined &&
      summaryModelName === undefined &&
      summaryApiKey === undefined &&
      summaryApiKeyFromEnv === undefined
    ) {
      return reply.status(400).send(invalidRequest('name, displayConfig, systemPrompt, modelType, modelName, apiKey, apiKeyFromEnv, summaryModelType, summaryModelName, summaryApiKey or summaryApiKeyFromEnv is required'))
    }

    const trimmedName = name?.trim()
    if (name !== undefined && !trimmedName) {
      return reply.status(400).send(invalidRequest('name is required'))
    }

    if (displayConfig !== undefined) {
      if (displayConfig.chatBgRgb !== undefined && !isValidChatBgRgb(displayConfig.chatBgRgb)) {
        return reply.status(400).send(invalidRequest('chatBgRgb must be an array of three integers in [0, 255]'))
      }
      if (displayConfig.chatBgOpacity !== undefined && !isValidChatBgOpacity(displayConfig.chatBgOpacity)) {
        return reply.status(400).send(invalidRequest('chatBgOpacity must be a number in [0, 1]'))
      }
      if (displayConfig.themeMode !== undefined && !isValidThemeMode(displayConfig.themeMode)) {
        return reply.status(400).send(invalidRequest('themeMode must be one of day, night, auto'))
      }
      if (displayConfig.accentRgb !== undefined && !isValidAccentRgb(displayConfig.accentRgb)) {
        return reply.status(400).send(invalidRequest('accentRgb must be an array of three integers in [0, 255]'))
      }
      if (displayConfig.tintStrength !== undefined && !isValidTintStrength(displayConfig.tintStrength)) {
        return reply.status(400).send(invalidRequest('tintStrength must be a finite number'))
      }
      if (displayConfig.currentPortrait !== undefined && !isValidCurrentPortrait(displayConfig.currentPortrait)) {
        return reply.status(400).send(invalidRequest('currentPortrait must be one of pixel, illustration'))
      }
      if (displayConfig.petScale !== undefined && !isValidPetScale(displayConfig.petScale)) {
        return reply.status(400).send(invalidRequest('petScale must be an object with pixel and illustration each one of 0.5, 0.75, 1, 1.25, 1.5'))
      }
    }

    const trimmedSystemPrompt = systemPrompt?.trim()
    if (systemPrompt !== undefined && !trimmedSystemPrompt) {
      return reply.status(400).send(invalidRequest('systemPrompt is required'))
    }
    if (systemPromptSource !== undefined && systemPromptSource !== 'manual' && systemPromptSource !== 'autoconfig') {
      return reply.status(400).send(invalidRequest('systemPromptSource must be one of manual, autoconfig'))
    }
    if (systemPromptSource !== undefined && systemPrompt === undefined) {
      return reply.status(400).send(invalidRequest('systemPromptSource requires systemPrompt'))
    }

    if ((modelType !== undefined) !== (modelName !== undefined)) {
      return reply.status(400).send(invalidRequest('modelType and modelName must be provided together'))
    }

    let modelConfig: { modelType: PresetModelType | null; modelName: string | null } | undefined
    if (modelType !== undefined) {
      if (modelType === null) {
        if (modelName !== null) {
          return reply.status(400).send(invalidRequest('modelName must be null when modelType is null'))
        }
        modelConfig = { modelType: null, modelName: null }
      } else {
        if (!VALID_MODEL_TYPES.includes(modelType)) {
          return reply.status(400).send(invalidRequest('modelType must be one of anthropic, openai, ollama, deepseek, custom, or null'))
        }
        const trimmedModelName = (modelName ?? '').trim()
        if (!trimmedModelName) {
          return reply.status(400).send(invalidRequest('modelName is required when modelType is set'))
        }
        modelConfig = { modelType, modelName: trimmedModelName }
      }
    }

    if ((summaryModelType !== undefined) !== (summaryModelName !== undefined)) {
      return reply.status(400).send(invalidRequest('summaryModelType and summaryModelName must be provided together'))
    }

    let summaryConfig: { modelType: PresetModelType | null; modelName: string | null } | undefined
    if (summaryModelType !== undefined) {
      if (summaryModelType === null) {
        if (summaryModelName !== null) {
          return reply.status(400).send(invalidRequest('summaryModelName must be null when summaryModelType is null'))
        }
        summaryConfig = { modelType: null, modelName: null }
      } else {
        if (!VALID_MODEL_TYPES.includes(summaryModelType)) {
          return reply.status(400).send(invalidRequest('summaryModelType must be one of anthropic, openai, ollama, deepseek, custom, or null'))
        }
        const trimmedSummaryModelName = (summaryModelName ?? '').trim()
        if (!trimmedSummaryModelName) {
          return reply.status(400).send(invalidRequest('summaryModelName is required when summaryModelType is set'))
        }
        summaryConfig = { modelType: summaryModelType, modelName: trimmedSummaryModelName }
      }
    }

    const resultingModelType = modelConfig !== undefined ? modelConfig.modelType : preset.modelType
    const keyFieldsSent = apiKey !== undefined || apiKeyFromEnv !== undefined
    let keyUpdate: { provider: PresetKeyProvider; apiKey?: string; fromEnv?: boolean } | undefined
    if (resultingModelType === 'custom') {
      if (apiKeyFromEnv !== undefined) {
        return reply.status(400).send(invalidRequest('apiKeyFromEnv does not apply to custom'))
      }
      if (modelConfig !== undefined && !isGlobalCustomUrlSaved()) {
        return reply.status(400).send(errorBody(ERROR_CODES.CUSTOM_URL_MISSING))
      }
      if (apiKey !== undefined) keyUpdate = { provider: 'custom', apiKey }
    } else if (keyFieldsSent && !isKeyProvider(resultingModelType)) {
      return reply.status(400).send(invalidRequest('apiKey and apiKeyFromEnv only apply to anthropic, openai, deepseek or custom'))
    }
    if (isKeyProvider(resultingModelType)) {
      const saved = getPresetApiKeys(presetId)[resultingModelType]
      if (apiKeyFromEnv === true && !saved.fromEnv && !isEnvCredentialDetected(resultingModelType)) {
        return reply.status(400).send(errorBody(ERROR_CODES.ENV_VAR_MISSING, { envVar: ENV_VAR_BY_PROVIDER[resultingModelType] }))
      }
      if (modelConfig !== undefined || keyFieldsSent) {
        const mergedFromEnv = apiKeyFromEnv ?? saved.fromEnv
        const mergedApiKey = apiKey ?? saved.apiKey
        const configured = mergedFromEnv ? isEnvCredentialDetected(resultingModelType) : !!mergedApiKey
        if (!configured) {
          return reply.status(400).send(errorBody(ERROR_CODES.API_KEY_INVALID))
        }
      }
      if (keyFieldsSent) {
        keyUpdate = { provider: resultingModelType, apiKey, fromEnv: apiKeyFromEnv }
      }
    }

    const summaryKeyFieldsSent = summaryApiKey !== undefined || summaryApiKeyFromEnv !== undefined
    let summaryKeyUpdate: PresetApiKeyUpdate | undefined
    if ((summaryConfig !== undefined || summaryKeyFieldsSent) && resultingModelType === null) {
      return reply.status(400).send(invalidRequest('summary settings require a role-specific model config'))
    }
    const resultingSummaryType = summaryConfig !== undefined ? summaryConfig.modelType : preset.summaryModelType
    if (resultingSummaryType === 'custom') {
      if (summaryApiKeyFromEnv !== undefined) {
        return reply.status(400).send(invalidRequest('summaryApiKeyFromEnv does not apply to custom'))
      }
      if (summaryConfig !== undefined && !isGlobalCustomUrlSaved()) {
        return reply.status(400).send(errorBody(ERROR_CODES.CUSTOM_URL_MISSING))
      }
      if (summaryApiKey !== undefined) summaryKeyUpdate = { provider: 'custom', summaryApiKey }
    } else if (summaryKeyFieldsSent && !isKeyProvider(resultingSummaryType)) {
      return reply.status(400).send(invalidRequest('summaryApiKey and summaryApiKeyFromEnv only apply to anthropic, openai, deepseek or custom'))
    }
    if (resultingModelType !== null && isKeyProvider(resultingSummaryType)) {
      const saved = getPresetApiKeys(presetId)[resultingSummaryType]
      if (summaryApiKeyFromEnv === true && !saved.summaryFromEnv && !isEnvCredentialDetected(resultingSummaryType)) {
        return reply.status(400).send(errorBody(ERROR_CODES.ENV_VAR_MISSING, { envVar: ENV_VAR_BY_PROVIDER[resultingSummaryType] }))
      }
      if (modelConfig !== undefined || summaryConfig !== undefined || summaryKeyFieldsSent) {
        const mergedFromEnv = summaryApiKeyFromEnv ?? saved.summaryFromEnv
        const mergedApiKey = summaryApiKey ?? saved.summaryApiKey
        const configured = mergedFromEnv ? isEnvCredentialDetected(resultingSummaryType) : !!mergedApiKey
        if (!configured) {
          return reply.status(400).send(errorBody(ERROR_CODES.SUMMARY_API_KEY_INVALID))
        }
      }
      if (summaryKeyFieldsSent) {
        summaryKeyUpdate = { provider: resultingSummaryType, summaryApiKey, summaryFromEnv: summaryApiKeyFromEnv }
      }
    }

    if (trimmedName !== undefined) {
      updatePresetName(presetId, trimmedName)
    }

    if (displayConfig !== undefined) {
      const portraitChanged = displayConfig.currentPortrait !== undefined
        && displayConfig.currentPortrait !== preset.displayConfig.currentPortrait
      const petScaleChanged = displayConfig.petScale !== undefined
        && (displayConfig.petScale.pixel !== preset.displayConfig.petScale.pixel
          || displayConfig.petScale.illustration !== preset.displayConfig.petScale.illustration)

      updatePresetDisplayConfig(presetId, {
        chatBgRgb: displayConfig.chatBgRgb ?? preset.displayConfig.chatBgRgb,
        chatBgOpacity: displayConfig.chatBgOpacity ?? preset.displayConfig.chatBgOpacity,
        themeMode: displayConfig.themeMode ?? preset.displayConfig.themeMode,
        accentRgb: displayConfig.accentRgb ?? preset.displayConfig.accentRgb,
        tintStrength: displayConfig.tintStrength !== undefined
          ? clampTintStrength(displayConfig.tintStrength)
          : preset.displayConfig.tintStrength,
        currentPortrait: displayConfig.currentPortrait ?? preset.displayConfig.currentPortrait,
        petScale: displayConfig.petScale
          ? { pixel: displayConfig.petScale.pixel, illustration: displayConfig.petScale.illustration }
          : preset.displayConfig.petScale,
      })
      if (portraitChanged || petScaleChanged) broadcastEvent('preset-pet-display-changed', { presetId })
    }

    if (trimmedSystemPrompt !== undefined) {
      replacePresetSystemPrompt(presetId, trimmedSystemPrompt, systemPromptSource ?? 'manual')
    }

    const summaryUpdate = summaryConfig !== undefined || summaryKeyUpdate !== undefined
      ? { model: summaryConfig, keyUpdate: summaryKeyUpdate }
      : undefined
    if (modelConfig !== undefined || summaryUpdate !== undefined) {
      updatePresetModelConfig(
        presetId,
        modelConfig !== undefined ? modelConfig.modelType : preset.modelType,
        modelConfig !== undefined ? modelConfig.modelName : preset.modelName,
        keyUpdate,
        summaryUpdate
      )
    } else if (keyUpdate !== undefined) {
      upsertPresetApiKey(presetId, keyUpdate)
    }

    if (applyNow === true) {
      refreshCurrentPresetIfActive(presetId)
    }

    return await buildStatePayload()
  })

  fastify.get<{
    Params: { presetId: string }
  }>('/presets/:presetId/persona-versions', async (request, reply) => {
    const { presetId } = request.params
    if (!getPresetById(presetId)) {
      return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
    }
    return { versions: listPersonaVersions(presetId) }
  })

  fastify.post<{
    Params: { presetId: string; versionId: string }
    Body: { applyNow: boolean }
  }>('/presets/:presetId/persona-versions/:versionId/restore', async (request, reply) => {
    const { presetId, versionId } = request.params
    const applyNow = request.body?.applyNow
    if (typeof applyNow !== 'boolean') {
      return reply.status(400).send(invalidRequest('applyNow must be a boolean'))
    }
    if (!getPresetById(presetId)) {
      return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
    }
    const id = parseVersionId(versionId)
    const version = id === null ? undefined : getPersonaVersion(presetId, id)
    if (!version) {
      return reply.status(404).send(errorBody(ERROR_CODES.PERSONA_VERSION_NOT_FOUND))
    }

    replacePresetSystemPrompt(presetId, version.systemPrompt, 'restore')

    if (applyNow) {
      refreshCurrentPresetIfActive(presetId)
    }

    return await buildStatePayload()
  })

  fastify.delete<{
    Params: { presetId: string; versionId: string }
  }>('/presets/:presetId/persona-versions/:versionId', async (request, reply) => {
    const { presetId, versionId } = request.params
    if (!getPresetById(presetId)) {
      return reply.status(404).send(errorBody(ERROR_CODES.PRESET_NOT_FOUND))
    }
    const id = parseVersionId(versionId)
    if (id === null || !deletePersonaVersion(presetId, id)) {
      return reply.status(404).send(errorBody(ERROR_CODES.PERSONA_VERSION_NOT_FOUND))
    }
    return { ok: true }
  })
}
