import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { deserializeStore, serializeStore, applyGovernance } from './memory.logic.js'
import { redactEntries } from './redact.logic.js'

/**
 * P1 记忆持久化：单一 JSON 文件，落在 $DSH_HOME 下（沿用现有插件验证过的范式）。
 * 原子写（tmp + rename），读失败安全降级为空，治理在每次加载时执行。
 *
 * 脱敏双向网关：落盘前（saveEntries）与读出时（loadEntries）都过 redactEntries。
 * 一处覆盖全部写入/读取路径，并清洗历史遗留的敏感数据——原文永不落盘、永不注入。
 */
const STORE_PATH = join(process.env.DSH_HOME || join(homedir(), '.dsh'), '.dsh-error-evolution-memory.json')

export function storePath() { return STORE_PATH }

export function loadEntries() {
  try {
    if (!existsSync(STORE_PATH)) return []
    const raw = readFileSync(STORE_PATH, 'utf8')
    // 读出即脱敏：清洗历史遗留数据，防止旧敏感信息注入 prompt
    return redactEntries(applyGovernance(deserializeStore(raw))).entries
  } catch {
    return []
  }
}

export function saveEntries(entries) {
  try {
    // 落盘即脱敏：任何路径写入的敏感信息都在原子写前替换为占位符
    const governed = applyGovernance(redactEntries(entries).entries)
    mkdirSync(dirname(STORE_PATH), { recursive: true })
    const tmp = `${STORE_PATH}.tmp-${process.pid}`
    writeFileSync(tmp, serializeStore(governed), 'utf8')
    renameSync(tmp, STORE_PATH)
    return true
  } catch {
    return false
  }
}
