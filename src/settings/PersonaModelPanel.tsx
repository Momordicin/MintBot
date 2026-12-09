// src/settings/PersonaModelPanel.tsx — 设置窗口的「人设与模型」页
// 用法：SettingsApp 渲染 <PersonaModelPanel panel={useCharacterPanel 的返回值} />
// 对应文件：src/settings/SettingsApp.tsx / src/settings/useCharacterPanel.ts / src/settings/usePersonaHistory.ts / src/settings/PersonaConfigFlow.tsx / src/settings/ApiKeyField.tsx / src/settings/ModelNameField.tsx / src/errorText.ts / services/core/routes/models.ts
import React from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelConfig } from '../../shared/types/index.js'
import type { CharacterPanelModel } from './useCharacterPanel'
import { isErrorBody } from '../../shared/errorCodes.js'
import { CORE_URL } from '../coreUrl.js'
import { errorText } from '../errorText.js'
import { ApiKeyField, ENV_VAR, type ApiKeyLoadStatus, type ApiKeySummary, type ApiKeyTestResult, type KeyProvider } from './ApiKeyField.js'
import { ModelNameField } from './ModelNameField.js'
import { PersonaConfigFlow } from './PersonaConfigFlow.js'
import { formatPersonaVersionTime, personaVersionPreview, type PersonaVersion } from './usePersonaHistory.js'

interface PersonaModelPanelProps {
  panel: CharacterPanelModel
}

interface ModelRowProps {
  label: string
  type: ModelConfig['type']
  modelName: string
  presetId?: string
  purpose?: 'summary'
  customAvailable: boolean
  error: string | null
  keyProvider: KeyProvider | 'custom' | null
  keySummary: ApiKeySummary
  envDetected: boolean
  fromEnv: boolean
  keyInput: string
  keyEditing: boolean
  keyStatus: ApiKeyLoadStatus
  envStatus: ApiKeyLoadStatus
  onTypeChange: (type: ModelConfig['type']) => void
  onModelNameChange: (name: string) => void
  onKeyInputChange: (value: string) => void
  onKeyEditingChange: (editing: boolean) => void
  onFromEnvChange: (checked: boolean) => void
}

