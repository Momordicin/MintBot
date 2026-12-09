// services/core/db/index.ts — SQLite 数据库连接与建表/迁移（better-sqlite3 + sqlite-vec 向量扩展 + libsimple 分词扩展）
// 用法：被 import 时即按 DB_PATH（缺省 ./data/db.sqlite）建目录、打开连接并启用 WAL，导出 db；index.ts 的 start() 与 db/seed.ts 调 initDb() 加载扩展、建表并执行 user_version 迁移，返回 { needsFtsBackfill }；session/queries.ts 直接用 db，并在删除事务提交后调 checkpointTruncate(logPrefix)
// 对应文件：services/core/index.ts / services/core/db/seed.ts / services/core/session/queries.ts / services/core/db/index.test.ts / services/core/db/guard.test.ts
import DatabaseConstructor, { Database } from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec'
import path from 'path'
import fs from 'fs'
import * as dotenv from 'dotenv'


dotenv.config({ quiet: true })
 
const DB_PATH = process.env.DB_PATH ?? './data/db.sqlite'

if (process.env.VITEST && DB_PATH !== ':memory:') {
  throw new Error(`[DB] refusing to open "${DB_PATH}" under vitest; DB_PATH must be :memory:`)
}
 
const dbDir = path.dirname(DB_PATH)
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true })
}
 
export const db: Database = new DatabaseConstructor(DB_PATH);
 
db.pragma('journal_mode = WAL')
db.pragma('secure_delete = ON')
 
