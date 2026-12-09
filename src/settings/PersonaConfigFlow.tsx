// src/settings/PersonaConfigFlow.tsx — 人设一键配置的展开区：进度行、选角色、差异预览与依据浮层、保存确认
// 用法：PersonaModelPanel 在人设栏下方渲染 <PersonaConfigFlow panel={useCharacterPanel 的返回值} />；来源链接调 window.electronAPI.openExternalLink
// 对应文件：src/settings/PersonaModelPanel.tsx / src/settings/usePersonaConfig.ts / src/settings/useCharacterPanel.ts / src/settings/RoleConfigStepRow.tsx / src/settings/settings.css / src/electron-api.d.ts
import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PersonaConfigSentence } from '../../shared/types/index.js'
import type { CharacterPanelModel } from './useCharacterPanel'
import { RoleConfigStepRow, type RoleConfigRowState } from './RoleConfigStepRow.js'
import type { PersonaConfigPage } from './usePersonaConfig.js'

const SUMMARY_LENGTH = 100
const HOVER_CLOSE_DELAY_MS = 150

function truncateSummary(text: string): string {
  const chars = Array.from(text)
  return chars.length > SUMMARY_LENGTH ? `${chars.slice(0, SUMMARY_LENGTH).join('')}…` : text
}

function openLink(url: string): void {
  window.electronAPI.openExternalLink(url).catch(() => {})
}

function LinkButton({ title, url }: PersonaConfigPage) {
  return (
    <button type="button" className="character-panel__link-btn" onClick={() => openLink(url)}>
      {title || url}
    </button>
  )
}

function SentenceBasis({ sentence }: { sentence: PersonaConfigSentence }) {
  const { t } = useTranslation()
  if (sentence.basis === 'persona') return <div>{t('来自现有人设')}</div>
  if (sentence.basis === 'rules') return <div>{t('来自内置通用规则')}</div>
  return (
    <>
      {sentence.facts.map((fact, i) => (
        <div key={i} className="character-panel__persona-config-fact">
          <div>{fact.text}</div>
          {fact.sources.map((source, j) => (
            <div key={j} className="character-panel__hint">
              {source.url ? <LinkButton title={source.title} url={source.url} /> : <span>{source.title}</span>}
              <div>{source.excerpt}</div>
            </div>
          ))}
        </div>
      ))}
    </>
  )
}

interface PersonaConfigFlowProps {
  panel: CharacterPanelModel
}

