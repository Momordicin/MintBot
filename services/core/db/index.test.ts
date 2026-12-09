import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { db, initDb, checkpointTruncate } from './index.js'

describe('DB 迁移 (runMigrations)', () => {
  it('迁移链跑完后 user_version 为 16', () => {
    initDb()
    expect(db.pragma('user_version', { simple: true })).toBe(16)
  })

  it('Messages 带可为空的 emotionTag / emoteTag 列（v14）', () => {
    initDb()
    const columns = db.pragma('table_info(Messages)') as { name: string; notnull: number }[]
    expect(columns.filter(c => c.name === 'emotionTag' || c.name === 'emoteTag')).toEqual([
      expect.objectContaining({ name: 'emotionTag', notnull: 0 }),
      expect.objectContaining({ name: 'emoteTag', notnull: 0 }),
    ])
  })

  it('PresetApiKeys 表按 v12/v13 定义存在（主键 presetId + provider，provider 受 CHECK 约束，fromEnv 默认 0）', () => {
    initDb()
    const columns = db.pragma('table_info(PresetApiKeys)') as { name: string; notnull: number; dflt_value: string | null; pk: number }[]
    expect(columns.map(c => c.name)).toEqual(['presetId', 'provider', 'apiKey', 'fromEnv', 'summaryApiKey', 'summaryFromEnv'])
    expect(columns.filter(c => c.pk > 0).map(c => c.name)).toEqual(['presetId', 'provider'])
    expect(columns.find(c => c.name === 'fromEnv')?.dflt_value).toBe('0')

    db.exec(`DELETE FROM PresetApiKeys`)
    db.prepare(`INSERT INTO PresetApiKeys (presetId, provider) VALUES ('p1', 'openai')`).run()
    expect(db.prepare(`SELECT apiKey, fromEnv FROM PresetApiKeys WHERE presetId = 'p1'`).get()).toEqual({ apiKey: null, fromEnv: 0 })
    expect(() => db.prepare(`INSERT INTO PresetApiKeys (presetId, provider) VALUES ('p1', 'ollama')`).run()).toThrow()
    db.exec(`DELETE FROM PresetApiKeys`)
  })
})

// migration v9：既有行（迁移前从未写过 addressForms 的旧行）新增列后为 NULL，
// 读时应等价于空数组（session/queries.ts 的 parseAddressForms），不抛错、不告警
describe('DB 迁移 v9 (Presets.addressForms)', () => {
  beforeEach(() => {
    initDb()
    db.exec(`DELETE FROM Presets`)
  })

  it('既有 preset 行迁移后 addressForms 列为 NULL', () => {
    db.prepare(`
      INSERT INTO Presets (presetId, name, characterId, modelType, modelName, systemPrompt, createdAt, updatedAt)
      VALUES ('p1', '角色一', 'char-001', 'ollama', 'qwen3', '你是角色一', 0, 0)
    `).run()

    const row = db.prepare(`SELECT addressForms FROM Presets WHERE presetId = ?`).get('p1') as { addressForms: string | null }
    expect(row.addressForms).toBeNull()
  })
})

describe('DB 彻底删除（secure_delete / migration v11 / checkpointTruncate）', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('连接的 PRAGMA secure_delete 为 1', () => {
    initDb()
    expect(db.pragma('secure_delete', { simple: true })).toBe(1)
  })

  it('message_fts 的 secure-delete 配置为 1', () => {
    initDb()
    const row = db.prepare(`SELECT v FROM message_fts_config WHERE k = 'secure-delete'`).get() as { v: number } | undefined
    expect(row?.v).toBe(1)
  })

  it('checkpointTruncate 在 busy 非 0 时只 console.warn、不抛错', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(db, 'pragma').mockReturnValue([{ busy: 1, log: 5, checkpointed: 2 }])

    expect(() => checkpointTruncate('[Test]')).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('[Test]')
  })

  it('checkpointTruncate 未能截断（log > checkpointed）时只 console.warn、不抛错', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(db, 'pragma').mockReturnValue([{ busy: 0, log: 5, checkpointed: 2 }])

    expect(() => checkpointTruncate('[Test]')).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('checkpointTruncate 的 pragma 抛错时只 console.warn、不抛错', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(db, 'pragma').mockImplementation(() => { throw new Error('locked') })

    expect(() => checkpointTruncate('[Test]')).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('checkpointTruncate 成功（busy=0、log=0）或非 WAL 连接（log=-1）时不告警', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pragma = vi.spyOn(db, 'pragma')
    pragma.mockReturnValueOnce([{ busy: 0, log: 0, checkpointed: 0 }])
    pragma.mockReturnValueOnce([{ busy: 0, log: -1, checkpointed: -1 }])

    checkpointTruncate('[Test]')
    checkpointTruncate('[Test]')
    expect(warn).not.toHaveBeenCalled()
  })
})

