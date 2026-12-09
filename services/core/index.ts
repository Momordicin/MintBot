// services/core/index.ts — core 服务进程入口：构建 Fastify 实例，在 start() 里装配依赖并注册路由，监听 CORE_PORT
// 用法：作为独立进程运行；start() 装配 provider、配置监听、DB、定时任务、AI 服务、语音合成组件管理器、Ollama 与启动会话，再注册 CORS、静态目录与各 routes，监听 CORE_PORT；注册路由后、监听前调 loadInstalledPlugins()；自带 GET /health、GET /state
// 对应文件：services/core/logBootstrap.ts / services/core/config/ports.ts / services/core/plugins/manager.ts / services/core/plugins/routes.ts / services/core/tts/manager.ts / services/core/tts/routes.ts / services/core/logBootstrap.test.ts
import './logBootstrap.js'
import Fastify from 'fastify'
import path from 'path'
import fs from 'fs'
import * as dotenv from 'dotenv'
import { initDb } from './db/index.js'
import { loadSession, resolveStartupPresetId } from './session/index.js'
import { getAllPresets, backfillMessageFts } from './session/queries.js'
import { chatRoutes } from './routes/chat.js'
import { eventsRoutes } from './routes/events.js'
import { presetRoutes, WALLPAPER_DIR } from './routes/presets.js'
import { characterImportRoutes } from './routes/characterImport.js'
import { modelsRoutes } from './routes/models.js'
import { internalRoutes } from './routes/internal.js'
import { statusRoutes } from './routes/status.js'
import { messageRoutes } from './routes/messages.js'
import { forgetRoutes } from './routes/forget.js'
import { roleConfigRoutes } from './routes/roleConfig.js'
import { personaConfigRoutes } from './routes/personaConfig.js'
import { memoryRoutes } from './routes/memory.js'
import { configRoutes } from './routes/config.js'
import { agentRoutes } from './routes/agents.js'
import { windowBehaviorRoutes, broadcastWindowBehaviorSnapshot } from './routes/windowBehavior.js'
import { uiRoutes } from './routes/ui.js'
import { transitionChainRoutes } from './routes/transitionChain.js'
import { createModelProvider, ModelProvider } from './providers/ModelProvider.js'
import { wipeCredentialEnv, cancelUndetectedEnvSelections } from './providers/envCredentials.js'
import { BGEProvider, getAiBaseUrl, type EmbeddingProvider } from './providers/EmbeddingProvider.js'
import { Bert4NerProvider, type NERProvider } from './providers/NERProvider.js'
import { startConfigWatcher, getModelProviderConfig, getBackgroundModelProviderConfig, getDefaultPresetId } from './config/index.js'
import { ensureOllama, shouldEnsureOllama, stopOllamaIfManaged } from './providers/ollama.js'
import { ensureAiService, shutdownAiService } from './providers/aiService.js'
import { cancelInstallForShutdown, startVoice, stopVoice } from './voice/agent.js'
import { voiceRoutes } from './voice/routes.js'
import { disposeTts, initTts } from './tts/manager.js'
import { ttsRoutes } from './tts/routes.js'
import { loadInstalledPlugins } from './plugins/manager.js'
import { pluginRoutes } from './plugins/routes.js'
import { startOrganizeModeScheduler } from './memory/orchestrator.js'
import { buildStatePayload } from './state.js'
import { logServerErrors } from './errorLogging.js'
import { CHARACTERS_ROOT } from './characters/manifest.js'
import { LOOPBACK_HOST, CORE_PORT, RENDERER_ORIGINS } from './config/ports.js'
import fastifyStatic from '@fastify/static'
import fastifyCors from '@fastify/cors'


dotenv.config({ quiet: true })

const PORT = CORE_PORT
const CONFIG_PATH = path.resolve(process.cwd(), 'config.json')

declare module 'fastify' {
  interface FastifyInstance {
    modelProvider: ModelProvider
    backgroundModelProvider: ModelProvider
    embeddingProvider: EmbeddingProvider
    nerProvider: NERProvider
    streamingEnabled: boolean
  }
}

function readStreamingEnabled(): boolean {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'))
    return typeof raw.streaming === 'boolean' ? raw.streaming : true
  } catch {
    return true
  }
}

const fastify = Fastify({ logger: true, disableRequestLogging: true })
logServerErrors(fastify)

fastify.get('/health', async () => ({ status: 'ok', uptime: process.uptime() }))

