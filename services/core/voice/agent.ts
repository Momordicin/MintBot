// services/core/voice/agent.ts — 托管语音输入进程：转写结果和声音事件追加到本地记录，聆听模式和自由测试按主人、标签、字数计算打印文字，聆听模式累积为待放入聊天输入框的文字
// 用法：index.ts 的 start() 调 startVoice()，session/index.ts 的 loadSession 调 setHotwordsRole()，roleConfig/collect.ts 调 reloadHotwords()，SIGINT/SIGTERM 时调 stopVoice()；voice/routes.ts 调 takePending() / setInputMode()；tts/narration.ts 调 setPlaybackListener() / playClip() / stopPlayback()，tts/routes.ts 调 getPlaybackSupported() / getVoiceStatus()；聆听模式有新文字时 broadcastEvent('voice-pending')，转写模式 broadcastEvent('voice-type', { text })
// 对应文件：services/core/voice/install.ts / services/core/voice/routes.ts / services/core/tts/narration.ts / services/core/tts/routes.ts / services/core/events/broadcast.ts / services/core/roleConfig/hotwords.ts / services/core/voice/defaults/recognition-hotwords.txt / services/core/voice/defaults/text-rules.txt / services/core/voice/defaults/hotwords-shared.txt / services/core/voice/agent.test.ts
import fs from 'fs'
import path from 'path'
import {
  API_VERSION,
  VoiceAgentSupervisor,
  type AgentEvent,
  type DeviceEvent,
  type FinalEvent,
  type PlaybackEvent,
  type SpeakerStatus as AgentSpeakerStatus,
  type SupervisorState,
} from '@mintbot/voice-agent-client'
import { ERROR_CODES, type ErrorCode } from '../../../shared/errorCodes.js'
import type { VoiceInputMode } from '../../../shared/voiceInputMode.js'
import { getVoiceInputMode, setVoiceInputMode } from '../config/index.js'
import { broadcastEvent } from '../events/broadcast.js'
import { ensureSharedSection } from '../roleConfig/hotwords.js'
import {
  fetchRemoteManifestInfo,
  installVoice,
  MIN_VOICE_VERSION,
  readVoiceInstallation,
  removeStaleVoiceVersions,
  resolveManifestUrl,
} from './install.js'

export const VOICE_DATA_DIR = path.resolve(process.cwd(), 'data', 'voice')
const VOICE_DEFAULTS_DIR = path.resolve(process.cwd(), 'services', 'core', 'voice', 'defaults')

const MODE_TIMEOUT_MS = 10 * 60 * 1000
const MIN_COMMIT_UTTERANCES = 5
const MODE_HISTORY_LIMIT = 8
const INSTALL_NOTIFY_INTERVAL_MS = 500
const UPDATE_CHECK_CACHE_MS = 10 * 60 * 1000
const SOUND_EVENT_LABELS: ReadonlyMap<string, string> = new Map([
  ['Cough', '咳嗽'],
  ['Sneeze', '喷嚏'],
  ['Laughter', '笑声'],
  ['Cry', '哭声'],
  ['Breath', '呼吸声'],
  ['Applause', '掌声'],
  ['BGM', '背景音乐'],
  ['Sing', '唱歌'],
  ['Speech_Noise', '杂音'],
  ['Event_UNK', '未知声音'],
  ['GBG', 'GBG'],
])

export type VoiceMode = 'normal' | 'enrolling' | 'testing'

export interface TestResult {
  kind: 'owner' | 'other' | 'unenrolled'
  score?: number
  threshold?: number
  uncertain: boolean
  durationMs: number
  text?: string
  textRaw?: string
  display: string
  sameDevice?: boolean
  deviceName?: string
}

export interface SpeakerStatus {
  enrolled: boolean
  utterances: number
  speechMs: number
  enrolling: boolean
  enrollUtterances: number
  enrollSpeechMs: number
  enrollReady: boolean
  currentDevice: string | null
  enrolledDevice: string | null
  uncertainFloor: number | null
}