// migration v8：Presets.modelType/modelName 从 NOT NULL 转为可空（建新表 + 搬数据 +
// 删旧表 + 改名重建），验证新的 null 值被允许、非法值仍被 CHECK 拒绝
describe('DB 迁移 v8 (Presets.modelType/modelName 可空)', () => {
  beforeEach(() => {
    initDb()
    db.exec(`DELETE FROM Presets`)
  })

  it('新建 preset 允许 modelType/modelName 为 null（未自定义，跟随全局配置）', () => {
    expect(() => {
      db.prepare(`
        INSERT INTO Presets (presetId, name, characterId, modelType, modelName, systemPrompt, createdAt, updatedAt)
        VALUES ('p2', '角色二', 'char-002', NULL, NULL, '你是角色二', 0, 0)
      `).run()
    }).not.toThrow()

    const row = db.prepare(`SELECT * FROM Presets WHERE presetId = ?`).get('p2') as { modelType: string | null; modelName: string | null }
    expect(row.modelType).toBeNull()
    expect(row.modelName).toBeNull()
  })

  it('非 null 的非法 modelType 值仍被 CHECK 约束拒绝', () => {
    expect(() => {
      db.prepare(`
        INSERT INTO Presets (presetId, name, characterId, modelType, modelName, systemPrompt, createdAt, updatedAt)
        VALUES ('p3', '角色三', 'char-003', 'not-a-real-type', 'model', '你是角色三', 0, 0)
      `).run()
    }).toThrow()
  })
})

// migration v10：Presets.modelType 的 CHECK 约束加入 'deepseek'（建新表 + 搬数据 +
// 删旧表 + 改名重建，同 v8 先例），验证 v10 之前会被拒绝的 deepseek 值现在能插入成功，
// 且既有列（addressForms/displayConfig/wallpaperPath）在重建后仍然存在、旧行数据未丢失
describe('DB 迁移 v10 (Presets.modelType 支持 deepseek)', () => {
  beforeEach(() => {
    initDb()
    db.exec(`DELETE FROM Presets`)
  })

  it('modelType = deepseek 的行能插入成功（v10 之前会被 CHECK 拒绝）', () => {
    expect(() => {
      db.prepare(`
        INSERT INTO Presets (presetId, name, characterId, modelType, modelName, systemPrompt, createdAt, updatedAt)
        VALUES ('p1', '角色一', 'char-001', 'deepseek', 'deepseek-v4-flash', '你是角色一', 0, 0)
      `).run()
    }).not.toThrow()

    const row = db.prepare(`SELECT * FROM Presets WHERE presetId = ?`).get('p1') as { modelType: string; modelName: string }
    expect(row.modelType).toBe('deepseek')
    expect(row.modelName).toBe('deepseek-v4-flash')
  })

  it('重建后既有列（addressForms/displayConfig/wallpaperPath）仍然存在，旧行数据未丢失', () => {
    db.prepare(`
      INSERT INTO Presets (presetId, name, characterId, modelType, modelName, wallpaperPath, displayConfig, systemPrompt, addressForms, createdAt, updatedAt)
      VALUES ('p2', '角色二', 'char-002', 'ollama', 'qwen3', 'p2-bg.jpg', '{"chatBgRgb":[1,2,3],"chatBgOpacity":0.5}', '你是角色二', ?, 0, 0)
    `).run(JSON.stringify(['小明']))

    const columns = db.pragma('table_info(Presets)') as { name: string }[]
    const columnNames = columns.map(c => c.name)
    expect(columnNames).toContain('addressForms')
    expect(columnNames).toContain('displayConfig')
    expect(columnNames).toContain('wallpaperPath')

    const row = db.prepare(`SELECT * FROM Presets WHERE presetId = ?`).get('p2') as {
      wallpaperPath: string
      displayConfig: string
      addressForms: string
    }
    expect(row.wallpaperPath).toBe('p2-bg.jpg')
    expect(JSON.parse(row.displayConfig)).toEqual({ chatBgRgb: [1, 2, 3], chatBgOpacity: 0.5 })
    expect(JSON.parse(row.addressForms)).toEqual(['小明'])
  })
})

