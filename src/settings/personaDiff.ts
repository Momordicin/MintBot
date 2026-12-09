// src/settings/personaDiff.ts — 把两段人设文字逐字比较成相同 / 新增 / 删去的片段
// 用法：usePersonaHistory 调 diffPersona(原文, 新文) 得到 PersonaDiffPart[]，交给 PersonaModelPanel 显示历史版本的“恢复后的变化”；usePersonaConfig 用它生成人设一键配置的差异预览；用到 npm 包 diff 的 diffChars
// 对应文件：src/settings/usePersonaHistory.ts / src/settings/PersonaModelPanel.tsx / src/settings/usePersonaConfig.ts
import { diffChars } from 'diff'

export interface PersonaDiffPart {
  kind: 'same' | 'added' | 'removed'
  text: string
}

export function diffPersona(oldText: string, newText: string): PersonaDiffPart[] {
  return diffChars(oldText, newText).map(change => ({
    kind: change.added ? 'added' : change.removed ? 'removed' : 'same',
    text: change.value,
  }))
}