export interface EnrollSentence {
  text: string
  durationMs: number
}

export interface InstallStatus {
  state: 'idle' | 'installing' | 'failed'
  package?: 'agent' | 'models'
  phase?: 'starting' | 'skip' | 'download' | 'verify' | 'extract' | 'done'
  bytes?: number
  total?: number
  errorCode?: string
  errorDetails?: Record<string, unknown>
}

export interface VoiceStatus {
  installed: boolean
  version: string | null
  updateVersion: string | null
  minVersion: string
  belowMinVersion: boolean
  enrollInterrupted: boolean
  phase: string | null
  listening: boolean
  errorCode: string | null
  speaker: SpeakerStatus | null
  mode: VoiceMode
  inputMode: VoiceInputMode
  enroll: { completed: EnrollSentence[]; current: EnrollSentence[] }
  test: { results: TestResult[]; hasRun: boolean }
  install: InstallStatus
}

export interface PlaybackListener {
  onPlayback(ev: PlaybackEvent): void
  onPlaybackFailed(message: string): void
  onPlaybackIdle(): void
  onLeftRunning(): void
}

export class VoiceOperationError extends Error {
  constructor(readonly status: number, readonly errorCode: ErrorCode) {
    super(errorCode)
  }
}

let supervisor: VoiceAgentSupervisor | null = null
let voiceDataDir = VOICE_DATA_DIR
let transcriptsPath = path.join(VOICE_DATA_DIR, 'transcripts.jsonl')
let pending: string[] = []
let latestState: SupervisorState | null = null
let hotwordsRole: string | null = null
let mode: VoiceMode = 'normal'
let modeSeq = 0
let modeHistory: Array<{ mode: VoiceMode; since: number; seq: number }> = [{ mode: 'normal', since: Date.now(), seq: 0 }]
let inputMode: VoiceInputMode = 'off'
let testResults: TestResult[] = []
let testSeq: number | null = null
let testHasRun = false
let enrollCompleted: EnrollSentence[] = []
let enrollCurrent: EnrollSentence[] = []
let enrollSeq: number | null = null
let committedSeq: number | null = null
let modeTimer: ReturnType<typeof setTimeout> | null = null
let install: InstallStatus = { state: 'idle' }
let installAbort: AbortController | null = null
let installTask: Promise<void> | null = null
let skipInstallRecovery = false
let installedVersion: string | null = null
let updateCheck: { at: number; version: string | null } | null = null
let enrollInterrupted = false
let enrollBaseline: { enrolled: boolean; utterances: number } | null = null
let currentDeviceName: string | null = null
let playbackSupported: boolean | null = null
let playbackListener: PlaybackListener | null = null
let agentRunningTask: Promise<void> | null = null

export function setPlaybackListener(listener: PlaybackListener | null): void {
  playbackListener = listener
}

export function getPlaybackSupported(): boolean | null {
  return playbackSupported
}

export async function playClip(wav: Buffer): Promise<number> {
  if (!supervisor) throw new VoiceOperationError(503, ERROR_CODES.VOICE_UNAVAILABLE)
  return supervisor.play(wav)
}

export async function stopPlayback(): Promise<void> {
  await supervisor?.stopPlayback()
}

function leaveRunning(): void {
  playbackSupported = null
  playbackListener?.onLeftRunning()
}

export function takePending(): string[] {
  const texts = pending
  pending = []
  return texts
}

function notifyStatusChanged(): void {
  broadcastEvent('voice-status-changed', {})
}

function clearModeTimer(): void {
  if (modeTimer) {
    clearTimeout(modeTimer)
    modeTimer = null
  }
}

function applyListening(): void {
  supervisor?.setListening(inputMode !== 'off' || mode !== 'normal')
}

function appendTranscriptLine(record: Record<string, unknown>): void {
  try {
    fs.appendFileSync(transcriptsPath, JSON.stringify(record) + '\n')
  } catch (err) {
    console.error('[Voice] Failed to append transcript:', err, record)
  }
}