describe('DB 迁移 v13 (角色摘要模型列)', () => {
  beforeEach(() => {
    initDb()
    db.exec(`DELETE FROM Presets; DELETE FROM PresetApiKeys`)
  })

  it('新库的 Presets 与 PresetApiKeys 带摘要列，summaryFromEnv 默认 0，摘要模型列默认 NULL', () => {
    const presetColumns = (db.pragma('table_info(Presets)') as { name: string }[]).map(c => c.name)
    const keyColumns = db.pragma('table_info(PresetApiKeys)') as { name: string; notnull: number; dflt_value: string | null }[]
    expect(presetColumns).toEqual(expect.arrayContaining(['summaryModelType', 'summaryModelName']))
    expect(keyColumns.map(c => c.name)).toEqual(expect.arrayContaining(['summaryApiKey', 'summaryFromEnv']))
    expect(keyColumns.find(c => c.name === 'summaryFromEnv')?.dflt_value).toBe('0')
    expect(keyColumns.find(c => c.name === 'summaryFromEnv')?.notnull).toBe(1)

    db.prepare(`INSERT INTO Presets (presetId, name, characterId, modelType, modelName, systemPrompt, createdAt, updatedAt) VALUES ('p1', 'n', 'c', NULL, NULL, 's', 0, 0)`).run()
    db.prepare(`INSERT INTO PresetApiKeys (presetId, provider) VALUES ('p1', 'openai')`).run()
    expect(db.prepare(`SELECT summaryModelType, summaryModelName FROM Presets WHERE presetId = 'p1'`).get()).toEqual({ summaryModelType: null, summaryModelName: null })
    expect(db.prepare(`SELECT summaryApiKey, summaryFromEnv FROM PresetApiKeys WHERE presetId = 'p1'`).get()).toEqual({ summaryApiKey: null, summaryFromEnv: 0 })
  })

  it('summaryModelType 只接受 anthropic / openai / ollama / deepseek 或 NULL', () => {
    const insert = db.prepare(`INSERT INTO Presets (presetId, name, characterId, summaryModelType, systemPrompt, createdAt, updatedAt) VALUES (?, 'n', 'c', ?, 's', 0, 0)`)

    for (const type of ['anthropic', 'openai', 'ollama', 'deepseek', null]) {
      expect(() => insert.run(`ok-${type}`, type)).not.toThrow()
    }
    expect(() => insert.run('bad', 'bogus')).toThrow()
  })
})

describe('DB 迁移 v13 从 v12 升级', () => {
  it('v12 库升级后保留既有 Presets 与 PresetApiKeys 数据，新增列取默认值，user_version 为 16', () => {
    initDb()
    db.exec(`DELETE FROM Presets; DELETE FROM PresetApiKeys`)
    db.prepare(`INSERT INTO Presets (presetId, name, characterId, modelType, modelName, systemPrompt, createdAt, updatedAt) VALUES ('p1', '角色一', 'char-001', 'openai', 'gpt-4o', '你是角色一', 1, 2)`).run()
    db.prepare(`INSERT INTO PresetApiKeys (presetId, provider, apiKey, fromEnv) VALUES ('p1', 'openai', 'sk-old', 1)`).run()
    db.exec(`
      ALTER TABLE PresetApiKeys DROP COLUMN summaryApiKey;
      ALTER TABLE PresetApiKeys DROP COLUMN summaryFromEnv;
      ALTER TABLE Presets DROP COLUMN summaryModelType;
      ALTER TABLE Presets DROP COLUMN summaryModelName;
      ALTER TABLE Messages DROP COLUMN emotionTag;
      ALTER TABLE Messages DROP COLUMN emoteTag;
      DROP TABLE PersonaVersions;
    `)
    db.pragma('user_version = 12')
    expect((db.pragma('table_info(Presets)') as { name: string }[]).map(c => c.name)).not.toContain('summaryModelType')

    initDb()

    expect(db.pragma('user_version', { simple: true })).toBe(16)
    expect(db.prepare(`SELECT * FROM Presets WHERE presetId = 'p1'`).get()).toMatchObject({
      modelType: 'openai', modelName: 'gpt-4o', createdAt: 1, updatedAt: 2, summaryModelType: null, summaryModelName: null,
    })
    expect(db.prepare(`SELECT * FROM PresetApiKeys WHERE presetId = 'p1'`).get()).toEqual({
      presetId: 'p1', provider: 'openai', apiKey: 'sk-old', fromEnv: 1, summaryApiKey: null, summaryFromEnv: 0,
    })
    expect(() => db.prepare(`UPDATE Presets SET summaryModelType = 'bogus'`).run()).toThrow()
    db.exec(`DELETE FROM Presets; DELETE FROM PresetApiKeys`)
  })
})

