// src/overlay/OverlayApp.tsx — 桌宠悬浮窗：按情绪与无聊/睡眠状态显示角色立绘，播放转场序列，处理点击唤出聊天窗口、拖动手柄与贴边悬停展开
// 用法：overlay/main.tsx 渲染 <OverlayApp />；GET /state、/characters/:id/manifest.json、/overlay/transition-chain，POST /internal/overlay-interaction，GET /events（emotion、preset-switched、preset-pet-display-changed），PATCH /presets/:id（右键菜单的缩放与形态动作）；调用 electronAPI 的桌宠相关方法
// 对应文件：src/overlay/portraitState.ts / src/overlay/transitionState.ts / src/overlay/edgeHoverState.ts / src/overlay/petMenu.ts / src/overlay/overlay.css / src/eventsWatchdog.ts / shared/portraitForm.ts / shared/transitionChain.ts / services/core/index.ts / services/core/routes/internal.ts / services/core/routes/transitionChain.ts / electron/main/index.ts（overlay:* IPC）
import React, { useEffect, useRef, useState } from 'react'
import { createWatchdogEventSource } from '../eventsWatchdog.js'
import type { AppState } from '../../shared/types/index.js'
import type { TransitionChainStep } from '../../shared/transitionChain.js'
import { resolveEffectiveForm } from '../../shared/portraitForm.js'
import type { PetScale } from '../../shared/portraitForm.js'
import './overlay.css'
import {
  type OverlayManifest,
  type PortraitFormName,
  type YState,
  computeOverlaySize,
  deriveY,
  fallbackFirstFile,
  nextThresholdInstant,
} from './portraitState.js'
import {
  type ResolvedTransitionStep,
  parseTransitionChain,
  type TransitionTrigger,
  resolveOverlayDisplayFile,
  resolveTransitionSteps,
  selectTransitionTrigger,
  shouldPlayFallAsleep,
} from './transitionState.js'
import {
  type EdgeHoverState,
  INITIAL_EDGE_HOVER_STATE,
  EDGE_HOVER_LEAVE_DEBOUNCE_MS,
  onEdgeHoverEnter,
  onEdgeHoverLeave,
  onEdgeHoverDebounceElapsed,
  resetEdgeHoverOnPresenceLeftEdge,
  edgeHoverExpandedChanged,
  isDragHandleSuppressedByEdge,
} from './edgeHoverState.js'

import { buildMenuState, resolveMenuActionPatch } from './petMenu.js'
import type { PetScalePair } from './petMenu.js'
import type { OverlayMenuAction } from '../electron-api.js'

import { CORE_URL, resolveAssetUrl } from '../coreUrl.js'

const CLICK_DISPLACEMENT_THRESHOLD_PX = 5
const TRANSITION_CHAIN_TIMEOUT_MS = 500
const HANDLE_DRAG_THRESHOLD_PX = 4

interface EmotionEventPayload {
  self?: { label: string; intensity: number } | null
  perceived_user?: unknown
  sessionId: string
  explicitSleep: boolean
}

type PetPresence = 'ACTIVE' | 'AMBIENT' | 'EDGE' | 'HIDDEN'
interface DesktopPresencePayload {
  presence: PetPresence
  edgeSide: 'left' | 'right' | null
  handleSuppressed: boolean
  collapsed: boolean
  clickThrough: boolean
}