function runMigrations(): { needsFtsBackfill: boolean } {
  const current = db.pragma('user_version', { simple: true }) as number
  let needsFtsBackfill = false

  if (current < 1) {
    db.exec(`ALTER TABLE Presets ADD COLUMN wallpaperPath TEXT`)
    db.pragma('user_version = 1')
    console.log('[DB] Migration v1: added wallpaperPath to Presets')
  }

  if (current < 2) {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS message_embeddings USING vec0(
      message_id INTEGER PRIMARY KEY,
      embedding FLOAT[1024]
    )
  `)
  db.pragma('user_version = 2')
  console.log('[DB] Migration v2: created message_embeddings vec table')
  }

  if (current < 3) {
    db.exec(`
      DROP TABLE IF EXISTS message_embeddings;

      CREATE VIRTUAL TABLE message_embeddings USING vec0(
        message_id INTEGER PRIMARY KEY,
        session_id TEXT PARTITION KEY,
        embedding FLOAT[1024]
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(
        content,
        message_id UNINDEXED,
        session_id UNINDEXED,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS MessageEntities (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        messageId   INTEGER NOT NULL,
        sessionId   TEXT    NOT NULL,
        type        TEXT    NOT NULL,  -- person / event / preference / place / other
        value       TEXT    NOT NULL,
        validFrom   INTEGER NOT NULL,  -- Unix 毫秒，事实生效时间
        validUntil  INTEGER,           -- NULL 表示当前仍有效，双时态设计
        createdAt   INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_entities_session ON MessageEntities(sessionId);
      CREATE INDEX IF NOT EXISTS idx_entities_type ON MessageEntities(sessionId, type);
    `)
    db.pragma('user_version = 3')
    console.log('[DB] Migration v3: repartitioned message_embeddings by session_id, added message_fts + MessageEntities')
  }

  if (current < 4) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS EmotionStates (
        sessionId          TEXT    PRIMARY KEY,
        selfLabel          TEXT    NOT NULL,
        selfIntensity      REAL    NOT NULL,
        perceivedUserLabel TEXT,
        perceivedUserIntensity REAL,
        updatedAt          INTEGER NOT NULL
      );
    `)
    db.pragma('user_version = 4')
    console.log('[DB] Migration v4: created EmotionStates table')
  }

  if (current < 5) {
    db.exec(`DROP TABLE IF EXISTS message_fts`)
    db.exec(`
      CREATE VIRTUAL TABLE message_fts USING fts5(
        content,
        message_id UNINDEXED,
        session_id UNINDEXED,
        tokenize = 'simple'
      );
    `)

    needsFtsBackfill = true

    db.pragma('user_version = 5')
    console.log('[DB] Migration v5: switched message_fts tokenizer to simple (Chinese substring search), needs FTS backfill')
  }

  if (current < 6) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_entities_messageId ON MessageEntities(messageId)`)
    db.pragma('user_version = 6')
    console.log('[DB] Migration v6: added messageId index to MessageEntities')
  }

  if (current < 7) {
    db.exec(`ALTER TABLE Presets ADD COLUMN displayConfig TEXT`)
    db.pragma('user_version = 7')
    console.log('[DB] Migration v7: added displayConfig to Presets')
  }

  if (current < 8) {
    const migrateV8 = db.transaction(() => {
      db.exec(`
        CREATE TABLE Presets_new (
          presetId     TEXT    PRIMARY KEY,
          name         TEXT    NOT NULL,
          characterId  TEXT    NOT NULL,
          modelType    TEXT    CHECK(modelType IS NULL OR modelType IN ('anthropic', 'openai', 'ollama')),
          modelName    TEXT,
          wallpaperPath TEXT,
          displayConfig TEXT,
          systemPrompt TEXT    NOT NULL,
          createdAt    INTEGER NOT NULL,
          updatedAt    INTEGER NOT NULL
        );
        INSERT INTO Presets_new SELECT presetId, name, characterId, modelType, modelName, wallpaperPath, displayConfig, systemPrompt, createdAt, updatedAt FROM Presets;
        DROP TABLE Presets;
        ALTER TABLE Presets_new RENAME TO Presets;
      `)
      db.pragma('user_version = 8')
    })
    migrateV8()
    console.log('[DB] Migration v8: Presets.modelType/modelName now nullable (no override falls back to global modelProvider config)')
  }

  if (current < 9) {
    db.exec(`ALTER TABLE Presets ADD COLUMN addressForms TEXT`)
    db.pragma('user_version = 9')
    console.log('[DB] Migration v9: added addressForms to Presets')
  }

  if (current < 10) {
    const migrateV10 = db.transaction(() => {
      db.exec(`
        CREATE TABLE Presets_new (
          presetId     TEXT    PRIMARY KEY,
          name         TEXT    NOT NULL,
          characterId  TEXT    NOT NULL,
          modelType    TEXT    CHECK(modelType IS NULL OR modelType IN ('anthropic', 'openai', 'ollama', 'deepseek')),
          modelName    TEXT,
          wallpaperPath TEXT,
          displayConfig TEXT,
          systemPrompt TEXT    NOT NULL,
          createdAt    INTEGER NOT NULL,
          updatedAt    INTEGER NOT NULL,
          addressForms TEXT
        );
        INSERT INTO Presets_new SELECT presetId, name, characterId, modelType, modelName, wallpaperPath, displayConfig, systemPrompt, createdAt, updatedAt, addressForms FROM Presets;
        DROP TABLE Presets;
        ALTER TABLE Presets_new RENAME TO Presets;
      `)
      db.pragma('user_version = 10')
    })
    migrateV10()
    console.log('[DB] Migration v10: Presets.modelType CHECK constraint now allows deepseek')
  }

  if (current < 11) {
    db.transaction(() => {
      db.exec(`INSERT INTO message_fts(message_fts, rank) VALUES('secure-delete', 1)`)
      db.exec(`INSERT INTO message_fts(message_fts) VALUES('optimize')`)
    })()
    db.exec('VACUUM')
    checkpointTruncate('[DB]')
    db.pragma('user_version = 11')
    console.log('[DB] Migration v11: enabled message_fts secure-delete, rewrote the database file to purge deleted content')
  }

  if (current < 12) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE PresetApiKeys (
          presetId TEXT NOT NULL,
          provider TEXT NOT NULL CHECK(provider IN ('anthropic', 'openai', 'deepseek')),
          apiKey   TEXT,
          fromEnv  INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (presetId, provider)
        )
      `)
      db.pragma('user_version = 12')
    })()
    console.log('[DB] Migration v12: created PresetApiKeys table')
  }

  if (current < 13) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE PresetApiKeys ADD COLUMN summaryApiKey TEXT;
        ALTER TABLE PresetApiKeys ADD COLUMN summaryFromEnv INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE Presets ADD COLUMN summaryModelType TEXT CHECK(summaryModelType IS NULL OR summaryModelType IN ('anthropic', 'openai', 'ollama', 'deepseek'));
        ALTER TABLE Presets ADD COLUMN summaryModelName TEXT;
      `)
      db.pragma('user_version = 13')
    })()
    console.log('[DB] Migration v13: added role summary model columns to Presets and PresetApiKeys')
  }

  if (current < 14) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE Messages ADD COLUMN emotionTag TEXT;
        ALTER TABLE Messages ADD COLUMN emoteTag TEXT;
      `)
      db.pragma('user_version = 14')
    })()
    console.log('[DB] Migration v14: added emotionTag and emoteTag to Messages')
  }

  if (current < 15) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE Presets_new (
          presetId     TEXT    PRIMARY KEY,
          name         TEXT    NOT NULL,
          characterId  TEXT    NOT NULL,
          modelType    TEXT    CHECK(modelType IS NULL OR modelType IN ('anthropic', 'openai', 'ollama', 'deepseek', 'custom')),
          modelName    TEXT,
          wallpaperPath TEXT,
          displayConfig TEXT,
          systemPrompt TEXT    NOT NULL,
          createdAt    INTEGER NOT NULL,
          updatedAt    INTEGER NOT NULL,
          addressForms TEXT,
          summaryModelType TEXT CHECK(summaryModelType IS NULL OR summaryModelType IN ('anthropic', 'openai', 'ollama', 'deepseek', 'custom')),
          summaryModelName TEXT
        );
        INSERT INTO Presets_new SELECT presetId, name, characterId, modelType, modelName, wallpaperPath, displayConfig, systemPrompt, createdAt, updatedAt, addressForms, summaryModelType, summaryModelName FROM Presets;
        DROP TABLE Presets;
        ALTER TABLE Presets_new RENAME TO Presets;

        CREATE TABLE PresetApiKeys_new (
          presetId TEXT NOT NULL,
          provider TEXT NOT NULL CHECK(provider IN ('anthropic', 'openai', 'deepseek', 'custom')),
          apiKey   TEXT,
          fromEnv  INTEGER NOT NULL DEFAULT 0,
          summaryApiKey TEXT,
          summaryFromEnv INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (presetId, provider)
        );
        INSERT INTO PresetApiKeys_new SELECT presetId, provider, apiKey, fromEnv, summaryApiKey, summaryFromEnv FROM PresetApiKeys;
        DROP TABLE PresetApiKeys;
        ALTER TABLE PresetApiKeys_new RENAME TO PresetApiKeys;
      `)
      db.pragma('user_version = 15')
    })()
    console.log('[DB] Migration v15: Presets model type and PresetApiKeys provider CHECK constraints now allow custom')
  }

  if (current < 16) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE PersonaVersions (
          id           INTEGER PRIMARY KEY AUTOINCREMENT,
          presetId     TEXT    NOT NULL,
          systemPrompt TEXT    NOT NULL,
          source       TEXT    NOT NULL CHECK(source IN ('manual', 'autoconfig', 'restore')),
          createdAt    INTEGER NOT NULL
        );
        CREATE INDEX idx_persona_versions_preset ON PersonaVersions(presetId, createdAt);
      `)
      db.pragma('user_version = 16')
    })()
    console.log('[DB] Migration v16: created PersonaVersions table')
  }

  return { needsFtsBackfill }
}