function recordMode(next: VoiceMode): void {
  modeHistory.push({ mode: next, since: Date.now(), seq: modeSeq })
  if (modeHistory.length > MODE_HISTORY_LIMIT) modeHistory.shift()
}

function ownerMode(data: Record<string, unknown>): { mode: VoiceMode; seq: number } {
  const { end_unix_ms: endUnixMs, end_ms: endMs, start_ms: startMs } = data
  if (!Number.isFinite(endUnixMs) || !Number.isFinite(endMs) || !Number.isFinite(startMs)) return { mode, seq: modeSeq }
  const startedAt = (endUnixMs as number) - ((endMs as number) - (startMs as number))
  let owner: { mode: VoiceMode; seq: number } = { mode: 'normal', seq: 0 }
  for (const entry of modeHistory) {
    if (entry.since <= startedAt) owner = { mode: entry.mode, seq: entry.seq }
  }
  return owner
}

function endMode(): void {
  clearModeTimer()
  mode = 'normal'
  enrollCurrent = []
  enrollSeq = null
  enrollBaseline = null
  modeSeq++
  recordMode('normal')
  applyListening()
  notifyStatusChanged()
}

function armModeTimer(onTimeout: () => Promise<void>): void {
  clearModeTimer()
  modeTimer = setTimeout(() => {
    modeTimer = null
    onTimeout().catch(() => {})
  }, MODE_TIMEOUT_MS)
  modeTimer.unref()
}