function ModelRow({
  label, type, modelName, presetId, purpose, customAvailable, error, keyProvider, keySummary, envDetected, fromEnv, keyInput, keyEditing,
  keyStatus, envStatus, onTypeChange, onModelNameChange, onKeyInputChange, onKeyEditingChange, onFromEnvChange,
}: ModelRowProps) {
  const { t, i18n } = useTranslation()
  const envKeyProvider = keyProvider !== null && keyProvider !== 'custom' ? keyProvider : null

  const testKey = async (): Promise<ApiKeyTestResult> => {
    const typed = keyInput.trim()
    try {
      const response = typed !== ''
        ? await fetch(`${CORE_URL}/models`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type, apiKey: typed }),
          })
        : await fetch(`${CORE_URL}/models?type=${type}${presetId ? `&presetId=${encodeURIComponent(presetId)}` : ''}${purpose ? `&purpose=${purpose}` : ''}${envKeyProvider ? `&fromEnv=${fromEnv ? 1 : 0}` : ''}`)
      if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` }
      const body: unknown = await response.json()
      return isErrorBody(body) ? { ok: false, reason: errorText(body, i18n.t) } : { ok: true }
    } catch {
      return { ok: false, reason: i18n.t('连不上服务，请检查网络') }
    }
  }

  return (
    <>
    <div className="model-config-panel__row" role="group" aria-label={label}>
      <span className="model-config-panel__row-label">{label}</span>
      <div className="model-config-panel__field model-config-panel__field--compact model-config-panel__field--provider">
        <select aria-label={t('类型')} value={type} onChange={e => onTypeChange(e.target.value as ModelConfig['type'])}>
          <option value="anthropic">Anthropic</option>
          <option value="openai">OpenAI</option>
          <option value="deepseek">DeepSeek</option>
          <option value="ollama">Ollama</option>
          {customAvailable && <option value="custom">{t('自定义服务')}</option>}
        </select>
      </div>
      <ModelNameField
        compact
        type={type}
        current={modelName}
        apiKey={keyProvider ? keyInput.trim() : ''}
        presetId={presetId}
        purpose={purpose}
        fromEnv={envKeyProvider !== null ? fromEnv : undefined}
        onChange={onModelNameChange}
      />
      {keyProvider && (
        <ApiKeyField
          compact
          summary={keySummary}
          keyStatus={keyStatus}
          keyInput={keyInput}
          onKeyInputChange={onKeyInputChange}
          editing={keyEditing}
          onEditingChange={onKeyEditingChange}
          env={envKeyProvider ? { envVar: ENV_VAR[envKeyProvider], detected: envDetected, fromEnv, status: envStatus, onChange: onFromEnvChange } : undefined}
          onTest={testKey}
        />
      )}
    </div>
    {error !== null && <div className="character-panel__error">{error}</div>}
    {purpose === 'summary' && (type === 'ollama' || type === 'custom') && (
      <div className="character-panel__hint">{t('内容较多或较复杂的整理建议使用线上模型')}</div>
    )}
    </>
  )
}

export function PersonaModelPanel({ panel }: PersonaModelPanelProps) {
  const { t } = useTranslation()
  const sourceText = (source: PersonaVersion['source']) => (
    source === 'manual' ? t('手动编辑') : source === 'autoconfig' ? t('人设一键配置') : t('恢复')
  )
  const {
    presetSnapshot, presets, personaError, systemPromptStep, systemPromptValue, setSystemPromptValue,
    systemPromptNotice, modelOverrideStep, useGlobalModel, setUseGlobalModel, overrideModelType,
    overrideModelName, setOverrideModelName, handleOverrideModelTypeChange, overrideKeyProvider, overrideKeySummary,
    overrideEnvDetected, overrideFromEnv, overrideKeyInput, setOverrideKeyInput, overrideKeyEditing,
    setOverrideKeyEditing, handleOverrideFromEnvChange, overrideKeysReady, modelKeysStatus, envStatus, retryModelKeys,
    loadEnvDetected, summarySameAsChat, setSummarySameAsChat, summaryModelType, summaryModelName, setSummaryModelName,
    handleSummaryModelTypeChange, summaryKeyProvider, summaryKeySummary, summaryEnvDetected, summaryFromEnv,
    summaryKeyInput, setSummaryKeyInput, summaryKeyEditing, setSummaryKeyEditing, handleSummaryFromEnvChange, modelOverrideNotice,
    customUrlSaved, modelRowError, handleSystemPromptEditStart, handleSystemPromptEditCancel, handleSystemPromptSaveClick,
    handleSystemPromptConfirmSaveCancel, handleSystemPromptConfirmSaveConfirm, handleSystemPromptConfirmApplyCancel,
    handleSystemPromptSend, handleModelOverrideEditStart, handleModelOverrideEditCancel,
    handleModelOverrideSaveClick, handleModelOverrideChooseApplyCancel, handleModelOverrideSend,
    historyLoad, historyVersions, historyOpen, historyRowPanel, historyRowError, historyActionBusy, historyControlsDisabled,
    historyViewDiff, handleHistoryToggle, handleHistoryView, handleHistoryRestoreStart, handleHistoryRestoreConfirm,
    handleHistoryDeleteStart, handleHistoryRowCancel, handleHistoryRestoreSend, handleHistoryDeleteSend,
    personaConfigStatus, handlePersonaConfigStart,
  } = panel
  const personaConfigBusy = personaConfigStatus !== 'idle'
  const historyLocked = historyControlsDisabled || personaConfigBusy

  return (
    <div className="character-panel">
      {presets.length > 0 && (
        <div className="character-panel__persona">
          <div className="character-panel__persona-label">{t('人设')}</div>
          {systemPromptStep === 'idle' && (
            <>
              <div className="character-panel__persona-text">{presetSnapshot?.systemPrompt}</div>
              <div className="character-panel__row">
                <button className="rename-btn" onClick={handleSystemPromptEditStart} disabled={historyOpen || personaConfigBusy} title={t('编辑当前角色的人设')}>
                  {t('编辑')}
                </button>
                <button className="rename-btn" onClick={handlePersonaConfigStart} disabled={historyOpen || historyActionBusy || personaConfigBusy}>
                  {t('人设一键配置')}
                </button>
                {historyLoad === 'loading' ? (
                  <button className="rename-btn" disabled>
                    {t('加载中…')}
                  </button>
                ) : historyLoad === 'failed' ? (
                  <span className="character-panel__error">{t('历史版本读取失败')}</span>
                ) : historyVersions.length > 0 && (
                  <button className="rename-btn" onClick={handleHistoryToggle} disabled={historyActionBusy || personaConfigBusy}>
                    {historyOpen ? t('收起历史版本') : t('历史版本')}
                  </button>
                )}
              </div>
              {historyOpen && (
                <div className="character-panel__history">
                  {historyVersions.map(version => {
                    const rowPanel = historyRowPanel?.id === version.id ? historyRowPanel.kind : null
                    const time = formatPersonaVersionTime(version.createdAt)
                    return (
                      <div key={version.id} className="character-panel__history-item">
                        <div className="character-panel__confirm-row">
                          <span className="character-panel__field-label">{time}</span>
                          <span className="character-panel__field-label">{sourceText(version.source)}</span>
                          <span className="character-panel__history-preview">{personaVersionPreview(version.systemPrompt)}</span>
                          <button className="rename-btn" onClick={() => handleHistoryView(version.id)} disabled={historyLocked}>
                            {rowPanel === 'view' ? t('收起') : t('查看')}
                          </button>
                          <button className="rename-btn" onClick={() => handleHistoryRestoreStart(version.id)} disabled={historyLocked}>
                            {t('恢复')}
                          </button>
                          <button className="rename-btn" onClick={() => handleHistoryDeleteStart(version.id)} disabled={historyLocked}>
                            {t('删除')}
                          </button>
                        </div>
                        {rowPanel === 'view' && (
                          <>
                            <div className="character-panel__persona-text">{version.systemPrompt}</div>
                            <div className="character-panel__field-label">{t('恢复后的变化')}</div>
                            <div className="character-panel__persona-text">
                              {historyViewDiff?.map((part, index) => (
                                <span
                                  key={index}
                                  className={part.kind === 'added' ? 'character-panel__diff-added' : part.kind === 'removed' ? 'character-panel__diff-removed' : undefined}
                                >
                                  {part.text}
                                </span>
                              ))}
                            </div>
                          </>
                        )}
                        {rowPanel === 'restoreConfirm' && (
                          <div className="character-panel__persona-confirm">
                            <div>{t('恢复到 {{time}} 的人设？当前人设会存为新的历史版本。', { time })}</div>
                            <div className="character-panel__row">
                              <button className="rename-btn" onClick={handleHistoryRowCancel} disabled={historyLocked}>{t('取消')}</button>
                              <button className="rename-btn" onClick={() => handleHistoryRestoreConfirm(version.id)} disabled={historyLocked}>{t('恢复')}</button>
                            </div>
                          </div>
                        )}
                        {rowPanel === 'restoreApply' && (
                          <div className="character-panel__persona-confirm">
                            <div>{t('现在就应用，还是下次生效？')}</div>
                            <div className="character-panel__row">
                              <button className="rename-btn" onClick={handleHistoryRowCancel} disabled={historyLocked}>{t('取消')}</button>
                              <button className="rename-btn" onClick={() => handleHistoryRestoreSend(version.id, false)} disabled={historyLocked}>{t('下次生效')}</button>
                              <button className="rename-btn" onClick={() => handleHistoryRestoreSend(version.id, true)} disabled={historyLocked}>{t('立即应用')}</button>
                            </div>
                          </div>
                        )}
                        {rowPanel === 'restoreSaving' && (
                          <div className="character-panel__persona-confirm">{t('保存中…')}</div>
                        )}
                        {(rowPanel === 'deleteConfirm' || rowPanel === 'deleteBusy') && (
                          <div className="character-panel__persona-confirm">
                            <div>{t('删除这个历史版本？删除后无法找回。')}</div>
                            <div className="character-panel__row">
                              <button className="rename-btn" onClick={handleHistoryRowCancel} disabled={historyLocked}>{t('取消')}</button>
                              <button className="rename-btn" onClick={() => handleHistoryDeleteSend(version.id)} disabled={historyLocked}>{t('删除')}</button>
                            </div>
                          </div>
                        )}
                        {historyRowError?.id === version.id && <div className="character-panel__error">{historyRowError.text}</div>}
                      </div>
                    )
                  })}
                </div>
              )}
              {personaConfigBusy && <PersonaConfigFlow panel={panel} />}
            </>
          )}
          {systemPromptStep === 'editing' && (
            <>
              <textarea
                aria-label={t('人设')}
                className="character-panel__persona-textarea"
                value={systemPromptValue}
                onChange={e => setSystemPromptValue(e.target.value)}
              />
              <div className="character-panel__row">
                <button className="rename-btn" onClick={handleSystemPromptEditCancel}>{t('取消')}</button>
                <button className="rename-btn" onClick={handleSystemPromptSaveClick}>{t('保存')}</button>
              </div>
            </>
          )}
          {systemPromptStep === 'confirmingSave' && (
            <div className="character-panel__persona-confirm">
              <div>{t('确认要保存这次修改吗？这会覆写『{{name}}』的人格设定。', { name: presetSnapshot?.name })}</div>
              <div className="character-panel__row">
                <button className="rename-btn" onClick={handleSystemPromptConfirmSaveCancel}>{t('取消')}</button>
                <button className="rename-btn" onClick={handleSystemPromptConfirmSaveConfirm}>{t('确认')}</button>
              </div>
            </div>
          )}
          {systemPromptStep === 'confirmingApply' && (
            <div className="character-panel__persona-confirm">
              <div>{t('现在就应用，还是下次生效？')}</div>
              <div className="character-panel__row">
                <button className="rename-btn" onClick={handleSystemPromptConfirmApplyCancel}>{t('取消')}</button>
                <button className="rename-btn" onClick={() => handleSystemPromptSend(false)}>{t('下次生效')}</button>
                <button className="rename-btn" onClick={() => handleSystemPromptSend(true)}>{t('立即应用')}</button>
              </div>
            </div>
          )}
          {systemPromptStep === 'saving' && (
            <div className="character-panel__persona-confirm">{t('保存中…')}</div>
          )}
        </div>
      )}
      {presets.length > 0 && (
        <div className="character-panel__model">
          <div className="character-panel__model-label">{t('模型')}</div>
          {modelOverrideStep === 'idle' && (
            <>
              <div className="character-panel__model-text">
                {presetSnapshot?.modelType === null
                  ? t('使用全局默认模型')
                  : `${presetSnapshot?.modelType} / ${presetSnapshot?.modelName}`}
              </div>
              <button className="rename-btn" onClick={handleModelOverrideEditStart} title={t('编辑当前角色使用的模型')}>
                {t('编辑')}
              </button>
            </>
          )}
          {modelOverrideStep === 'editing' && (
            <>
              <label className="character-panel__model-checkbox">
                <input
                  type="checkbox"
                  checked={useGlobalModel}
                  onChange={e => setUseGlobalModel(e.target.checked)}
                />
                {t('使用全局默认模型')}
              </label>
              {!useGlobalModel && (
                <>
                  <ModelRow
                    label={t('对话模型')}
                    type={overrideModelType}
                    modelName={overrideModelName}
                    presetId={presetSnapshot?.presetId}
                    customAvailable={customUrlSaved || presetSnapshot?.modelType === 'custom'}
                    error={modelRowError?.row === 'chat' ? modelRowError.text : null}
                    keyProvider={overrideKeyProvider}
                    keySummary={overrideKeySummary}
                    envDetected={overrideEnvDetected}
                    fromEnv={overrideFromEnv}
                    keyInput={overrideKeyInput}
                    keyEditing={overrideKeyEditing}
                    keyStatus={modelKeysStatus}
                    envStatus={envStatus}
                    onTypeChange={handleOverrideModelTypeChange}
                    onModelNameChange={setOverrideModelName}
                    onKeyInputChange={setOverrideKeyInput}
                    onKeyEditingChange={setOverrideKeyEditing}
                    onFromEnvChange={handleOverrideFromEnvChange}
                  />
                  <label className="character-panel__model-checkbox">
                    <input
                      type="checkbox"
                      checked={summarySameAsChat}
                      onChange={e => setSummarySameAsChat(e.target.checked)}
                    />
                    {t('摘要使用与对话模型相同')}
                  </label>
                  {!summarySameAsChat && (
                    <ModelRow
                      label={t('摘要模型')}
                      type={summaryModelType}
                      modelName={summaryModelName}
                      presetId={presetSnapshot?.presetId}
                      purpose="summary"
                      customAvailable={customUrlSaved || presetSnapshot?.summaryModelType === 'custom'}
                      error={modelRowError?.row === 'summary' ? modelRowError.text : null}
                      keyProvider={summaryKeyProvider}
                      keySummary={summaryKeySummary}
                      envDetected={summaryEnvDetected}
                      fromEnv={summaryFromEnv}
                      keyInput={summaryKeyInput}
                      keyEditing={summaryKeyEditing}
                      keyStatus={modelKeysStatus}
                      envStatus={envStatus}
                      onTypeChange={handleSummaryModelTypeChange}
                      onModelNameChange={setSummaryModelName}
                      onKeyInputChange={setSummaryKeyInput}
                      onKeyEditingChange={setSummaryKeyEditing}
                      onFromEnvChange={handleSummaryFromEnvChange}
                    />
                  )}
                  {(overrideKeyProvider || summaryKeyProvider) && modelKeysStatus === 'error' && (
                    <div className="character-panel__row">
                      <span className="character-panel__error">{t('读取 API Key 状态失败')}</span>
                      <button className="rename-btn" onClick={retryModelKeys}>{t('重试')}</button>
                    </div>
                  )}
                  {(overrideKeyProvider || summaryKeyProvider) && envStatus === 'error' && (
                    <div className="character-panel__row">
                      <span className="character-panel__error">{t('读取环境变量检测状态失败')}</span>
                      <button className="rename-btn" onClick={loadEnvDetected}>{t('重试')}</button>
                    </div>
                  )}
                </>
              )}
              <div className="character-panel__row">
                <button className="rename-btn" onClick={handleModelOverrideEditCancel}>{t('取消')}</button>
                <button className="rename-btn" onClick={handleModelOverrideSaveClick} disabled={!overrideKeysReady}>{t('保存')}</button>
              </div>
            </>
          )}
          {modelOverrideStep === 'chooseApply' && (
            <div className="character-panel__persona-confirm">
              <div>{t('现在就应用，还是下次生效？')}</div>
              <div className="character-panel__row">
                <button className="rename-btn" onClick={handleModelOverrideChooseApplyCancel}>{t('取消')}</button>
                <button className="rename-btn" onClick={() => handleModelOverrideSend(false)}>{t('下次生效')}</button>
                <button className="rename-btn" onClick={() => handleModelOverrideSend(true)}>{t('立即应用')}</button>
              </div>
            </div>
          )}
          {modelOverrideStep === 'saving' && (
            <div className="character-panel__persona-confirm">{t('保存中…')}</div>
          )}
        </div>
      )}
      {personaError && <div className="character-panel__error">{personaError}</div>}
      {systemPromptNotice && <div className="character-panel__notice">{systemPromptNotice}</div>}
      {modelOverrideNotice && <div className="character-panel__notice">{modelOverrideNotice}</div>}
    </div>
  )
}