export function checkpointTruncate(logPrefix: string): void {
  try {
    const rows = db.pragma('wal_checkpoint(TRUNCATE)') as { busy: number; log: number; checkpointed: number }[]
    const { busy, log, checkpointed } = rows[0]
    if (busy !== 0 || (log > 0 && checkpointed < log)) {
      console.warn(`${logPrefix} WAL checkpoint(TRUNCATE) did not complete (busy=${busy}, log=${log}, checkpointed=${checkpointed}); deleted content may remain in the -wal file`)
    }
  } catch (err) {
    console.warn(`${logPrefix} WAL checkpoint(TRUNCATE) failed; deleted content may remain in the -wal file:`, err)
  }
}

function getLibsimplePath(): string {
  let dirName: string
  let libFileName: string
  if (process.platform === 'win32') {
    dirName = 'libsimple-windows-x64'
    libFileName = 'simple.dll'
  } else if (process.platform === 'darwin') {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
    dirName = `libsimple-osx-${arch}`
    libFileName = 'libsimple.dylib'
  } else {
    throw new Error(`libsimple 目前只支持 Windows / macOS，当前平台是 ${process.platform}，暂不支持`)
  }
  return path.resolve(process.cwd(), 'services/core/db/vendor', dirName, libFileName)
}

export function initDb(): { needsFtsBackfill: boolean } {
  sqliteVec.load(db)
  db.loadExtension(getLibsimplePath())
  db.exec(`
    CREATE TABLE IF NOT EXISTS Presets (
      presetId     TEXT    PRIMARY KEY,
      name         TEXT    NOT NULL,
      characterId  TEXT    NOT NULL,
      modelType    TEXT    NOT NULL CHECK(modelType IN ('anthropic', 'openai', 'ollama')),
      modelName    TEXT    NOT NULL,
      systemPrompt TEXT    NOT NULL,
      createdAt    INTEGER NOT NULL,
      updatedAt    INTEGER NOT NULL
    );
 
    CREATE TABLE IF NOT EXISTS Sessions (
      sessionId      TEXT    PRIMARY KEY,
      presetId       TEXT    NOT NULL,
      presetSnapshot TEXT    NOT NULL,
      title          TEXT,
      createdAt      INTEGER NOT NULL,
      lastActiveAt   INTEGER NOT NULL
    );
 
    CREATE TABLE IF NOT EXISTS Messages (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      sessionId      TEXT    NOT NULL,
      role           TEXT    NOT NULL CHECK(role IN ('system', 'user', 'assistant')),
      content        TEXT    NOT NULL,
      createdAt      INTEGER NOT NULL,
      embedded       INTEGER NOT NULL DEFAULT 0,
      summarized     INTEGER NOT NULL DEFAULT 0,
      visibleToUser  INTEGER NOT NULL DEFAULT 1,
      trigger        TEXT    CHECK(trigger IN ('user', 'scheduler', 'emotion', 'admin')),
      triggerEventId INTEGER
    );
 
    CREATE TABLE IF NOT EXISTS Summaries (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      sessionId     TEXT    NOT NULL,
      content       TEXT    NOT NULL,
      fromMessageId INTEGER NOT NULL,
      toMessageId   INTEGER NOT NULL,
      createdAt     INTEGER NOT NULL
    );
 
    CREATE INDEX IF NOT EXISTS idx_messages_session ON Messages(sessionId, createdAt);
    CREATE INDEX IF NOT EXISTS idx_messages_visible ON Messages(sessionId, visibleToUser);
    CREATE INDEX IF NOT EXISTS idx_summaries_session ON Summaries(sessionId);
  `)
 
  const { needsFtsBackfill } = runMigrations()
  console.log('[DB] Initialized')
  return { needsFtsBackfill }
}