// src/errorText.ts — 把 core 返回的错误响应体按当前界面语言翻成提示文字
// 用法：聊天窗口与设置窗口各处调 errorText(body, i18n.t)，body 先经 shared/errorCodes.ts 的 isErrorBody 判断；WebSearchPanel 复用导出的 providerName
// 对应文件：shared/errorCodes.ts / src/chat/ChatWindow.tsx / src/settings/GeneralPanel.tsx / src/settings/ModelConfigPanel.tsx / src/settings/ModelNameField.tsx / src/settings/SubscriptionLogin.tsx / src/settings/WindowBehaviorPanel.tsx / src/settings/PluginsPanel.tsx / src/settings/WebSearchPanel.tsx / src/settings/TtsSection.tsx / src/settings/useCharacterPanel.ts
import type { TFunction } from 'i18next'
import type { ErrorBody } from '../shared/errorCodes.js'
import type { WebSearchProvider } from '../shared/types/index.js'

export function providerName(provider: WebSearchProvider, t: TFunction): string {
  switch (provider) {
    case 'deepseek': return t('DeepSeek 搜索')
    case 'tavily': return 'Tavily'
    case 'anysearch': return 'AnySearch'
    case 'claude': return t('Claude Code 订阅')
    case 'codex': return t('Codex 订阅')
  }
}

const KEY_PROVIDER_NAME: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', deepseek: 'DeepSeek' }

const SUBSCRIPTION_NAME: Partial<Record<string, string>> = { claude: 'Claude Code', codex: 'Codex' }

export function errorText(body: ErrorBody, t: TFunction): string {
  switch (body.code) {
    case 'API_KEY_INVALID':
      return t('API key 无效或未配置')
    case 'SUMMARY_API_KEY_INVALID':
      return t('摘要模型的 API key 无效或未配置')
    case 'ENV_VAR_MISSING':
      return t('未检测到环境变量 {{envVar}}', { envVar: body.params?.envVar ?? '' })
    case 'KEY_SOURCE_IN_USE':
      return t('{{provider}} 正在被对话模型或摘要模型使用，且没有已保存的 Key，不能取消自动配置', { provider: KEY_PROVIDER_NAME[body.params?.provider ?? ''] ?? '' })
    case 'MODEL_LIST_FAILED':
      return t('获取模型列表失败')
    case 'OLLAMA_START_FAILED':
      return t('Ollama 启动失败')
    case 'CARD_DATA_NOT_FOUND':
      return t('PNG 文件中未找到角色卡数据（缺少 ccv3/chara 文本块）')
    case 'CARD_BASE64_INVALID':
      return t('角色卡数据 base64 解码失败')
    case 'CARD_JSON_INVALID':
      return t('角色卡 JSON 解析失败，文件已损坏或格式不受支持')
    case 'CONFIG_FILE_UNREADABLE':
      return t('config.json 无法读取或格式不正确，本次没有保存，请修正该文件后重试')
    case 'AGENT_LOGIN_LAUNCH_FAILED':
      return t('无法启动登录窗口，请确认已安装对应命令行')
    case 'PRESET_NOT_FOUND':
      return t('角色不存在')
    case 'LAST_PRESET_UNDELETABLE':
      return t('至少需要保留一个角色')
    case 'PERSONA_VERSION_NOT_FOUND':
      return t('找不到这个历史版本')
    case 'WALLPAPER_SAVE_FAILED':
      return t('保存壁纸失败')
    case 'WALLPAPER_UNSUPPORTED_EXTENSION':
      return t('不支持的文件格式')
    case 'NO_ACTIVE_SESSION':
      return t('当前没有可用会话')
    case 'CONTEXT_BUILD_FAILED':
      return t('构建对话上下文失败')
    case 'SYSTEM_PROMPT_GENERATION_FAILED':
      return t('生成人设正文失败')
    case 'AVATAR_SAVE_FAILED':
      return t('保存头像失败')
    case 'CHARACTER_METADATA_SAVE_FAILED':
      return t('保存角色信息失败')
    case 'MODEL_CALL_FAILED':
      return t('模型调用失败')
    case 'SESSION_DELETED':
      return t('会话已删除')
    case 'VOICE_UNAVAILABLE':
      return t('语音组件未安装或未运行')
    case 'VOICE_BUSY':
      return t('当前状态下无法执行此操作')
    case 'VOICE_ENROLL_NOT_READY':
      return t('说的话还不够，请继续说')
    case 'VOICE_INSTALL_UNCONFIGURED':
      return t('语音组件的下载地址尚未配置')
    case 'TTS_BUSY':
      return t('语音合成组件正在安装或试运行，请稍后再试')
    case 'TTS_DISPOSED':
      return t('核心服务正在退出，请稍后再试')
    case 'TTS_NOT_READY':
      return t('语音模型还没有加载好，请稍后再试')
    case 'TTS_SYNTHESIS':
      return t('语音合成失败')
    case 'TTS_VOICE_UNCONFIGURED':
      return t('当前角色没有提供试听用的参考音频')
    case 'TTS_REFERENCES_MATCHING':
      return t('正在匹配情绪和参考音频，请稍后再试')
    case 'PLUGIN_BUSY':
      return t('已有插件正在安装或更新，请稍后再试')
    case 'PLUGIN_DOWNLOAD_FAILED':
      return t('插件下载失败，请检查网络后重试')
    case 'PLUGIN_PACKAGE_INVALID':
      return t('插件包不合格，没有安装')
    case 'PLUGIN_INSTALL_FAILED':
      return t('插件写入失败，原有版本保持不变')
    case 'PLUGIN_NOT_FOUND':
      return t('插件不存在')
    case 'PLUGIN_CONFIG_INVALID':
      return t('插件配置不合格，没有保存')
    case 'PLUGIN_LATEST_FAILED':
      return t('无法获取')
    case 'PLUGIN_FORCE_ENABLE_REJECTED':
      return t('该插件当前不能强制启用')
    case 'WEB_SEARCH_KEY_MISSING':
      return t('{{provider}} 还没有填写 API Key', { provider: providerName((body.params?.provider ?? 'deepseek') as WebSearchProvider, t) })
    case 'WEB_SEARCH_LOGIN_MISSING':
      return t('{{provider}} 订阅还没有登录，请先在全局模型服务里登录', { provider: SUBSCRIPTION_NAME[body.params?.provider ?? ''] ?? '' })
    case 'WEB_SEARCH_NO_SAVED_DEEPSEEK_KEY':
      return t('模型设置里没有已保存的 DeepSeek Key')
    case 'PROVIDER_UNREACHABLE':
      return t('连不上服务，请检查网络')
    case 'CUSTOM_URL_MISSING':
      return t('未填写自定义服务地址')
    case 'CUSTOM_URL_IN_USE':
      return t('自定义服务正在使用中，不能清空地址')
    case 'WEB_SEARCH_TEST_FAILED':
      return t('测试失败：{{reason}}', { reason: body.params?.reason ?? '' })
    case 'INVALID_REQUEST':
      return t('请求无效（错误代码：{{code}}）', { code: body.code })
    default:
      return t('操作失败（错误代码：{{code}}）', { code: String(body.code) })
  }
}
