// src/settings/usePersonaConfig.ts — 设置窗口「人设与模型」页人设一键配置的状态与操作：查找角色、选角色、收集资料并生成、差异预览、保存
// 用法：useCharacterPanel 调用 usePersonaConfig({ presetId, currentSystemPrompt, onPersonaReplaced, reloadHistory })，把返回值的字段放进 panel 交给 PersonaModelPanel / PersonaConfigFlow / CharacterPanel，SettingsApp 读 personaConfigStatus 锁定导航；POST /presets/:id/persona-config/lookup、/presets/:id/persona-config/generate（SSE），PATCH /presets/:id
// 对应文件：src/settings/useCharacterPanel.ts / src/settings/PersonaConfigFlow.tsx / src/settings/PersonaModelPanel.tsx / src/settings/CharacterPanel.tsx / src/settings/SettingsApp.tsx / src/settings/personaDiff.ts / src/chat/sse.ts / services/core/routes/personaConfig.ts / services/core/routes/presets.ts / shared/types/index.ts
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AppState, PersonaConfigFailedEvent, PersonaConfigResult, PersonaConfigRunEvent, PersonaConfigSentence, PersonaConfigStep,
  PersonaConfigStepEvent, PersonaConfigStepState,
} from '../../shared/types/index.js'
import { CORE_URL } from '../coreUrl.js'
import { parseSSE } from '../chat/sse.js'
import { diffPersona, type PersonaDiffPart } from './personaDiff.js'

export interface PersonaConfigPage {
  title: string
  url: string
}

export interface PersonaConfigCandidate {
  main_name: string
  work: string
  source_summary: string
  pages: number[]
}

export type PersonaConfigLookup =
  | { kind: 'candidates'; candidates: PersonaConfigCandidate[]; personaMainName: string; work: string; pages: PersonaConfigPage[] }
  | { kind: 'names'; mainName: string | null; failed: boolean; work: string; pages: PersonaConfigPage[] }

export type PersonaConfigStatus = 'idle' | 'looking' | 'choosing' | 'generating' | 'reviewing' | 'confirmApply' | 'saving'

export interface PersonaConfigLookupRow {
  state: PersonaConfigStepState
  found: boolean
}

export interface PersonaConfigFailure {
  kind: 'step' | 'request'
  phase: 'lookup' | 'generate'
  noSources: boolean
}

interface PersonaConfigRequest {
  mainName: string
  work: string
}

export interface PersonaPreviewSegment {
  sentence: PersonaConfigSentence | null
  parts: PersonaDiffPart[]
}

export function buildPersonaPreview(oldText: string, result: PersonaConfigResult): PersonaPreviewSegment[] {
  const sentences = [...result.sentences].sort((a, b) => a.start - b.start)
  const segments: PersonaPreviewSegment[] = []
  const push = (sentence: PersonaConfigSentence | null, part: PersonaDiffPart) => {
    const last = segments[segments.length - 1]
    if (last && last.sentence === sentence) last.parts.push(part)
    else segments.push({ sentence, parts: [part] })
  }
  let pos = 0
  for (const part of diffPersona(oldText, result.persona)) {
    if (part.kind === 'removed') {
      push(sentences.find(s => s.start < pos && pos < s.end) ?? null, part)
      continue
    }
    let offset = 0
    while (offset < part.text.length) {
      const at = pos + offset
      const owner = sentences.find(s => s.start <= at && at < s.end) ?? null
      const next = owner ? owner.end : Math.min(Infinity, ...sentences.filter(s => s.start > at).map(s => s.start))
      const end = Math.min(part.text.length, next - pos)
      push(owner, { kind: part.kind, text: part.text.slice(offset, end) })
      offset = end
    }
    pos += part.text.length
  }
  return segments
}

interface UsePersonaConfigArgs {
  presetId: string | undefined
  currentSystemPrompt: string
  onPersonaReplaced: (state: AppState, applyNow: boolean) => void
  reloadHistory: () => void
}