export function OverlayApp() {
  const [characterId, setCharacterId] = useState<string | null>(null)
  const [file, setFile] = useState<string | null>(null)
  const [isLocked, setIsLocked] = useState(false)
  const [currentForm, setCurrentForm] = useState<PortraitFormName>('pixel')
  const manifestRef = useRef<OverlayManifest | undefined>(undefined)
  const formRef = useRef<PortraitFormName>('pixel')
  const presetIdRef = useRef<string | null>(null)
  const petScaleRef = useRef<PetScalePair | null>(null)
  const sizedKeyRef = useRef<string | null>(null)
  const yRef = useRef<YState>(null)
  const xRef = useRef<string | undefined>(undefined)
  const ownSessionIdRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const loadGenRef = useRef(0)
  const transitionFileRef = useRef<string | null>(null)
  const transitionInProgressRef = useRef<TransitionTrigger | null>(null)
  const transitionLockedRef = useRef(false)
  const transitionIdRef = useRef(0)
  const transitionStepsRef = useRef<ResolvedTransitionStep[]>([])
  const transitionStepIndexRef = useRef(0)
  const characterIdRef = useRef<string | null>(null)
  const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const mouseDownPosRef = useRef<{ x: number; y: number } | null>(null)
  const isDraggingRef = useRef(false)
  const dragStartYRef = useRef<YState>(null)

  const [isHandleVisible, setIsHandleVisible] = useState(false)
  const [isDragHandleSuppressed, setIsDragHandleSuppressed] = useState(false)
  const handleHideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pointerOverPetRef = useRef(false)
  const handlePressRef = useRef<{ x: number; y: number; pointerId: number } | null>(null)

  const [collapsed, setCollapsed] = useState(false)
  const [clickThrough, setClickThrough] = useState(false)
  const presenceRef = useRef<DesktopPresencePayload>({ presence: 'AMBIENT', edgeSide: null, handleSuppressed: false, collapsed: false, clickThrough: false })
  const edgeHoverStateRef = useRef<EdgeHoverState>(INITIAL_EDGE_HOVER_STATE)
  const edgeHoverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  function applyEdgeHoverState(next: EdgeHoverState) {
    const previous = edgeHoverStateRef.current
    edgeHoverStateRef.current = next
    if (edgeHoverExpandedChanged(previous, next)) {
      window.electronAPI.requestOverlayEdgeHover(next.expanded)
    }
    setIsDragHandleSuppressed(isDragHandleSuppressedByEdge(presenceRef.current.handleSuppressed, next.expanded))
  }

  function scheduleEdgeHoverCollapse(collapseAt: number) {
    if (edgeHoverTimerRef.current !== undefined) {
      clearTimeout(edgeHoverTimerRef.current)
    }
    edgeHoverTimerRef.current = setTimeout(() => {
      edgeHoverTimerRef.current = undefined
      applyEdgeHoverState(onEdgeHoverDebounceElapsed(edgeHoverStateRef.current, Date.now()))
    }, Math.max(0, collapseAt - Date.now()))
  }

  function handleEdgeHoverEnter() {
    if (presenceRef.current.presence !== 'EDGE') return
    if (edgeHoverTimerRef.current !== undefined) {
      clearTimeout(edgeHoverTimerRef.current)
      edgeHoverTimerRef.current = undefined
    }
    applyEdgeHoverState(onEdgeHoverEnter(edgeHoverStateRef.current))
  }

  function handleEdgeHoverLeave() {
    if (presenceRef.current.presence !== 'EDGE') return
    if (!edgeHoverStateRef.current.expanded) return 
    const next = onEdgeHoverLeave(edgeHoverStateRef.current, Date.now(), EDGE_HOVER_LEAVE_DEBOUNCE_MS)
    edgeHoverStateRef.current = next 
    scheduleEdgeHoverCollapse(next.pendingCollapseAt!)
  }

  function scheduleThresholdCheck(lastAttentionAt: number | null) {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
    const next = nextThresholdInstant(lastAttentionAt, Date.now())
    if (next === null) return
    timerRef.current = setTimeout(() => loadCharacterAndPortrait(true), Math.max(0, next - Date.now()))
  }

  function abortTransition() {
    if (transitionTimerRef.current !== undefined) {
      clearTimeout(transitionTimerRef.current)
      transitionTimerRef.current = undefined
    }
    transitionIdRef.current++
    transitionFileRef.current = null
    transitionInProgressRef.current = null
    transitionLockedRef.current = false
    setIsLocked(false)
  }

  function applyCurrentDisplayFile() {
    setFile(resolveOverlayDisplayFile(manifestRef.current, formRef.current, transitionFileRef.current, isDraggingRef.current, yRef.current, xRef.current))
  }

  function sizeOverlayWindowOnce(id: string, form: PortraitFormName, manifest: OverlayManifest, scale: PetScale, allowDeferSwap: boolean): boolean {
    const key = `${id}|${form}|${scale}`
    const previousKey = sizedKeyRef.current
    if (previousKey === key) return false
    const sizingFile = fallbackFirstFile(manifest.portraits?.[form])
    if (sizingFile === null) return false
    sizedKeyRef.current = key
    const deferSwap = allowDeferSwap && !(previousKey !== null && previousKey.startsWith(`${id}|${form}|`))

    const swapIfCurrent = () => {
      if (deferSwap) applyCurrentDisplayFile()
    }
    const probe = new Image()
    probe.onload = () => {
      if (sizedKeyRef.current !== key) return
      if (probe.naturalWidth !== 0 && probe.naturalHeight !== 0) {
        const base = computeOverlaySize(form, probe.naturalWidth, probe.naturalHeight)
        window.electronAPI.setOverlaySize({ baseWidth: base.width, baseHeight: base.height, scale })
      }
      swapIfCurrent()
    }
    probe.onerror = () => {
      if (sizedKeyRef.current !== key) return
      swapIfCurrent()
    }
    probe.src = resolveAssetUrl(id, sizingFile)
    return deferSwap
  }

  function loadCharacterAndPortrait(calledByThresholdTimer: boolean) {
    const gen = ++loadGenRef.current
    const previousY = yRef.current

    fetch(`${CORE_URL}/state`)
      .then(r => r.json())
      .then((state: AppState) => {
        if (gen !== loadGenRef.current) return
        const id = state.presetSnapshot?.characterId
        if (!id) return
        setCharacterId(id)
        characterIdRef.current = id
        ownSessionIdRef.current = state.sessionId

        const savedForm = state.presetSnapshot?.displayConfig?.currentPortrait ?? 'pixel'

        yRef.current = deriveY({
          lastAttentionAt: state.lastAttentionAt,
          explicitSleep: state.explicitSleep,
          now: Date.now(),
        })
        xRef.current = state.emotion?.self?.label
        scheduleThresholdCheck(state.lastAttentionAt)

        return fetch(`${CORE_URL}/characters/${encodeURIComponent(id)}/manifest.json`)
          .then(r => r.json())
          .then((manifest: OverlayManifest) => {
            if (gen !== loadGenRef.current) return
            const form = resolveEffectiveForm(savedForm, manifest.portraits) ?? savedForm
            if (form !== formRef.current) {
              formRef.current = form
              setCurrentForm(form)
              abortTransition()
            }
            manifestRef.current = manifest
            presetIdRef.current = state.presetSnapshot?.presetId ?? null
            petScaleRef.current = state.presetSnapshot?.displayConfig?.petScale ?? null
            const playFallAsleep = shouldPlayFallAsleep({
              calledByThresholdTimer,
              previousY,
              nextY: yRef.current,
              explicitSleep: state.explicitSleep,
            })
            const swapDeferred = sizeOverlayWindowOnce(id, form, manifest, petScaleRef.current?.[form] ?? 1, !playFallAsleep)
            if (playFallAsleep) {
              startTransition('fall-asleep')
              return
            }
            if (!swapDeferred) applyCurrentDisplayFile()
          })
      })
      .catch(() => {
      })
  }

  function playTransitionStep(steps: ResolvedTransitionStep[], index: number) {
    if (index >= steps.length) {
      endTransition()
      return
    }
    const step = steps[index]
    const transitionId = transitionIdRef.current
    const id = characterIdRef.current
    let decoded: Promise<void>
    if (id === null) {
      decoded = Promise.reject(new Error('no character'))
    } else {
      const image = new Image()
      image.src = resolveAssetUrl(id, step.file)
      decoded = image.decode()
    }
    decoded.then(
      () => {
        if (transitionId !== transitionIdRef.current) return
        transitionStepsRef.current = steps
        transitionStepIndexRef.current = index
        transitionFileRef.current = step.file
        setFile(step.file)
        transitionTimerRef.current = setTimeout(() => playTransitionStep(steps, index + 1), step.durationMs)
      },
      () => {
        if (transitionId !== transitionIdRef.current) return
        playTransitionStep(steps, index + 1)
      },
    )
  }

  function endTransition() {
    if (transitionTimerRef.current !== undefined) {
      clearTimeout(transitionTimerRef.current)
      transitionTimerRef.current = undefined
    }
    transitionIdRef.current++
    transitionFileRef.current = null
    transitionInProgressRef.current = null
    transitionLockedRef.current = false
    setIsLocked(false)
    loadCharacterAndPortrait(false)
  }

  function fetchTransitionChain(trigger: TransitionTrigger): Promise<TransitionChainStep[]> {
    const id = characterIdRef.current
    if (id === null) return Promise.resolve([])
    const query = `characterId=${encodeURIComponent(id)}&trigger=${encodeURIComponent(trigger)}&form=${formRef.current}`
    return fetch(`${CORE_URL}/overlay/transition-chain?${query}`, { signal: AbortSignal.timeout(TRANSITION_CHAIN_TIMEOUT_MS) })
      .then(r => r.json())
      .then(parseTransitionChain)
      .catch(() => [])
  }

  function handleTransitionImageError() {
    if (transitionFileRef.current === null) return
    if (transitionTimerRef.current !== undefined) {
      clearTimeout(transitionTimerRef.current)
      transitionTimerRef.current = undefined
    }
    playTransitionStep(transitionStepsRef.current, transitionStepIndexRef.current + 1)
  }

  function startTransition(trigger: TransitionTrigger) {
    if (trigger === 'fall-asleep' && transitionLockedRef.current) {
      return
    }

    if (transitionTimerRef.current !== undefined) {
      clearTimeout(transitionTimerRef.current)
      transitionTimerRef.current = undefined
    }
    const transitionId = ++transitionIdRef.current
    transitionFileRef.current = null
    transitionInProgressRef.current = trigger
    transitionLockedRef.current = trigger !== 'fall-asleep'
    setIsLocked(transitionLockedRef.current)

    fetchTransitionChain(trigger).then(chain => {
      if (transitionId !== transitionIdRef.current) return
      playTransitionStep(resolveTransitionSteps(chain), 0)
    })
  }

  function scheduleHandleHide() {
    if (handleHideTimerRef.current !== undefined) {
      clearTimeout(handleHideTimerRef.current)
    }
    handleHideTimerRef.current = setTimeout(() => {
      handleHideTimerRef.current = undefined
      if (isDraggingRef.current) return 
      setIsHandleVisible(false)
    }, 400)
  }

  function handlePortraitMouseEnter() {
    pointerOverPetRef.current = true
    if (handleHideTimerRef.current !== undefined) {
      clearTimeout(handleHideTimerRef.current)
      handleHideTimerRef.current = undefined
    }
    setIsHandleVisible(true)
    handleEdgeHoverEnter()
  }

  function handlePortraitMouseLeave() {
    pointerOverPetRef.current = false
    scheduleHandleHide()
    handleEdgeHoverLeave()
  }

  function clearHandlePress(target: Element) {
    const press = handlePressRef.current
    handlePressRef.current = null
    if (press && target.hasPointerCapture(press.pointerId)) {
      target.releasePointerCapture(press.pointerId)
    }
  }

  function handleDragHandlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      handlePressRef.current = null
      return
    }
    if (transitionLockedRef.current || isDragHandleSuppressed) {
      handlePressRef.current = null
      return
    }
    event.preventDefault()
    handlePressRef.current = { x: event.screenX, y: event.screenY, pointerId: event.pointerId }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function handleDragHandlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const press = handlePressRef.current
    if (!press || press.pointerId !== event.pointerId) return
    if ((event.buttons & 1) === 0) {
      clearHandlePress(event.currentTarget)
      return
    }
    if (Math.hypot(event.screenX - press.x, event.screenY - press.y) >= HANDLE_DRAG_THRESHOLD_PX) {
      clearHandlePress(event.currentTarget)
      if (transitionLockedRef.current || isDragHandleSuppressed) return
      window.electronAPI.startOverlayDrag()
    }
  }

  function handleDragHandlePointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    clearHandlePress(event.currentTarget)
  }

  function liveMenuInput() {
    return { presetId: presetIdRef.current, form: formRef.current, manifest: manifestRef.current, petScale: petScaleRef.current }
  }

  function currentMenuState() {
    return buildMenuState(liveMenuInput())
  }

  function handleContextMenu(event: React.MouseEvent) {
    event.preventDefault()
    window.electronAPI.openOverlayContextMenu(currentMenuState())
  }

  function handleMenuAction(action: OverlayMenuAction) {
    const patch = resolveMenuActionPatch(action, liveMenuInput())
    if (!patch) return
    fetch(`${CORE_URL}/presets/${encodeURIComponent(patch.presetId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayConfig: patch.displayConfig }),
    })
      .then(async response => {
        if (!response.ok) {
          console.error('[PetMenu] Core rejected preset display config patch:', response.status, await response.text().catch(() => ''))
        }
      })
      .catch(err => {
        console.error('[PetMenu] Failed to patch preset display config:', err)
      })
  }

  function handleMouseDown(event: React.MouseEvent) {
    mouseDownPosRef.current = { x: event.clientX, y: event.clientY }
  }

  function handlePortraitClick(event: React.MouseEvent) {
    const start = mouseDownPosRef.current
    mouseDownPosRef.current = null
    if (start) {
      const displaced = Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_DISPLACEMENT_THRESHOLD_PX
      if (displaced) return 
    }

    if (transitionLockedRef.current) return

    window.electronAPI.activateFromOverlay()

    if (transitionInProgressRef.current === 'fall-asleep') {
      if (transitionTimerRef.current !== undefined) {
        clearTimeout(transitionTimerRef.current)
        transitionTimerRef.current = undefined
      }
      transitionIdRef.current++
      transitionInProgressRef.current = null
      transitionFileRef.current = null

      fetch(`${CORE_URL}/internal/overlay-interaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'portrait-click' }),
      }).catch(() => {})

      const now = Date.now()
      yRef.current = deriveY({ lastAttentionAt: now, explicitSleep: false, now })
      scheduleThresholdCheck(now)
      setFile(resolveOverlayDisplayFile(manifestRef.current, formRef.current, null, isDraggingRef.current, yRef.current, xRef.current))
      return
    }

    if (yRef.current === 'boredom-idle' || yRef.current === 'sleeping') {
      const trigger = selectTransitionTrigger(yRef.current)
      fetch(`${CORE_URL}/internal/overlay-interaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'portrait-click' }),
      }).catch(() => {})

      const now = Date.now()
      yRef.current = deriveY({ lastAttentionAt: now, explicitSleep: false, now })
      scheduleThresholdCheck(now)

      startTransition(trigger)
    }
  }

  function handleDragStart() {
    if (transitionInProgressRef.current === 'fall-asleep') {
      if (transitionTimerRef.current !== undefined) {
        clearTimeout(transitionTimerRef.current)
        transitionTimerRef.current = undefined
      }
      transitionIdRef.current++
      transitionInProgressRef.current = null
      transitionFileRef.current = null
      yRef.current = null
    }

    dragStartYRef.current = yRef.current
    isDraggingRef.current = true
    setFile(resolveOverlayDisplayFile(manifestRef.current, formRef.current, transitionFileRef.current, true, yRef.current, xRef.current))
  }

  function handleDragEnd() {
    isDraggingRef.current = false
    if (!pointerOverPetRef.current) scheduleHandleHide()
    const capturedY = dragStartYRef.current
    dragStartYRef.current = null

    fetch(`${CORE_URL}/internal/overlay-interaction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'drag-end' }),
    }).catch(() => {})

    const now = Date.now()
    yRef.current = deriveY({ lastAttentionAt: now, explicitSleep: false, now })
    scheduleThresholdCheck(now)

    startTransition(selectTransitionTrigger(capturedY))
  }

  useEffect(() => {
    loadCharacterAndPortrait(false)
    return () => {
      loadGenRef.current++
      transitionIdRef.current++
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current)
      }
      if (transitionTimerRef.current !== undefined) {
        clearTimeout(transitionTimerRef.current)
      }
      if (handleHideTimerRef.current !== undefined) {
        clearTimeout(handleHideTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState !== 'hidden') return
      pointerOverPetRef.current = false
      handlePressRef.current = null
      const wasDragging = isDraggingRef.current
      isDraggingRef.current = false
      dragStartYRef.current = null
      if (wasDragging) scheduleHandleHide()
      if (transitionInProgressRef.current !== null) {
        endTransition()
      } else if (wasDragging) {
        setFile(resolveOverlayDisplayFile(manifestRef.current, formRef.current, null, false, yRef.current, xRef.current))
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  useEffect(() => {
    const unsubscribeStart = window.electronAPI.onOverlayDragStart(handleDragStart)
    const unsubscribeEnd = window.electronAPI.onOverlayDragEnd(handleDragEnd)
    return () => {
      unsubscribeStart()
      unsubscribeEnd()
    }
  }, [])

  useEffect(() => {
    const unsubscribeRequested = window.electronAPI.onOverlayContextMenuRequested(() => {
      window.electronAPI.openOverlayContextMenu(currentMenuState())
    })
    const unsubscribeAction = window.electronAPI.onOverlayMenuAction(handleMenuAction)
    return () => {
      unsubscribeRequested()
      unsubscribeAction()
    }
  }, [])

  useEffect(() => {
    function handleDesktopPresenceChanged(payload: DesktopPresencePayload) {
      presenceRef.current = payload
      setCollapsed(payload.collapsed)
      setClickThrough(payload.clickThrough)
      if (payload.clickThrough) {
        pointerOverPetRef.current = false
        handlePressRef.current = null
      }
      if (payload.collapsed) {
        if (edgeHoverTimerRef.current !== undefined) {
          clearTimeout(edgeHoverTimerRef.current)
          edgeHoverTimerRef.current = undefined
        }
        applyEdgeHoverState(resetEdgeHoverOnPresenceLeftEdge())
        if (handleHideTimerRef.current !== undefined) {
          clearTimeout(handleHideTimerRef.current)
          handleHideTimerRef.current = undefined
        }
        setIsHandleVisible(false)
        pointerOverPetRef.current = false
        handlePressRef.current = null
      }
      if (payload.presence !== 'EDGE') {
        if (edgeHoverTimerRef.current !== undefined) {
          clearTimeout(edgeHoverTimerRef.current)
          edgeHoverTimerRef.current = undefined
        }
        edgeHoverStateRef.current = resetEdgeHoverOnPresenceLeftEdge()
      }
      setIsDragHandleSuppressed(isDragHandleSuppressedByEdge(payload.handleSuppressed, edgeHoverStateRef.current.expanded))
    }

    const unsubscribe = window.electronAPI.onDesktopPresenceChanged(handleDesktopPresenceChanged)
    window.electronAPI.notifyOverlayReady()

    return () => {
      unsubscribe()
      if (edgeHoverTimerRef.current !== undefined) {
        clearTimeout(edgeHoverTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    function handleEmotionEvent(event: MessageEvent) {
      try {
        const data: EmotionEventPayload = JSON.parse(event.data)

        if (ownSessionIdRef.current === null || data.sessionId !== ownSessionIdRef.current) return

        if ('self' in data) {
          xRef.current = data.self?.label
        }

        const now = Date.now()
        yRef.current = deriveY({ lastAttentionAt: now, explicitSleep: data.explicitSleep, now })
        scheduleThresholdCheck(now)
        dragStartYRef.current = null

        setFile(resolveOverlayDisplayFile(manifestRef.current, formRef.current, transitionFileRef.current, isDraggingRef.current, yRef.current, xRef.current))
      } catch {
      }
    }

    function handlePresetSwitchedEvent() {
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
      if (transitionTimerRef.current !== undefined) {
        clearTimeout(transitionTimerRef.current)
        transitionTimerRef.current = undefined
      }
      transitionIdRef.current++
      transitionFileRef.current = null
      transitionInProgressRef.current = null
      transitionLockedRef.current = false
      setIsLocked(false)
      isDraggingRef.current = false
      dragStartYRef.current = null
      if (handleHideTimerRef.current !== undefined) {
        clearTimeout(handleHideTimerRef.current)
        handleHideTimerRef.current = undefined
      }
      setIsHandleVisible(false)
      pointerOverPetRef.current = false
      handlePressRef.current = null
      manifestRef.current = undefined
      presetIdRef.current = null
      petScaleRef.current = null
      sizedKeyRef.current = null
      characterIdRef.current = null
      yRef.current = null
      xRef.current = undefined
      ownSessionIdRef.current = null
      setFile(null)
      loadCharacterAndPortrait(false)
    }

    const watchdog = createWatchdogEventSource({
      url: `${CORE_URL}/events`,
      listeners: {
        emotion: handleEmotionEvent,
        'preset-switched': handlePresetSwitchedEvent,
        'preset-pet-display-changed': () => loadCharacterAndPortrait(false),
      },
      onOpen: () => {
        loadCharacterAndPortrait(false)
      },
    })

    return () => {
      watchdog.close()
    }
  }, [])

  const src = file && characterId ? resolveAssetUrl(characterId, file) : null

  if (collapsed) {
    return (
      <div className="overlay-root overlay-root--collapsed">
        <div
          className="overlay-drag-handle overlay-drag-handle--collapsed"
          onContextMenu={handleContextMenu}
        />
      </div>
    )
  }

  return (
    <div className={`overlay-root${isLocked ? ' overlay-root--locked' : ''}`}>
      {src && (
        <img
          className={`overlay-portrait${currentForm === 'pixel' ? ' overlay-portrait--pixel' : ''}`}
          src={src}
          alt=""
          onMouseDown={handleMouseDown}
          onClick={handlePortraitClick}
          onError={handleTransitionImageError}
          onMouseEnter={handlePortraitMouseEnter}
          onMouseLeave={handlePortraitMouseLeave}
          onContextMenu={handleContextMenu}
        />
      )}
      {!clickThrough && (
        <div
          className={`overlay-drag-handle${
            isDragHandleSuppressed
              ? ' overlay-drag-handle--edge-suppressed'
              : isHandleVisible
                ? ' overlay-drag-handle--visible'
                : ''
          }`}
          onMouseEnter={handlePortraitMouseEnter}
          onMouseLeave={handlePortraitMouseLeave}
          onPointerDown={handleDragHandlePointerDown}
          onPointerMove={handleDragHandlePointerMove}
          onPointerUp={handleDragHandlePointerEnd}
          onPointerCancel={handleDragHandlePointerEnd}
          onLostPointerCapture={handleDragHandlePointerEnd}
          onContextMenu={handleContextMenu}
        />
      )}
    </div>
  )
}