export function PersonaConfigFlow({ panel }: PersonaConfigFlowProps) {
  const { t } = useTranslation()
  const {
    personaConfigStatus: status, personaConfigLookupRow: lookupRow, personaConfigSteps: steps,
    personaConfigFetchProgress: fetchProgress, personaConfigLookup: lookup, personaConfigSelected: selected,
    setPersonaConfigSelected, personaConfigNameInput: nameInput, setPersonaConfigNameInput,
    personaConfigWorkInput: workInput, setPersonaConfigWorkInput, personaConfigLimit: limit,
    personaConfigCompressOverBy: compressOverBy, personaConfigFailure: failure, personaConfigResult: result,
    personaConfigSaveError: saveError, personaConfigPreview: preview, handlePersonaConfigNext,
    handlePersonaConfigRetry, handlePersonaConfigCancel, handlePersonaConfigSaveClick,
    handlePersonaConfigConfirmCancel, handlePersonaConfigSend,
  } = panel
  const [hover, setHover] = useState<{ index: number; top: number } | null>(null)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelHoverClose = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }

  const scheduleHoverClose = () => {
    cancelHoverClose()
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null
      setHover(null)
    }, HOVER_CLOSE_DELAY_MS)
  }

  const showHover = (index: number, element: HTMLElement) => {
    cancelHoverClose()
    const container = previewRef.current
    const rects = element.getClientRects()
    const last = rects[rects.length - 1]
    if (!container || !last) return
    setHover({ index, top: last.bottom - container.getBoundingClientRect().top })
  }

  useEffect(() => cancelHoverClose, [])

  const reviewing = status === 'reviewing' || status === 'confirmApply' || status === 'saving'

  const collectChildren = [
    { key: 'search', state: steps.search, texts: { start: t('正在搜索资料...'), done: t('资料搜索已完成'), failed: t('资料搜索失败') } },
    {
      key: 'fetch',
      state: steps.fetch,
      texts: {
        start: fetchProgress ? t('正在读取网页（{{done}}/{{total}}）...', fetchProgress) : t('正在读取网页...'),
        done: t('网页读取已完成'),
        failed: t('网页读取失败'),
      },
    },
    { key: 'archive', state: steps.archive, texts: { start: t('正在归档资料...'), done: t('资料归档已完成'), failed: t('资料归档失败') } },
  ]
  const collectStates = collectChildren.map(item => item.state)
  const collectState: RoleConfigRowState | undefined = collectStates.includes('failed')
    ? 'failed'
    : steps.archive === 'done' ? 'done' : collectStates.some(state => state !== undefined) ? 'start' : undefined
  const afterRows = [
    { key: 'generate', state: steps.generate, texts: { start: t('正在生成人设...'), done: t('人设生成已完成'), failed: t('人设生成失败') } },
    {
      key: 'compress',
      state: steps.compress,
      texts: {
        start: t('正在压缩人设...'),
        done: compressOverBy === null ? t('人设已压缩到 {{limit}} 字以内', { limit }) : t('人设已尽量压缩'),
        failed: t('人设压缩失败'),
      },
    },
    { key: 'verify', state: steps.verify, texts: { start: t('正在校验人设...'), done: t('人设校验已完成'), failed: t('人设校验失败') } },
  ]
  const candidates = lookup?.kind === 'candidates' ? lookup.candidates : []
  const pages = lookup?.pages ?? []
  const nextDisabled = selected === null || (selected === 'self' && nameInput.trim() === '')
  const hoverSentence = hover !== null ? preview?.[hover.index]?.sentence ?? null : null

  return (
    <div className="character-panel__role-config">
      {(lookupRow || collectState || afterRows.some(row => row.state)) && (
        <div className="character-panel__role-config-list">
          {lookupRow && (
            <RoleConfigStepRow
              state={lookupRow.state}
              texts={{
                start: t('正在查找角色...'),
                done: lookupRow.found ? t('已找到角色') : t('没有找到对应的角色'),
                failed: t('查找角色失败'),
              }}
            />
          )}
          {collectState && (
            <>
              <RoleConfigStepRow
                state={collectState}
                texts={{ start: t('正在收集资料...'), done: t('资料收集已完成'), failed: t('资料收集失败') }}
              />
              {collectState !== 'done' && collectChildren.map(item => item.state && (
                <RoleConfigStepRow key={item.key} state={item.state} texts={item.texts} child />
              ))}
            </>
          )}
          {afterRows.map(item => item.state && (
            <RoleConfigStepRow key={item.key} state={item.state} texts={item.texts} />
          ))}
        </div>
      )}
      {status === 'choosing' && lookup && (
        <>
          {candidates.length >= 2 && (
            <div className="character-panel__role-config-list">
              {candidates.map((candidate, index) => (
                <label key={index} className="character-panel__role-config-option">
                  <input
                    type="radio"
                    name="persona-config-candidate"
                    checked={selected === index}
                    onChange={() => setPersonaConfigSelected(index)}
                  />
                  <span>
                    <span className="character-panel__name">{candidate.main_name}</span>
                    {candidate.work && <span className="character-panel__hint">{candidate.work}</span>}
                    <span className="character-panel__hint">{truncateSummary(candidate.source_summary)}</span>
                    {candidate.pages.map(n => pages[n - 1]).filter((page): page is PersonaConfigPage => page !== undefined).map((page, i) => (
                      <LinkButton key={i} title={page.title} url={page.url} />
                    ))}
                  </span>
                </label>
              ))}
              <label className="character-panel__role-config-option">
                <input
                  type="radio"
                  name="persona-config-candidate"
                  checked={selected === 'self'}
                  onChange={() => setPersonaConfigSelected('self')}
                />
                <span>{t('都不是，我自己填')}</span>
              </label>
            </div>
          )}
          {selected === 'self' && (
            <>
              {candidates.length === 0 && (
                <div className="character-panel__name">{t('没有找到对应的角色，请填写名字和作品')}</div>
              )}
              <div className="character-panel__row">
                <span className="character-panel__field-label">{t('名字')}</span>
                <input
                  className="character-panel__rename-input"
                  aria-label={t('名字')}
                  value={nameInput}
                  onChange={e => setPersonaConfigNameInput(e.target.value)}
                />
              </div>
              <div className="character-panel__row">
                <span className="character-panel__field-label">{t('作品')}</span>
                <input
                  className="character-panel__rename-input"
                  aria-label={t('作品')}
                  value={workInput}
                  onChange={e => setPersonaConfigWorkInput(e.target.value)}
                />
              </div>
            </>
          )}
          <div className="character-panel__row">
            <button className="rename-btn" onClick={handlePersonaConfigCancel}>{t('返回')}</button>
            <button className="rename-btn" onClick={handlePersonaConfigNext} disabled={nextDisabled}>{t('下一步')}</button>
          </div>
        </>
      )}
      {failure && (
        <div className="character-panel__error">
          {failure.kind === 'step'
            ? failure.noSources ? t('没有找到资料') : t('人设一键配置失败，详情见日志')
            : t('人设一键配置请求失败，请稍后重试')}
        </div>
      )}
      {(status === 'looking' || status === 'generating') && (
        <div className="character-panel__row">
          <button className="rename-btn" onClick={handlePersonaConfigCancel}>{t('返回')}</button>
          {failure && <button className="rename-btn" onClick={handlePersonaConfigRetry}>{t('重试')}</button>}
        </div>
      )}
      {reviewing && result && preview && (
        <>
          <div className="character-panel__name">{t('新人设预览')}</div>
          <div className="character-panel__hint">{t('绿色为新增，删除线为删去；鼠标移到句子上查看依据。')}</div>
          <div ref={previewRef} className="character-panel__persona-text character-panel__persona-config-preview">
            {preview.map((segment, index) => {
              const parts = segment.parts.map((part, j) => (
                <span
                  key={j}
                  className={part.kind === 'added' ? 'character-panel__diff-added' : part.kind === 'removed' ? 'character-panel__diff-removed' : undefined}
                >
                  {part.text}
                </span>
              ))
              if (!segment.sentence) return <React.Fragment key={index}>{parts}</React.Fragment>
              return (
                <span
                  key={index}
                  onMouseEnter={e => showHover(index, e.currentTarget)}
                  onMouseLeave={scheduleHoverClose}
                >
                  {parts}
                </span>
              )
            })}
            {hover && hoverSentence && (
              <div
                className="character-panel__persona-config-basis"
                style={{ top: hover.top }}
                onMouseEnter={cancelHoverClose}
                onMouseLeave={scheduleHoverClose}
              >
                <SentenceBasis sentence={hoverSentence} />
              </div>
            )}
          </div>
          <div className="character-panel__hint">
            {t('本次参考了 {{pages}} 个网页；删除了 {{conflicts}} 条互相矛盾的资料、{{removed}} 句模型自己生成、找不到来源的内容，详情见日志。', result.stats)}
          </div>
          {result.stats.overBy !== null && (
            <div className="character-panel__hint">{t('新人设比长度上限多 {{overBy}} 字，已尽量压缩。', { overBy: result.stats.overBy })}</div>
          )}
          {saveError && <div className="character-panel__error">{t('保存人设失败，请稍后重试')}</div>}
          {status === 'reviewing' && (
            <div className="character-panel__row">
              <button className="rename-btn" onClick={handlePersonaConfigCancel}>{t('放弃')}</button>
              <button className="rename-btn" onClick={handlePersonaConfigSaveClick}>{t('保存')}</button>
            </div>
          )}
          {status === 'confirmApply' && (
            <div className="character-panel__persona-confirm">
              <div>{t('现在就应用，还是下次生效？')}</div>
              <div className="character-panel__row">
                <button className="rename-btn" onClick={handlePersonaConfigConfirmCancel}>{t('取消')}</button>
                <button className="rename-btn" onClick={() => void handlePersonaConfigSend(false)}>{t('下次生效')}</button>
                <button className="rename-btn" onClick={() => void handlePersonaConfigSend(true)}>{t('立即应用')}</button>
              </div>
            </div>
          )}
          {status === 'saving' && (
            <div className="character-panel__persona-confirm">{t('保存中…')}</div>
          )}
        </>
      )}
    </div>
  )
}