describe('DB 迁移 v15 从 v14 升级（自定义服务）', () => {
  it('保留既有角色与角色 key，之后 modelType / summaryModelType = custom 与 provider = custom 可写入', () => {
    initDb()
    db.exec(`
      DROP TABLE Presets;
      CREATE TABLE Presets (
        presetId TEXT PRIMARY KEY, name TEXT NOT NULL, characterId TEXT NOT NULL,
        modelType TEXT CHECK(modelType IS NULL OR modelType IN ('anthropic', 'openai', 'ollama', 'deepseek')),
        modelName TEXT, wallpaperPath TEXT, displayConfig TEXT, systemPrompt TEXT NOT NULL,
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, addressForms TEXT,
        summaryModelType TEXT CHECK(summaryModelType IS NULL OR summaryModelType IN ('anthropic', 'openai', 'ollama', 'deepseek')),
        summaryModelName TEXT
      );
      DROP TABLE PresetApiKeys;
      CREATE TABLE PresetApiKeys (
        presetId TEXT NOT NULL, provider TEXT NOT NULL CHECK(provider IN ('anthropic', 'openai', 'deepseek')),
        apiKey TEXT, fromEnv INTEGER NOT NULL DEFAULT 0, summaryApiKey TEXT, summaryFromEnv INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (presetId, provider)
      );
      DROP TABLE PersonaVersions;
    `)
    db.prepare(`INSERT INTO Presets VALUES ('p1', '角色一', 'char-001', 'openai', 'gpt-4o', 'bg.png', '{}', '你是角色一', 1, 2, '["主人"]', 'deepseek', 'ds')`).run()
    db.prepare(`INSERT INTO PresetApiKeys VALUES ('p1', 'openai', 'sk-old', 1, 'sk-sum', 0)`).run()
    expect(() => db.prepare(`UPDATE Presets SET modelType = 'custom'`).run()).toThrow()
    db.pragma('user_version = 14')

    initDb()

    expect(db.pragma('user_version', { simple: true })).toBe(16)
    expect(db.prepare(`SELECT * FROM Presets WHERE presetId = 'p1'`).get()).toEqual({
      presetId: 'p1', name: '角色一', characterId: 'char-001', modelType: 'openai', modelName: 'gpt-4o', wallpaperPath: 'bg.png',
      displayConfig: '{}', systemPrompt: '你是角色一', createdAt: 1, updatedAt: 2, addressForms: '["主人"]', summaryModelType: 'deepseek', summaryModelName: 'ds',
    })
    expect(db.prepare(`SELECT * FROM PresetApiKeys WHERE presetId = 'p1'`).get()).toEqual({
      presetId: 'p1', provider: 'openai', apiKey: 'sk-old', fromEnv: 1, summaryApiKey: 'sk-sum', summaryFromEnv: 0,
    })
    expect(() => db.prepare(`UPDATE Presets SET modelType = 'custom', summaryModelType = 'custom'`).run()).not.toThrow()
    expect(() => db.prepare(`INSERT INTO PresetApiKeys (presetId, provider, apiKey) VALUES ('p1', 'custom', 'k')`).run()).not.toThrow()
    expect(() => db.prepare(`UPDATE Presets SET modelType = 'bogus'`).run()).toThrow()
    expect(() => db.prepare(`INSERT INTO PresetApiKeys (presetId, provider) VALUES ('p1', 'ollama')`).run()).toThrow()
    db.exec(`DELETE FROM Presets; DELETE FROM PresetApiKeys`)
  })
})
