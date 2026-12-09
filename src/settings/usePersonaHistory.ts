// src/settings/usePersonaHistory.ts — 设置窗口「人设与模型」页人设历史版本的状态与操作：读取列表、查看、恢复、删除
// 用法：useCharacterPanel 调用 usePersonaHistory({ presetId, currentSystemPrompt, onPersonaReplaced })，把返回值的字段放进 panel 交给 PersonaModelPanel；PersonaModelPanel 用导出的 formatPersonaVersionTime / personaVersionPreview 显示；GET /presets/:id/persona-versions，POST /presets/:id/persona-versions/:versionId/restore，DELETE /presets/:id/persona-versions/:versionId
// 对应文件：src/settings/useCharacterPanel.ts / src/settings/PersonaModelPanel.tsx / src/settings/personaDiff.ts / services/core/routes/presets.ts
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppState } from '../../shared/types/index.js'
import { CORE_URL } from '../coreUrl.js'
import { diffPersona } from './personaDiff.js'

export interface PersonaVersion {
  id: number
  createdAt: number
  source: 'manual' | 'autoconfig' | 'restore'
  systemPrompt: string
}

type HistoryLoad = 'loading' | 'ready' | 'failed'

type HistoryRowKind = 'view' | 'restoreConfirm' | 'restoreApply' | 'restoreSaving' | 'deleteConfirm' | 'deleteBusy'

const PREVIEW_LENGTH = 50