fastify.get('/state', async () => buildStatePayload())

let organizeModeTask: ReturnType<typeof startOrganizeModeScheduler> | undefined

async function start() {
  wipeCredentialEnv()
  cancelUndetectedEnvSelections()

  process.on('SIGINT', async () => {
    organizeModeTask?.stop()
    await stopOllamaIfManaged()
    await shutdownAiService()
    await cancelInstallForShutdown()
    await stopVoice()
    await disposeTts()
    process.exit(0)
  })

  process.on('SIGTERM', async () => {
    organizeModeTask?.stop()
    await stopOllamaIfManaged()
    await shutdownAiService()
    await cancelInstallForShutdown()
    await stopVoice()
    await disposeTts()
    process.exit(0)
  })

  fastify.decorate('modelProvider', createModelProvider(getModelProviderConfig()))
  fastify.decorate('backgroundModelProvider', createModelProvider(getBackgroundModelProviderConfig()))
  fastify.decorate('streamingEnabled', readStreamingEnabled())
  const aiBaseUrl = getAiBaseUrl()
  fastify.decorate('embeddingProvider', new BGEProvider(aiBaseUrl))
  fastify.decorate('nerProvider', new Bert4NerProvider(aiBaseUrl))
  ensureAiService(aiBaseUrl)
    .then(ready => {
      if (!ready) return
      return fastify.embeddingProvider.embed('ping', undefined, 30000)
    })
    .catch(err => console.error('[Startup] AI service startup / embedding warm-up failed:', err))
  initTts()
  startVoice().catch(err => console.error('[Voice] Startup failed:', err))

  startConfigWatcher(({ windowBehaviorChanged }) => {
    if (windowBehaviorChanged) broadcastWindowBehaviorSnapshot()
    fastify.modelProvider = createModelProvider(getModelProviderConfig())
    fastify.backgroundModelProvider = createModelProvider(getBackgroundModelProviderConfig())
    fastify.streamingEnabled = readStreamingEnabled()
    console.log('[Config] modelProvider reloaded')
  })
  const { needsFtsBackfill } = initDb()
  if (needsFtsBackfill) {
    const backfilledCount = backfillMessageFts()
    console.log(`[Core] Backfilled ${backfilledCount} message(s) into message_fts after tokenizer migration`)
  }

  organizeModeTask = startOrganizeModeScheduler(fastify)

  const anyPresetUsesOllama = getAllPresets().some(p => p.modelType === 'ollama' || (p.modelType !== null && p.summaryModelType === 'ollama'))
  const modelConfig = getModelProviderConfig()
  if (shouldEnsureOllama(modelConfig.type, getBackgroundModelProviderConfig().type, anyPresetUsesOllama)) {
    await ensureOllama(modelConfig.ollamaBaseUrl)
  }

  const startupPresetId = resolveStartupPresetId(getDefaultPresetId())
  if (startupPresetId) {
    loadSession(startupPresetId)
  }

  await fastify.register(fastifyCors, {
  origin: [...RENDERER_ORIGINS],
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  })

  await fastify.register(fastifyStatic, {
  root: WALLPAPER_DIR,
  prefix: '/wallpapers/',
  })

  await fastify.register(fastifyStatic, {
  root: CHARACTERS_ROOT,
  prefix: '/characters/',
  decorateReply: false,
  })

  await fastify.register(chatRoutes)
  await fastify.register(eventsRoutes)
  await fastify.register(presetRoutes)
  await fastify.register(characterImportRoutes)
  await fastify.register(modelsRoutes)
  await fastify.register(internalRoutes)
  await fastify.register(statusRoutes)
  await fastify.register(messageRoutes)
  await fastify.register(forgetRoutes)
  await fastify.register(roleConfigRoutes)
  await fastify.register(personaConfigRoutes)
  await fastify.register(memoryRoutes)
  await fastify.register(configRoutes)
  await fastify.register(agentRoutes)
  await fastify.register(windowBehaviorRoutes)
  await fastify.register(uiRoutes)
  await fastify.register(transitionChainRoutes)
  await fastify.register(voiceRoutes)
  await fastify.register(ttsRoutes)
  await loadInstalledPlugins()
  await fastify.register(pluginRoutes)
  await fastify.listen({ port: PORT, host: LOOPBACK_HOST })
  console.log(`[Core] Running on port ${PORT}`)

}

start().catch(err => {
  console.error(err)
  process.exit(1)
})