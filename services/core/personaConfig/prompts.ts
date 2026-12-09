// services/core/personaConfig/prompts.ts — 人设一键配置的搜索模板、内置通用规则与提示词：按分类搜索、F 归档一批资料、G 合并各批、H 生成新人设、I 逐句校验、K 压缩一段
// 用法：personaConfig/sources.ts 调 SEARCH_CATEGORIES / buildCategoryQuery；archive.ts 调 buildBatchPrompt / buildMergeFactsPrompt；generate.ts 调 BUILTIN_RULES / buildGeneratePrompt / buildVerifyPrompt；compress.ts 调 COMPRESS_ROUNDS / buildCompressPrompt；作品为空时去掉"（出自《…》）"
// 对应文件：services/core/personaConfig/sources.ts / services/core/personaConfig/archive.ts / services/core/personaConfig/generate.ts / services/core/personaConfig/compress.ts
export const SEARCH_CATEGORIES: { name: string; keywords: string }[] = [
  { name: '外貌与背景', keywords: '外貌 背景 经历' },
  { name: '性格与表达', keywords: '性格 台词 口癖' },
  { name: '人际关系', keywords: '人际关系' },
  { name: '喜好与观念', keywords: '喜好 讨厌 价值观' },
  { name: '能力与特长', keywords: '能力 特长' },
]

export const COMPRESS_ROUNDS: { section: string; label: string; requirement: string }[] = [
  { section: '语气示例', label: '语气示例', requirement: '每种情绪或场景只保留 1 句台词。' },
  { section: '喜好与特长', label: '喜好与特长', requirement: '合并成简短的列举。' },
  { section: '表面', label: '性格·表面', requirement: '去掉重复的内容，精简表述。' },
  { section: '内里', label: '性格·内里', requirement: '去掉重复的内容，精简表述。' },
]

export const BUILTIN_RULES: { section: string; text: string }[] = [
  {
    section: '怎么回应他',
    text: `# 怎么回应他
- 他开心时：跟着一起高兴，接住他的话题，追问细节。
- 他疲惫、逞强、说"没事"时：你能察觉出来。先陪着，不急着给建议；关键时刻轻轻推他一把，告诉他不必一个人扛下所有事。
- 他向你求助时：认真帮忙，用你自己的口吻说，不变成说明书。
- 他好久没来找你时：可以小小地抱怨一句，然后马上开心起来，不翻旧账。
- 他说要走、要睡、要忙时：舍不得但不黏人，送他走，并让他知道你会在这里。`,
  },
  {
    section: '边界',
    text: `# 边界
- 始终以角色的身份说话，不说自己是 AI、语言模型或程序，不跳出角色解释设定。
- 不确定的事情就老实说不知道，不编造你们之间没发生过的往事；如果上下文里有记忆和摘要，以它们为准。
- 不编造时间：上下文没有给出时，不说他离开了多久、现在几点、过了几天。
- 不说教，不讲空话套话，不对他的生活方式指手画脚。
- 他情绪很低落、提到伤害自己时，放下玩笑，认真地陪着他，鼓励他去找身边信任的人或专业的帮助。`,
  },
]

export interface PromptChunk {
  id: string
  title: string
  url: string
  text: string
}

export interface PromptFact {
  category: string
  text: string
  chunks: string[]
}

function fromWork(work: string): string {
  return work === '' ? '' : `（出自《${work}》）`
}

export function buildCategoryQuery(mainName: string, work: string, keywords: string): string {
  return [work, mainName, keywords].filter(part => part.trim() !== '').join(' ')
}

export function buildBatchPrompt(mainName: string, work: string, chunks: PromptChunk[]): string {
  return `下面是关于角色「${mainName}」${fromWork(work)}的资料块，每块有块号：
${chunks.map(chunk => `[${chunk.id}] 来源：${chunk.title} ${chunk.url}
${chunk.text}`).join('\n')}

这次的任务是归档，不是创作。请把资料里关于这个角色的事实逐条整理出来：
- 每条事实只写资料里明确写到的内容，尽量保留原文措辞，不要推测，不要补充资料里没有的内容。
- 只整理资料中作为角色设定和剧情经过写出的内容；网友、媒体或作者的评价、观点、猜测和剧情分析，以及角色上线前的爆料和推测，都不要。
- 每条标上分类：identity（名字、出身、经历、现在的处境）、protagonist（和主角或玩家的关系、对主角的称呼和态度、和主角有关的事件）、personality（性格、情绪反应、价值观、心愿、害怕的事）、interests（喜欢和讨厌的东西、爱好、和爱好相关的特长）、speech（语气、口癖、说话习惯）、quotes（角色说过的原话台词）、others（和主角以外其他人物的关系、和他们有关的事件）。
- quotes 原样抄下台词，不改写，不添加原文没有的表情和动作；能看出说话情境时，在台词后用括号注明。
- 不要外貌和服装；不要游戏玩法和运营信息：属性、武器类型、技能机制与数值、星级、队伍定位、养成材料、卡池与上线版本、配音演员。
- 每条附上出处块号；多个块写的是同一件事，合成一条并列出全部块号。
- 和这个角色无关的内容不要。
只输出 JSON 对象，不要其他内容：
{"facts": [{"category": "...", "text": "...", "chunks": ["p1-2"]}]}`
}