export function formatPersonaVersionTime(createdAt: number): string {
  const d = new Date(createdAt)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function personaVersionPreview(systemPrompt: string): string {
  const chars = Array.from(systemPrompt)
  return chars.length > PREVIEW_LENGTH ? `${chars.slice(0, PREVIEW_LENGTH).join('')}…` : systemPrompt
}

interface UsePersonaHistoryArgs {
  presetId: string | undefined
  currentSystemPrompt: string
  onPersonaReplaced: (state: AppState, applyNow: boolean) => void
}

export function usePersonaHistory({ presetId, currentSystemPrompt, onPersonaReplaced }: UsePersonaHistoryArgs) {
  const { i18n } = useTranslation()
  const [historyLoad, setHistoryLoad] = useState<HistoryLoad>('loading')
  const [historyVersions, setHistoryVersions] = useState<PersonaVersion[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyRowPanel, setHistoryRowPanel] = useState<{ id: number; kind: HistoryRowKind } | null>(null)
  const [historyRowError, setHistoryRowError] = useState<{ id: number; text: string } | null>(null)
  const presetIdRef = useRef(presetId)
  const loadControllerRef = useRef<AbortController | null>(null)
  const actionControllerRef = useRef<AbortController | null>(null)

  const loadHistory = useCallback((targetPresetId: string) => {
    loadControllerRef.current?.abort()
    const controller = new AbortController()
    loadControllerRef.current = controller
    setHistoryLoad('loading')
    fetch(`${CORE_URL}/presets/${encodeURIComponent(targetPresetId)}/persona-versions`, { signal: controller.signal })
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then((body: { versions: PersonaVersion[] }) => {
        if (controller.signal.aborted) return
        setHistoryVersions(body.versions)
        setHistoryRowError(null)
        if (body.versions.length === 0) setHistoryOpen(false)
        setHistoryLoad('ready')
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        console.error('[PersonaModelPanel] 读取人设历史版本失败', targetPresetId, err)
        if (controller.signal.aborted) return
        setHistoryVersions([])
        setHistoryOpen(false)
        setHistoryLoad('failed')
      })
  }, [])

  const reloadHistory = useCallback(() => {
    const targetPresetId = presetIdRef.current
    if (targetPresetId) loadHistory(targetPresetId)
  }, [loadHistory])

  useEffect(() => {
    presetIdRef.current = presetId
    loadControllerRef.current?.abort()
    actionControllerRef.current?.abort()
    setHistoryLoad('loading')
    setHistoryVersions([])
    setHistoryOpen(false)
    setHistoryRowPanel(null)
    setHistoryRowError(null)
    if (presetId) loadHistory(presetId)
  }, [presetId, loadHistory])

  useEffect(() => {
    return () => {
      loadControllerRef.current?.abort()
      actionControllerRef.current?.abort()
    }
  }, [])

  const handleHistoryToggle = useCallback(() => {
    if (historyOpen) {
      setHistoryOpen(false)
      setHistoryRowPanel(null)
      setHistoryRowError(null)
    } else {
      setHistoryOpen(true)
    }
  }, [historyOpen])

  const handleHistoryView = useCallback((id: number) => {
    setHistoryRowError(null)
    setHistoryRowPanel(prev => (prev?.id === id && prev.kind === 'view' ? null : { id, kind: 'view' }))
  }, [])

  const handleHistoryRestoreStart = useCallback((id: number) => {
    setHistoryRowError(null)
    setHistoryRowPanel({ id, kind: 'restoreConfirm' })
  }, [])

  const handleHistoryRestoreConfirm = useCallback((id: number) => {
    setHistoryRowPanel({ id, kind: 'restoreApply' })
  }, [])

  const handleHistoryDeleteStart = useCallback((id: number) => {
    setHistoryRowError(null)
    setHistoryRowPanel({ id, kind: 'deleteConfirm' })
  }, [])

  const handleHistoryRowCancel = useCallback(() => {
    setHistoryRowPanel(null)
  }, [])

  const handleHistoryRestoreSend = useCallback(async (id: number, applyNow: boolean) => {
    const targetPresetId = presetIdRef.current
    if (!targetPresetId) return

    actionControllerRef.current?.abort()
    const controller = new AbortController()
    actionControllerRef.current = controller
    setHistoryRowPanel({ id, kind: 'restoreSaving' })

    try {
      const response = await fetch(`${CORE_URL}/presets/${encodeURIComponent(targetPresetId)}/persona-versions/${id}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ applyNow }),
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      const state: AppState = await response.json()
      if (controller.signal.aborted) return
      if (state.presetSnapshot?.presetId !== presetIdRef.current) return

      setHistoryRowPanel(null)
      onPersonaReplaced(state, applyNow)
      loadHistory(targetPresetId)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      console.error('[PersonaModelPanel] 恢复人设历史版本失败', targetPresetId, id, err)
      if (controller.signal.aborted || targetPresetId !== presetIdRef.current) return
      setHistoryRowPanel(null)
      setHistoryRowError({ id, text: i18n.t('恢复人设失败，请稍后重试') })
    }
  }, [onPersonaReplaced, loadHistory])

  const handleHistoryDeleteSend = useCallback(async (id: number) => {
    const targetPresetId = presetIdRef.current
    if (!targetPresetId) return

    actionControllerRef.current?.abort()
    const controller = new AbortController()
    actionControllerRef.current = controller
    setHistoryRowPanel({ id, kind: 'deleteBusy' })

    try {
      const response = await fetch(`${CORE_URL}/presets/${encodeURIComponent(targetPresetId)}/persona-versions/${id}`, {
        method: 'DELETE',
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      if (controller.signal.aborted) return

      setHistoryRowPanel(null)
      loadHistory(targetPresetId)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      console.error('[PersonaModelPanel] 删除人设历史版本失败', targetPresetId, id, err)
      if (controller.signal.aborted || targetPresetId !== presetIdRef.current) return
      setHistoryRowPanel(null)
      setHistoryRowError({ id, text: i18n.t('删除历史版本失败，请稍后重试') })
    }
  }, [loadHistory])

  const historyActionBusy = historyRowPanel?.kind === 'restoreSaving' || historyRowPanel?.kind === 'deleteBusy'
  const historyControlsDisabled = historyActionBusy || historyLoad === 'loading'

  const historyViewDiff = useMemo(() => {
    if (historyRowPanel?.kind !== 'view') return null
    const version = historyVersions.find(item => item.id === historyRowPanel.id)
    return version ? diffPersona(currentSystemPrompt, version.systemPrompt) : null
  }, [historyRowPanel, historyVersions, currentSystemPrompt])

  return {
    historyLoad,
    historyVersions,
    historyOpen,
    historyRowPanel,
    historyRowError,
    historyActionBusy,
    historyControlsDisabled,
    historyViewDiff,
    reloadHistory,
    handleHistoryToggle,
    handleHistoryView,
    handleHistoryRestoreStart,
    handleHistoryRestoreConfirm,
    handleHistoryDeleteStart,
    handleHistoryRowCancel,
    handleHistoryRestoreSend,
    handleHistoryDeleteSend,
  }
}