export function usePersonaConfig({ presetId, currentSystemPrompt, onPersonaReplaced, reloadHistory }: UsePersonaConfigArgs) {
  const [status, setStatus] = useState<PersonaConfigStatus>('idle')
  const [lookupRow, setLookupRow] = useState<PersonaConfigLookupRow | null>(null)
  const [steps, setSteps] = useState<Partial<Record<PersonaConfigStep, PersonaConfigStepState>>>({})
  const [fetchProgress, setFetchProgress] = useState<{ done: number; total: number } | null>(null)
  const [lookup, setLookup] = useState<PersonaConfigLookup | null>(null)
  const [selected, setSelected] = useState<number | 'self' | null>(null)
  const [nameInput, setNameInput] = useState('')
  const [workInput, setWorkInput] = useState('')
  const [request, setRequest] = useState<PersonaConfigRequest | null>(null)
  const [runId, setRunId] = useState<string | null>(null)
  const [limit, setLimit] = useState<number | null>(null)
  const [compressOverBy, setCompressOverBy] = useState<number | null>(null)
  const [failure, setFailure] = useState<PersonaConfigFailure | null>(null)
  const [result, setResult] = useState<PersonaConfigResult | null>(null)
  const [saveError, setSaveError] = useState(false)
  const presetIdRef = useRef(presetId)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    presetIdRef.current = presetId
  }, [presetId])

  useEffect(() => {
    return () => {
      controllerRef.current?.abort()
    }
  }, [])

  const resetFlow = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
    setStatus('idle')
    setLookupRow(null)
    setSteps({})
    setFetchProgress(null)
    setLookup(null)
    setSelected(null)
    setNameInput('')
    setWorkInput('')
    setRequest(null)
    setRunId(null)
    setLimit(null)
    setCompressOverBy(null)
    setFailure(null)
    setResult(null)
    setSaveError(false)
  }, [])

  const startGenerate = useCallback(async (nextRequest: PersonaConfigRequest, resumeRunId: string | null) => {
    const targetPresetId = presetIdRef.current
    if (!targetPresetId) return

    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const isCurrent = () => !controller.signal.aborted && controllerRef.current === controller
    setRequest(nextRequest)
    setFailure(null)
    setStatus('generating')

    try {
      const response = await fetch(`${CORE_URL}/presets/${encodeURIComponent(targetPresetId)}/persona-config/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(resumeRunId ? { ...nextRequest, runId: resumeRunId } : nextRequest),
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      let generated: PersonaConfigResult | null = null
      let stepFailed = false
      for await (const { event, data } of parseSSE(response)) {
        if (!isCurrent()) return
        if (event === 'run') {
          const run = data as PersonaConfigRunEvent
          setRunId(run.runId)
          setLimit(run.limit)
        } else if (event === 'step') {
          const step = data as PersonaConfigStepEvent
          setSteps(prev => ({ ...prev, [step.step]: step.state }))
          if (step.step === 'fetch' && step.progress) setFetchProgress(step.progress)
          if (step.step === 'compress' && step.state === 'done') setCompressOverBy(step.overBy ?? null)
        } else if (event === 'failed') {
          const failed = data as PersonaConfigFailedEvent
          stepFailed = true
          setSteps(prev => ({ ...prev, [failed.step]: 'failed' }))
          setFailure({ kind: 'step', phase: 'generate', noSources: failed.noSources })
        } else if (event === 'result') {
          generated = data as PersonaConfigResult
        }
      }
      if (!isCurrent()) return
      if (generated) {
        setResult(generated)
        setSaveError(false)
        setStatus('reviewing')
        return
      }
      if (stepFailed) return
      throw new Error('stream ended without result or failed event')
    } catch (err) {
      if (!isCurrent()) return
      console.error('[PersonaConfig] 生成请求失败', targetPresetId, err)
      setSteps(prev => {
        const next = { ...prev }
        for (const key of Object.keys(next) as PersonaConfigStep[]) {
          if (next[key] === 'start') next[key] = 'failed'
        }
        return next
      })
      setFailure({ kind: 'request', phase: 'generate', noSources: false })
    }
  }, [])

  const runLookup = useCallback(async () => {
    const targetPresetId = presetIdRef.current
    if (!targetPresetId) return

    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const isCurrent = () => !controller.signal.aborted && controllerRef.current === controller
    setStatus('looking')
    setLookupRow({ state: 'start', found: false })
    setLookup(null)
    setSelected(null)
    setFailure(null)

    try {
      const response = await fetch(`${CORE_URL}/presets/${encodeURIComponent(targetPresetId)}/persona-config/lookup`, {
        method: 'POST',
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      let found: PersonaConfigLookup | null = null
      for await (const { event, data } of parseSSE(response)) {
        if (!isCurrent()) return
        if (event === 'result') found = data as PersonaConfigLookup
      }
      if (!isCurrent()) return
      if (!found) throw new Error('stream ended without result')

      setLookup(found)
      setLookupRow({ state: found.kind === 'names' && found.failed ? 'failed' : 'done', found: found.kind === 'candidates' })
      setNameInput(found.kind === 'candidates' ? found.personaMainName : found.mainName ?? '')
      setWorkInput(found.work)
      if (found.kind === 'candidates' && found.candidates.length === 1) {
        const candidate = found.candidates[0]
        void startGenerate({ mainName: candidate.main_name, work: candidate.work || found.work }, null)
        return
      }
      setSelected(found.kind === 'candidates' ? null : 'self')
      setStatus('choosing')
    } catch (err) {
      if (!isCurrent()) return
      console.error('[PersonaConfig] 查找角色请求失败', targetPresetId, err)
      setLookupRow(prev => (prev?.state === 'start' ? { ...prev, state: 'failed' } : prev))
      setFailure({ kind: 'request', phase: 'lookup', noSources: false })
    }
  }, [startGenerate])

  const handlePersonaConfigStart = useCallback(() => {
    resetFlow()
    void runLookup()
  }, [resetFlow, runLookup])

  const handlePersonaConfigNext = useCallback(() => {
    if (!lookup || selected === null) return
    let nextRequest: PersonaConfigRequest
    if (selected === 'self') {
      nextRequest = { mainName: nameInput.trim(), work: workInput.trim() }
    } else {
      if (lookup.kind !== 'candidates') return
      const candidate = lookup.candidates[selected]
      nextRequest = { mainName: candidate.main_name, work: candidate.work || lookup.work }
    }
    if (!nextRequest.mainName) return
    setSteps({})
    setFetchProgress(null)
    setRunId(null)
    setLimit(null)
    setCompressOverBy(null)
    void startGenerate(nextRequest, null)
  }, [lookup, selected, nameInput, workInput, startGenerate])

  const handlePersonaConfigRetry = useCallback(() => {
    if (!failure) return
    if (failure.phase === 'lookup') {
      setLookupRow(null)
      setLookup(null)
      void runLookup()
      return
    }
    if (!request) return
    if (runId) {
      setSteps(prev => {
        const next = { ...prev }
        for (const key of Object.keys(next) as PersonaConfigStep[]) {
          if (next[key] === 'failed') delete next[key]
        }
        return next
      })
    } else {
      setSteps({})
      setFetchProgress(null)
      setCompressOverBy(null)
    }
    setFailure(null)
    void startGenerate(request, runId)
  }, [failure, request, runId, runLookup, startGenerate])

  const handlePersonaConfigSaveClick = useCallback(() => {
    setSaveError(false)
    setStatus('confirmApply')
  }, [])

  const handlePersonaConfigConfirmCancel = useCallback(() => {
    setStatus('reviewing')
  }, [])

  const handlePersonaConfigSend = useCallback(async (applyNow: boolean) => {
    const targetPresetId = presetIdRef.current
    if (!targetPresetId || !result) return

    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setStatus('saving')
    setSaveError(false)

    try {
      const response = await fetch(`${CORE_URL}/presets/${encodeURIComponent(targetPresetId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ systemPrompt: result.persona, systemPromptSource: 'autoconfig', applyNow }),
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const state: AppState = await response.json()
      if (controller.signal.aborted || controllerRef.current !== controller) return

      resetFlow()
      if (state.presetSnapshot?.presetId === presetIdRef.current) onPersonaReplaced(state, applyNow)
      reloadHistory()
    } catch (err) {
      if (controller.signal.aborted || controllerRef.current !== controller) return
      console.error('[PersonaConfig] 保存人设失败', targetPresetId, err)
      setSaveError(true)
      setStatus('reviewing')
    }
  }, [result, resetFlow, onPersonaReplaced, reloadHistory])

  const personaConfigPreview = useMemo(
    () => (result ? buildPersonaPreview(currentSystemPrompt, result) : null),
    [result, currentSystemPrompt]
  )

  return {
    personaConfigStatus: status,
    personaConfigLookupRow: lookupRow,
    personaConfigSteps: steps,
    personaConfigFetchProgress: fetchProgress,
    personaConfigLookup: lookup,
    personaConfigSelected: selected,
    setPersonaConfigSelected: setSelected,
    personaConfigNameInput: nameInput,
    setPersonaConfigNameInput: setNameInput,
    personaConfigWorkInput: workInput,
    setPersonaConfigWorkInput: setWorkInput,
    personaConfigLimit: limit,
    personaConfigCompressOverBy: compressOverBy,
    personaConfigFailure: failure,
    personaConfigResult: result,
    personaConfigSaveError: saveError,
    personaConfigPreview,
    handlePersonaConfigStart,
    handlePersonaConfigNext,
    handlePersonaConfigRetry,
    handlePersonaConfigCancel: resetFlow,
    handlePersonaConfigSaveClick,
    handlePersonaConfigConfirmCancel,
    handlePersonaConfigSend,
  }
}