function num(value: unknown): number {
  return typeof value === 'number' ? value : 0
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function withMark(text: string, mark: string): string {
  const end = /[。！？.!?…]+$/.exec(text)
  return end === null ? `${text}${mark}` : `${text.slice(0, end.index)}${mark}${end[0]}`
}

function printText(text: string, event: string | null, isOwner: boolean): string {
  const isSpeech = event === null || event === 'Speech'
  const label = isSpeech ? '' : (SOUND_EVENT_LABELS.get(event) ?? event)
  const chars = text.replace(/[\p{P}\s]/gu, '').length
  if (isOwner) {
    if (isSpeech) return text
    if (chars === 0) return `（${label}）`
    return withMark(text, chars === 1 ? `（疑似${label}）` : `（${label}）`)
  }
  if (isSpeech || chars > 1) return ''
  return chars === 0 ? `（疑似${label}）` : withMark(text, `（疑似${label}）`)
}

function testResult(kind: TestResult['kind'], data: Partial<FinalEvent>, display: string, text?: string): TestResult {
  const result: TestResult = {
    kind,
    display,
    uncertain: data.speaker_uncertain === true,
    durationMs: num(data.end_ms) - num(data.start_ms),
  }
  if (typeof data.speaker_score === 'number') result.score = data.speaker_score
  if (typeof data.speaker_threshold === 'number') result.threshold = data.speaker_threshold
  if (text !== undefined) result.text = text
  const textRaw = (data as { text_raw?: unknown }).text_raw
  if (typeof textRaw === 'string') result.textRaw = textRaw
  if (typeof data.speaker_same_device === 'boolean') result.sameDevice = data.speaker_same_device
  if (currentDeviceName !== null) result.deviceName = currentDeviceName
  return result
}

function parseVersion(version: string): number[] | null {
  return /^\d+(\.\d+)*$/.test(version) ? version.split('.').map(Number) : null
}

export function isNewerVersion(remote: string, local: string): boolean {
  const a = parseVersion(remote)
  const b = parseVersion(local)
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return false
}

export async function checkVoiceUpdate(): Promise<void> {
  if (installedVersion === null) return
  if (updateCheck && Date.now() - updateCheck.at < UPDATE_CHECK_CACHE_MS) return
  const manifest = resolveManifestUrl()
  if (manifest === null) return
  try {
    const remote = await fetchRemoteManifestInfo(manifest)
    updateCheck = { at: Date.now(), version: remote.apiVersion === API_VERSION ? remote.version : null }
  } catch (err) {
    console.error('[Voice] Update check failed:', err)
  }
}

async function verifyVoiceprintKept(
  current: VoiceAgentSupervisor,
  baseline: { enrolled: boolean; utterances: number }
): Promise<void> {
  const speaker = await fetchSpeaker(current)
  if (!speaker) return
  if (speaker.enrolled !== baseline.enrolled || speaker.utterances !== baseline.utterances) {
    console.error('[Voice] Voiceprint changed after the enrollment was interrupted by a device change:', baseline, speaker)
  }
}

function handleEvent(ev: AgentEvent): void {
  if (ev.type === 'status' || ev.type === 'snapshot') {
    const playback = (ev.data ?? {}).playback
    if (ev.type === 'status') {
      const supported = playback !== undefined
      if (supported !== playbackSupported) {
        playbackSupported = supported
        notifyStatusChanged()
      }
    }
    if (playback && playback.playing === false && playback.queued === 0) playbackListener?.onPlaybackIdle()
    return
  }
  if (ev.type === 'playback') {
    playbackListener?.onPlayback(ev.data ?? {})
    return
  }
  if (ev.type === 'error') {
    if (ev.data?.code === 'playback_failed') playbackListener?.onPlaybackFailed(nonEmptyString(ev.data?.message) ?? 'playback_failed')
    return
  }
  if (ev.type === 'device') {
    const device: Partial<DeviceEvent> = ev.data ?? {}
    const name = nonEmptyString(device.display_name) ?? nonEmptyString(device.name)
    if (name !== null && name !== currentDeviceName) {
      currentDeviceName = name
      notifyStatusChanged()
    }
    return
  }
  if (ev.type === 'enroll_progress' || ev.type === 'speaker') {
    notifyStatusChanged()
    return
  }
  if (ev.type === 'enroll_failed') {
    if (ev.data?.code === 'device_changed' && mode === 'enrolling') {
      const baseline = enrollBaseline
      enrollInterrupted = true
      endMode()
      if (supervisor && baseline) verifyVoiceprintKept(supervisor, baseline).catch(() => {})
    }
    return
  }
  if (ev.type === 'speech_other') {
    const otherData = ev.data ?? {}
    const otherOwner = ownerMode(otherData)
    const otherEvent = nonEmptyString(otherData.event)
    if (otherEvent !== null && otherOwner.mode !== 'enrolling') {
      const otherRecord: Record<string, unknown> = {
        at: otherData.end_unix_ms,
        text: '',
        emotion: otherData.emotion,
        soundEvent: otherEvent,
        mode: otherOwner.mode,
        inputMode,
      }
      if (otherData.speaker_score !== undefined) otherRecord.speaker_score = otherData.speaker_score
      if (otherData.is_owner !== undefined) otherRecord.is_owner = otherData.is_owner
      appendTranscriptLine(otherRecord)
    }
    const otherDisplay = printText('', otherEvent, false)
    if (otherOwner.mode === 'testing') {
      if (otherOwner.seq !== testSeq) return
      testResults.push(testResult('other', otherData, otherDisplay))
      notifyStatusChanged()
    } else if (otherOwner.mode === 'normal' && inputMode === 'listen' && otherDisplay !== '') {
      pending.push(otherDisplay)
      broadcastEvent('voice-pending', {})
    }
    return
  }
  if (ev.type !== 'final') return
  const data = ev.data ?? {}
  const text = data.text
  if (data.enrolling === true) {
    if (typeof text === 'string' && text.trim() !== '') {
      const enrollOwner = ownerMode(data)
      const sentence = { text, durationMs: num(data.end_ms) - num(data.start_ms) }
      if (enrollOwner.seq === enrollSeq && enrollOwner.mode === 'enrolling') {
        enrollCurrent.push(sentence)
        notifyStatusChanged()
      } else if (enrollOwner.seq === committedSeq) {
        enrollCompleted.push(sentence)
        notifyStatusChanged()
      }
    }
    return
  }
  const { mode: owner, seq: ownerSeq } = ownerMode(data)
  if (owner === 'enrolling') return
  const soundEvent = nonEmptyString(data.event)
  const textEmpty = typeof text !== 'string' || text.trim() === ''
  const body = textEmpty ? '' : text
  if (!textEmpty || (soundEvent !== null && soundEvent !== 'Speech')) {
    const record: Record<string, unknown> = {
      at: data.end_unix_ms,
      text: body,
      language: data.language,
      emotion: data.emotion,
      mode: owner,
      inputMode,
    }
    if (soundEvent !== null) record.soundEvent = soundEvent
    if (data.speaker_score !== undefined) record.speaker_score = data.speaker_score
    if (data.is_owner !== undefined) record.is_owner = data.is_owner
    appendTranscriptLine(record)
  }
  const display = printText(body, soundEvent, data.is_owner !== false)

  if (owner === 'testing') {
    if (ownerSeq !== testSeq) return
    const kind = data.speaker_enrolled !== true ? 'unenrolled' : 'owner'
    testResults.push(testResult(kind, data, display, textEmpty ? '' : text))
    notifyStatusChanged()
    return
  }

  if (owner !== 'normal') return
  if (inputMode === 'listen') {
    if (display === '') return
    pending.push(display)
    broadcastEvent('voice-pending', {})
  } else if (inputMode === 'transcribe' && !textEmpty) {
    broadcastEvent('voice-type', { text })
  }
}

function resetState(): void {
  clearModeTimer()
  latestState = null
  mode = 'normal'
  modeSeq++
  modeHistory = [{ mode: 'normal', since: Date.now(), seq: modeSeq }]
  inputMode = 'off'
  testResults = []
  testSeq = null
  testHasRun = false
  enrollCompleted = []
  enrollCurrent = []
  enrollSeq = null
  committedSeq = null
  installedVersion = null
  updateCheck = null
  enrollInterrupted = false
  enrollBaseline = null
  currentDeviceName = null
  leaveRunning()
}

function readSpeaker(raw: Partial<AgentSpeakerStatus>): SpeakerStatus {
  return {
    enrolled: raw.enrolled === true,
    utterances: num(raw.utterances),
    speechMs: num(raw.speech_ms),
    enrolling: raw.enrolling === true,
    enrollUtterances: num(raw.enroll_utterances),
    enrollSpeechMs: num(raw.enroll_speech_ms),
    enrollReady: raw.enroll_ready === true,
    currentDevice: nonEmptyString(raw.device),
    enrolledDevice: nonEmptyString(raw.enrolled_device),
    uncertainFloor: typeof raw.uncertain_floor === 'number' ? raw.uncertain_floor : null,
  }
}

async function fetchSpeaker(current: VoiceAgentSupervisor): Promise<SpeakerStatus | null> {
  try {
    const speaker = readSpeaker(await current.call<Partial<AgentSpeakerStatus>>('GET', '/v1/speaker'))
    if (currentDeviceName === null && speaker.currentDevice !== null && supervisor === current) currentDeviceName = speaker.currentDevice
    return speaker
  } catch {
    return null
  }
}

export async function getVoiceStatus(): Promise<VoiceStatus> {
  const current = supervisor
  const running = current !== null && latestState?.phase === 'running'
  return {
    installed: current !== null,
    version: installedVersion,
    updateVersion:
      installedVersion !== null && updateCheck?.version && isNewerVersion(updateCheck.version, installedVersion)
        ? updateCheck.version
        : null,
    minVersion: MIN_VOICE_VERSION,
    belowMinVersion: installedVersion !== null && isNewerVersion(MIN_VOICE_VERSION, installedVersion),
    enrollInterrupted,
    phase: latestState?.phase ?? null,
    listening: latestState?.listening ?? false,
    errorCode: latestState?.error?.code ?? null,
    speaker: running ? await fetchSpeaker(current) : null,
    mode,
    inputMode,
    enroll: { completed: enrollCompleted, current: enrollCurrent },
    test: { results: testResults, hasRun: testHasRun },
    install: { ...install },
  }
}

function requireRunning(): VoiceAgentSupervisor {
  if (!supervisor || latestState?.phase !== 'running') {
    throw new VoiceOperationError(503, ERROR_CODES.VOICE_UNAVAILABLE)
  }
  return supervisor
}

async function callAgent(
  current: VoiceAgentSupervisor,
  agentPath: string,
  conflictCode: ErrorCode
): Promise<void> {
  try {
    await current.call('POST', agentPath)
  } catch (err) {
    if ((err as { status?: unknown }).status === 409) throw new VoiceOperationError(409, conflictCode)
    throw new VoiceOperationError(503, ERROR_CODES.VOICE_UNAVAILABLE)
  }
}

export async function startEnroll(): Promise<void> {
  const current = requireRunning()
  if (mode !== 'normal') throw new VoiceOperationError(409, ERROR_CODES.VOICE_BUSY)
  mode = 'enrolling'
  enrollInterrupted = false
  enrollBaseline = null
  enrollCurrent = []
  const seq = ++modeSeq
  enrollSeq = seq
  recordMode('enrolling')
  applyListening()
  armModeTimer(cancelEnroll)
  notifyStatusChanged()

  const speaker = await fetchSpeaker(current)
  if (seq !== modeSeq) return
  if (!speaker) {
    endMode()
    throw new VoiceOperationError(503, ERROR_CODES.VOICE_UNAVAILABLE)
  }
  enrollBaseline = { enrolled: speaker.enrolled, utterances: speaker.utterances }
  try {
    await callAgent(current, '/v1/speaker/enroll/start', ERROR_CODES.VOICE_BUSY)
  } catch (err) {
    if (seq === modeSeq) endMode()
    throw err
  }
  if (seq !== modeSeq) await callAgent(current, '/v1/speaker/enroll/cancel', ERROR_CODES.VOICE_BUSY).catch(() => {})
}

export async function commitEnroll(): Promise<void> {
  const current = requireRunning()
  if (mode !== 'enrolling') throw new VoiceOperationError(409, ERROR_CODES.VOICE_BUSY)
  const seq = modeSeq
  const speaker = await fetchSpeaker(current)
  if (!speaker) throw new VoiceOperationError(503, ERROR_CODES.VOICE_UNAVAILABLE)
  if (speaker.enrollUtterances < MIN_COMMIT_UTTERANCES) {
    throw new VoiceOperationError(409, ERROR_CODES.VOICE_ENROLL_NOT_READY)
  }
  await callAgent(current, '/v1/speaker/enroll/commit', ERROR_CODES.VOICE_ENROLL_NOT_READY)
  if (seq === modeSeq) {
    enrollCompleted = enrollCurrent
    committedSeq = enrollSeq
    enrollInterrupted = false
    endMode()
  }
}

export async function deleteSpeaker(): Promise<void> {
  const current = requireRunning()
  if (mode !== 'normal') throw new VoiceOperationError(409, ERROR_CODES.VOICE_BUSY)
  try {
    await current.call('DELETE', '/v1/speaker')
  } catch {
    throw new VoiceOperationError(503, ERROR_CODES.VOICE_UNAVAILABLE)
  }
  enrollCompleted = []
  enrollCurrent = []
  committedSeq = null
  enrollInterrupted = false
  notifyStatusChanged()
}

export function clearEnrollInterrupted(): void {
  if (!enrollInterrupted) return
  enrollInterrupted = false
  notifyStatusChanged()
}

export async function cancelEnroll(): Promise<void> {
  if (mode === 'enrolling') endMode()
  const current = requireRunning()
  try {
    await callAgent(current, '/v1/speaker/enroll/cancel', ERROR_CODES.VOICE_BUSY)
  } catch (err) {
    if (err instanceof VoiceOperationError && err.status === 409) return
    throw err
  }
}

export async function startTest(): Promise<void> {
  requireRunning()
  if (mode !== 'normal') throw new VoiceOperationError(409, ERROR_CODES.VOICE_BUSY)
  testResults = []
  testHasRun = true
  mode = 'testing'
  modeSeq++
  testSeq = modeSeq
  recordMode('testing')
  applyListening()
  armModeTimer(stopTest)
  notifyStatusChanged()
}

export function clearTest(): void {
  if (mode === 'testing') throw new VoiceOperationError(409, ERROR_CODES.VOICE_BUSY)
  testResults = []
  testSeq = null
  notifyStatusChanged()
}

export async function stopTest(): Promise<void> {
  if (mode === 'testing') endMode()
  requireRunning()
}

export function setInputMode(next: VoiceInputMode): void {
  if (!supervisor) throw new VoiceOperationError(503, ERROR_CODES.VOICE_UNAVAILABLE)
  if (mode !== 'normal') throw new VoiceOperationError(409, ERROR_CODES.VOICE_BUSY)
  setVoiceInputMode(next)
  const changed = next !== inputMode
  inputMode = next
  if (changed) appendTranscriptLine({ at: Date.now(), event: 'input-mode', mode: next })
  applyListening()
  notifyStatusChanged()
}

export function hotwordsPath(): string {
  return path.join(voiceDataDir, 'hotwords.txt')
}

export async function startVoice(dataDir: string = VOICE_DATA_DIR): Promise<void> {
  fs.mkdirSync(dataDir, { recursive: true })
  voiceDataDir = dataDir
  transcriptsPath = path.join(dataDir, 'transcripts.jsonl')
  if (!fs.existsSync(hotwordsPath())) fs.writeFileSync(hotwordsPath(), '')
  resetState()

  const installation = await readVoiceInstallation()
  if (!installation) {
    console.log('[Voice] 语音组件未安装，运行 pnpm setup:voice --manifest <路径或网址> 安装')
    return
  }

  installedVersion = installation.version
  inputMode = getVoiceInputMode()
  supervisor = new VoiceAgentSupervisor({
    installation,
    listen: inputMode !== 'off',
    listenRetryMs: 2000,
    voiceprintPath: path.join(dataDir, 'owner.voiceprint.json'),
    args: ['--hotwords', hotwordsPath()],
    onEvent: handleEvent,
    onState: state => {
      const becameRunning = latestState?.phase !== 'running' && state.phase === 'running'
      if (latestState?.phase === 'running' && state.phase !== 'running') leaveRunning()
      latestState = state
      if (becameRunning) {
        const task: Promise<void> = onAgentRunning().catch(() => {}).finally(() => {
          if (agentRunningTask === task) agentRunningTask = null
        })
        agentRunningTask = task
      }
      if (state.phase !== 'running' && mode === 'enrolling') {
        endMode()
        return
      }
      notifyStatusChanged()
    },
  })
  await supervisor.start()
}

async function runInstall(manifest: string, signal: AbortSignal): Promise<void> {
  let lastNotifyAt = 0
  let outcome: InstallStatus = { state: 'idle' }
  let installed = false
  try {
    await stopVoice()
    await installVoice(manifest, msg => console.log('[Voice] install:', msg), {
      signal,
      onStep: step => {
        const changed = step.package !== install.package || step.phase !== install.phase
        install = { state: 'installing', package: step.package, phase: step.phase, bytes: step.bytes, total: step.total }
        const now = Date.now()
        if (changed || now - lastNotifyAt >= INSTALL_NOTIFY_INTERVAL_MS) {
          lastNotifyAt = now
          notifyStatusChanged()
        }
      },
    })
    installed = true
  } catch (err) {
    const failure = err as { name?: string; code?: string; details?: Record<string, unknown> }
    if (failure.name !== 'AbortError') {
      console.error('[Voice] Install failed:', err)
      outcome = { state: 'failed', errorCode: failure.code ?? 'UNKNOWN', errorDetails: failure.details ?? {} }
    }
  } finally {
    installAbort = null
  }
  if (!skipInstallRecovery) {
    install = { state: 'installing', phase: 'starting' }
    notifyStatusChanged()
    await startVoice(voiceDataDir).catch(err => console.error('[Voice] Startup after install failed:', err))
    if (installed && supervisor !== null && latestState?.phase === 'running') {
      await removeStaleVoiceVersions().catch(err => console.error('[Voice] Failed to remove old voice versions:', err))
    }
  }
  install = outcome
  notifyStatusChanged()
}

export function startInstall(): void {
  if (install.state === 'installing' || mode !== 'normal') {
    throw new VoiceOperationError(409, ERROR_CODES.VOICE_BUSY)
  }
  const manifest = resolveManifestUrl()
  if (manifest === null) throw new VoiceOperationError(503, ERROR_CODES.VOICE_INSTALL_UNCONFIGURED)
  const controller = new AbortController()
  installAbort = controller
  skipInstallRecovery = false
  install = { state: 'installing' }
  notifyStatusChanged()
  installTask = runInstall(manifest, controller.signal).catch(err => console.error('[Voice] Install task error:', err))
}

export async function waitForInstall(): Promise<void> {
  await installTask
}

export async function reloadHotwords(): Promise<'sent' | 'deferred'> {
  if (!supervisor || latestState?.phase !== 'running' || hotwordsRole === null) return 'deferred'
  const url = `/v1/hotwords/reload?path=${encodeURIComponent(hotwordsPath())}&role=${encodeURIComponent(hotwordsRole)}`
  try {
    await supervisor.call('POST', url)
  } catch (err) {
    console.error('[Voice] 热词表重新载入失败', err)
    throw err
  }
  return 'sent'
}

function copyDefaultLists(): void {
  for (const name of ['recognition-hotwords.txt', 'text-rules.txt']) {
    try {
      fs.copyFileSync(path.join(VOICE_DEFAULTS_DIR, name), path.join(voiceDataDir, name), fs.constants.COPYFILE_EXCL)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') console.error(`[Voice] 默认文件 ${name} 复制失败`, err)
    }
  }
}

async function reloadVoiceList(current: VoiceAgentSupervisor, endpoint: string, fileName: string, label: string): Promise<void> {
  if (supervisor !== current || latestState?.phase !== 'running') return
  try {
    await current.call('POST', `/v1/${endpoint}/reload?path=${encodeURIComponent(path.join(voiceDataDir, fileName))}`)
  } catch (err) {
    if ((err as { status?: unknown }).status === 404) return
    console.error(`[Voice] ${label}重新载入失败`, err)
  }
}

async function onAgentRunning(): Promise<void> {
  const current = supervisor
  if (!current) return
  try {
    await ensureSharedSection(fs.readFileSync(path.join(VOICE_DEFAULTS_DIR, 'hotwords-shared.txt'), 'utf-8'))
  } catch (err) {
    if (supervisor === current) console.error('[Voice] 错写表公用段写入失败', err)
  }
  if (supervisor !== current) return
  copyDefaultLists()
  await reloadHotwords().catch(() => {})
  await reloadVoiceList(current, 'recognition-hotwords', 'recognition-hotwords.txt', '识别热词表')
  await reloadVoiceList(current, 'text-rules', 'text-rules.txt', '文字规则表')
}

export function setHotwordsRole(presetId: string): void {
  hotwordsRole = presetId
  reloadHotwords().catch(() => {})
}

export function cancelInstall(): void {
  installAbort?.abort()
}

export async function cancelInstallForShutdown(): Promise<void> {
  skipInstallRecovery = true
  cancelInstall()
  await installTask
}

export async function stopVoice(): Promise<void> {
  const current = supervisor
  const running = agentRunningTask
  supervisor = null
  resetState()
  if (current) {
    try {
      await current.stop()
    } catch (err) {
      console.error('[Voice] Failed to stop voice agent:', err)
    }
  }
  await running
}