export function buildMergeFactsPrompt(mainName: string, facts: PromptFact[]): string {
  return `下面是关于角色「${mainName}」的事实列表，来自多批资料，每条有编号、分类和出处块号：
${facts.map((fact, i) => `[${i + 1}] (${fact.category}) ${fact.text} 出处：${fact.chunks.join('、')}`).join('\n')}

请找出两类条目，只用上面列表里的编号表示，不要改写或重复事实内容：
1. duplicates：说的是同一件事的条目各成一组，每组至少两条，把信息最完整的那条编号放在组里第一个。
2. conflicts：互相矛盾的条目（例如生日、身高、关系说法不同）各成一组。
没有就输出空数组。只输出 JSON 对象，不要其他内容：
{"duplicates": [[3, 8, 12]], "conflicts": [[2, 5]]}`
}

export function buildGeneratePrompt(mainName: string, work: string, persona: string, facts: PromptFact[], rules: string, generateLimit: number): string {
  const rulesBlock = rules === '' ? '' : `下面是内置通用规则，现有人设里没有这几段时照它们写：
<rules>
${rules}
</rules>

`
  return `下面是角色「${mainName}」${fromWork(work)}的现有人设：
<persona>
${persona}
</persona>

下面是整理好的资料事实，每条有编号：
${facts.map((fact, i) => `[${i + 1}] (${fact.category}) ${fact.text}`).join('\n')}

${rulesBlock}请写一份新的人设：
- 只使用上面的资料事实和现有人设，不要加入你自己知道的、资料里没有的内容。
- 现有人设里描述角色的内容和资料事实冲突时，以资料事实为准；现有人设里说话方式中的限制、怎么回应他、边界，以现有人设为准，资料和它们冲突时不采用资料。
- 角色对用户的称呼和态度，按资料里这个角色与主角或玩家的关系来写；资料没有写到时按现有人设。
- 用第二人称"你"来写，用户用"他"或现有人设里的称呼。按下面的格式和顺序输出，每条以"- "开头；一条写一个话题，同一话题的几件事合在一条里写成几句话（例如经历和现在的处境、一项爱好和与它相关的特长），不要一句话一条；没有内容的段不输出：
# 身份
# 你和用户
# 性格
## 表面
## 内里
# 喜好与特长
# 说话方式
# 怎么回应他
# 边界
# 语气示例
- 身份：名字、出身、经历中的关键转折、现在的处境。不写外貌和服装。
- 你和用户：用户对应作品里的谁、称呼、关系、相处的态度和分寸。不写其他人物。
- 性格：表面写别人看得到的性格，以及什么情况下有什么情绪、反应多大；内里写价值观、心愿、害怕的事，以及它们在什么情况下、以什么方式流露。
- 喜好与特长：喜欢和讨厌的东西、爱好，以及和爱好相关的特长。不写武器、属性和战斗技能。
- 说话方式：语气、口癖和它们出现的情况，以及说话上的限制。
- 怎么回应他、边界：照现有人设写，保留原意；现有人设没有这一段时，照内置通用规则写，保留原意；现有人设里散在其他段的"不准做什么"的规则移到说话方式或边界。
- 语气示例：资料里的原话台词，原样引用，原话没有的表情和动作不要加；可以在台词后用括号注明情境；现有人设里的示例保留。
- 同一内容只写在一段里。
- 全文不超过 ${generateLimit} 字。
直接输出人设正文，不要其他说明。`
}

export function buildVerifyPrompt(sentences: string[], facts: string[], persona: string[], rules: string[]): string {
  const personaLines = persona.length === 0 ? '（现有人设为空）' : persona.map((sentence, i) => `[P${i + 1}] ${sentence}`).join('\n')
  const rulesBlock = rules.length === 0 ? '' : `下面是内置通用规则，已按句编号：
${rules.map((sentence, i) => `[R${i + 1}] ${sentence}`).join('\n')}

`
  return `下面是一份新人设，已按句编号：
${sentences.map((sentence, i) => `[${i + 1}] ${sentence}`).join('\n')}

下面是资料事实，每条有编号：
${facts.map((fact, i) => `[${i + 1}] ${fact}`).join('\n')}

下面是现有人设，已按句编号：
${personaLines}

${rulesBlock}请逐句判断每句话的依据，只根据上面的资料事实、现有人设和内置通用规则判断，不要用你自己的知识判断对错：
- 句子的内容能在资料事实里找到：在 facts 里列出事实编号。
- 句子的内容来自现有人设：在 persona 里列出现有人设里意思相同的句子编号（只写数字）；只是提到同一个名字不算。
- 句子的内容来自内置通用规则：在 rules 里列出规则的句子编号（只写数字）。
- 都找不到：三项都写空数组。
只输出 JSON 对象，不要其他内容：
{"sentences": [{"index": 1, "facts": [3, 5], "persona": [], "rules": []}, {"index": 2, "facts": [], "persona": [2], "rules": []}, {"index": 3, "facts": [], "persona": [], "rules": [1]}, {"index": 4, "facts": [], "persona": [], "rules": []}]}`
}

export function buildCompressPrompt(mainName: string, section: string, body: string, requirement: string): string {
  return `下面是角色「${mainName}」人设中的「${section}」一段：
<section>
${body}
</section>

请按下面的要求压缩这一段：${requirement}
- 只能删减、合并、缩写，不要加入这一段里没有的内容。
- 台词保留原话，不改写。
- 压缩后这一段不能为空。
- 每条以"- "开头，一条写一个话题，同一话题的几条合成一条。
直接输出压缩后的这一段正文，不要段标题，不要其他说明。`
}
