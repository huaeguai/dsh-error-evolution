/**
 * 运行时验证环境解析（跨机器可移植）
 *
 * 优先级：环境变量 > 当前仓库相对路径/本机 DSH 安装探测 > 历史开发机路径兜底。
 * 让 GitHub 上任意机器 clone 后直接 `node test-*.mjs` 即可跑通全量回归，
 * 不再依赖某台开发机的绝对路径（含 DSH 与用户目录分盘安装的情况）。
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CORDIS_REL = join('node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js')

function firstExisting(paths) {
  for (const p of paths) {
    if (p && existsSync(p)) return p
  }
  return undefined
}

/** 收集 Windows 候选盘符：DSH_HOME / cwd / execPath 所在盘优先，再扫常见盘 */
function windowsDrives() {
  const drives = new Set()
  for (const src of [process.env.DSH_HOME, process.cwd(), homedir(), process.execPath]) {
    const m = String(src || '').match(/^([A-Za-z]):/)
    if (m) drives.add(m[1].toUpperCase())
  }
  for (const d of ['C', 'D', 'E', 'F']) {
    if (existsSync(d + ':/')) drives.add(d)
  }
  return [...drives]
}

/** 插件 bundle 入口：相对当前 verify/ 目录定位，允许环境变量覆盖 */
export const BUNDLE = process.env.DSH_ERROR_EVOLUTION_BUNDLE
  || resolve(HERE, '..', 'bundle', 'index.js')

/** 本机 cordis 入口：按环境变量 → 常见安装位置 → 历史路径兜底探测 */
export const CORDIS = (() => {
  const local = process.env.LOCALAPPDATA
  const appdata = process.env.APPDATA
  const home = homedir() || ''
  const user = home.split(/[\\/]/).filter(Boolean).pop() || ''
  const winRel = ['Users', user, 'AppData', 'Local', 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', CORDIS_REL].join('/')

  const candidates = [
    process.env.DSH_CORDIS_PATH,
    local && join(local, 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', CORDIS_REL),
    appdata && join(appdata, 'Local', 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', CORDIS_REL),
    ...windowsDrives().map(d => d + ':/' + winRel),
    join(home, '.local', 'share', 'DeepSeek Harness', 'resources', 'app', 'dsh', CORDIS_REL),
    '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/' + CORDIS_REL,
    '/opt/DeepSeek Harness/resources/app/dsh/' + CORDIS_REL,
    'D:/DeepSeek Harness/022rc5/resources/app/dsh/' + CORDIS_REL,
  ]
  const found = firstExisting(candidates)
  if (found) return found
  throw new Error(
    '未找到 @deepseek-ai/cordis。请设置环境变量 DSH_CORDIS_PATH 指向本机 cordis/lib/index.js。\n'
    + '已探测路径：\n' + candidates.filter(Boolean).map(p => '  - ' + p).join('\n')
  )
})()
