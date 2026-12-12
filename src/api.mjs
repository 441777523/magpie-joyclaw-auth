import { randomUUID } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  CLIENT_UA,
  CLIENT_VERSION,
  CLIENT_WAKEUP_URL,
  EXCHANGE_KEY_URL,
  USER_AMOUNT_URL,
  USER_INFO_URL,
} from "./constants.mjs"
import { _pure } from "./pure.mjs"

function isAuthExpired(r) {
  return r.status === 401 || r.status === 403 || r.json?.code === 401 || r.json?.code === 403
}

function isSafeHeaderValue(val) {
  return typeof val === "string" && val.length > 0 && /^[\t\x20-\x7E]+$/.test(val)
}

function ptKeyExpiredError(ptKey, status = 401) {
  const msg = _pure.looksLikeJdWebPtKey(ptKey)
    ? "该 ptKey 无效（账号未登录）：京东购物网页端抓到的 app_open.../AAJ... Cookie 不能用于 JoyClaw，请改用 JoyClaw 客户端状态目录中的 32 位十六进制 ptKey，或直接上传 team-auth.json / team-user.json / joyteam.json"
    : "ptKey 无效或已过期（账号未登录），请从 JoyClaw 客户端重新获取 32 位 ptKey 或直接上传 team-auth.json / joyteam.json"
  return Object.assign(new Error(msg), { status, signIn: "expired" })
}

function readJsonSafe(filePath) {
  try {
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/u, "")
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * Cross-platform JoyClaw desktop client state directory candidates.
 */
export function joyclawStateDirCandidates() {
  const list = []
  if (process.env.JOYCLAW_STATE_DIR) {
    list.push(process.env.JOYCLAW_STATE_DIR)
  }
  const home = homedir()
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || join(home, "AppData", "Roaming")
    const localAppData = process.env.LOCALAPPDATA || join(home, "AppData", "Local")
    list.push(join(appData, "JoyClaw", "state"))
    list.push(join(appData, "joyclaw", "state"))
    list.push(join(localAppData, "JoyClaw", "state"))
    list.push(join(localAppData, "joyclaw", "state"))
  } else if (process.platform === "darwin") {
    list.push(join(home, "Library", "Application Support", "JoyClaw", "state"))
    list.push(join(home, "Library", "Application Support", "joyclaw", "state"))
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || join(home, ".config")
    list.push(join(xdg, "JoyClaw", "state"))
    list.push(join(xdg, "joyclaw", "state"))
  }
  return [...new Set(list)]
}

/**
 * Discover local JoyClaw desktop credentials (apiKey, ptKey, local models).
 */
export function discoverLocalJoyClaw() {
  for (const stateDir of joyclawStateDirCandidates()) {
    if (!existsSync(stateDir)) continue
    const teamAuth = readJsonSafe(join(stateDir, "team-auth.json"))
    const teamUser = readJsonSafe(join(stateDir, "team-user.json"))
    const joyteam = readJsonSafe(join(stateDir, "joyteam.json"))
    const ptKey = String(
      teamAuth?.token || teamUser?.ptKey || joyteam?.env?.PT_KEY || joyteam?.env?.ptKey || ""
    ).trim()

    let apiKey = ""
    let models = []
    const agentsDir = join(stateDir, "agents")
    if (existsSync(agentsDir)) {
      let agentNames = []
      try {
        agentNames = readdirSync(agentsDir)
      } catch {
        agentNames = []
      }
      for (const name of agentNames) {
        const modelsJson = readJsonSafe(join(agentsDir, name, "agent", "models.json"))
        const prov = modelsJson?.providers?.["custom-ai-api-jdcloud-com"]
        if (prov?.apiKey) {
          apiKey = String(prov.apiKey).trim()
          if (Array.isArray(prov.models)) models = prov.models
          break
        }
      }
    }

    if (!apiKey || models.length === 0) {
      const rootProv = joyteam?.models?.providers?.["custom-ai-api-jdcloud-com"]
      if (!apiKey && rootProv?.apiKey) {
        apiKey = String(rootProv.apiKey).trim()
      }
      if (models.length === 0 && Array.isArray(rootProv?.models)) {
        models = rootProv.models
      }
    }

    if (apiKey || ptKey) {
      return {
        stateDir,
        apiKey,
        ptKey,
        userId: String(teamUser?.userId || "").trim(),
        realName: String(teamUser?.realName || "").trim(),
        models,
      }
    }
  }
  return null
}

/**
 * Combine a timeout signal with an optional caller AbortSignal.
 * Uses AbortSignal.any when available, with a Node 20-compatible fallback that
 * preserves both timeout and caller cancellation.
 */
export function makeAbortSignal(timeoutMs, callerSignal) {
  if (!callerSignal) return { signal: AbortSignal.timeout(timeoutMs), cleanup: () => {} }
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), callerSignal]), cleanup: () => {} }
  }
  const ac = new AbortController()
  const onAbort = () => ac.abort(callerSignal.reason)
  if (callerSignal.aborted) {
    ac.abort(callerSignal.reason)
    return { signal: ac.signal, cleanup: () => {} }
  }
  callerSignal.addEventListener("abort", onAbort, { once: true })
  const timer = setTimeout(() => {
    ac.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"))
  }, timeoutMs)
  if (typeof timer.unref === "function") timer.unref()
  return {
    signal: ac.signal,
    cleanup: () => {
      clearTimeout(timer)
      callerSignal.removeEventListener("abort", onAbort)
    },
  }
}

async function getJson(url, headers, fetcher = fetch, signal) {
  const { signal: combined, cleanup } = makeAbortSignal(20_000, signal)
  try {
    const res = await fetcher(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": CLIENT_UA,
        ...headers,
      },
      signal: combined,
    })
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return { status: res.status, json, text }
  } finally {
    cleanup()
  }
}

/**
 * Fetch user identity (userId / realName) using ptKey.
 */
export async function fetchUserInfo(ptKey, fetcher = fetch, { signal } = {}) {
  if (!ptKey) return null
  if (!isSafeHeaderValue(ptKey)) {
    throw Object.assign(
      new Error("ptKey 格式无效（含换行或非法字符），请粘贴 32 位 ptKey 或上传有效的 JSON 配置文件"),
      { status: 400 }
    )
  }
  const r = await getJson(USER_INFO_URL, { ptKey }, fetcher, signal)
  if (isAuthExpired(r)) {
    throw ptKeyExpiredError(ptKey, r.status === 200 ? 401 : r.status)
  }
  if (r.json?.code === 0 && r.json?.data) return r.json.data
  return null
}

/**
 * Exchange ptKey for JoyClaw Bearer API Key.
 */
export async function exchangeApiKey(ptKey, fetcher = fetch, { signal } = {}) {
  if (!ptKey) return null
  if (!isSafeHeaderValue(ptKey)) {
    throw Object.assign(
      new Error("ptKey 格式无效（含换行或非法字符），请粘贴 32 位 ptKey 或上传有效的 JSON 配置文件"),
      { status: 400 }
    )
  }
  const r = await getJson(EXCHANGE_KEY_URL, { "content-type": "application/json", ptKey }, fetcher, signal)
  if (isAuthExpired(r)) {
    throw ptKeyExpiredError(ptKey, r.status === 200 ? 401 : r.status)
  }
  if (r.json?.code === 0 || r.json?.code === "0") {
    const rawData = r.json?.data
    const candidate =
      typeof rawData === "string"
        ? rawData.trim()
        : rawData && typeof rawData === "object"
          ? String(rawData.apiKey ?? rawData.key ?? rawData.access ?? "").trim()
          : ""
    if (candidate && _pure.looksLikeJoyClawApiKey(candidate)) {
      return candidate
    }
    throw new Error(
      candidate
        ? `换取 JoyClaw API Key 失败：上游返回的 Key 格式异常（非 JoyClaw-...）`
        : "换取 JoyClaw API Key 失败：上游返回成功但缺少可用 API Key（请确认该账号已在 JoyClaw 开通使用权限或重新登录）"
    )
  }
  throw new Error(r.json?.msg || `换取 JoyClaw API Key 失败（HTTP ${r.status}）`)
}

/**
 * Fetch JoyClaw points balance via /api/saas/coupon/v1/getUserAmount?channelCode=JoyClaw.
 * Requires both Authorization: Bearer <apiKey> and ptKey headers.
 */
export async function fetchUserAmount(apiKey, ptKey, fetcher = fetch, { signal } = {}) {
  if (!isSafeHeaderValue(apiKey) || !isSafeHeaderValue(ptKey)) {
    throw Object.assign(new Error("JoyClaw 凭证格式无效，请重新登录"), {
      status: 401,
      signIn: "expired",
    })
  }
  const r = await getJson(
    USER_AMOUNT_URL,
    {
      authorization: `Bearer ${apiKey}`,
      ptKey,
    },
    fetcher,
    signal
  )
  if (isAuthExpired(r)) {
    throw Object.assign(new Error("JoyClaw 登录态已失效，请重新登录"), {
      status: r.status === 200 ? 401 : r.status,
      signIn: "expired",
    })
  }
  if (r.json?.code === 0 || r.json?.code === "0") {
    if (r.json?.data && typeof r.json.data === "object") return r.json.data
    throw new Error("查询 JoyClaw 积分失败：上游返回成功但缺少积分数据（data 为空）")
  }
  throw new Error(r.json?.msg || `查询 JoyClaw 积分失败（HTTP ${r.status}）`)
}

/**
 * Trigger JoyClaw's daily first-wakeup check-in via pure HTTP.
 * Endpoint: POST https://joyclaw-api.jd.com/api/saas/joyclawbase/v1/report-client-wakeup
 * Returns { status, json, text } where json.data > 0 indicates granted daily points.
 */
export async function reportClientWakeup(
  { ptKey, userId = "", userName = "", deviceNo = "", joyclawVersion = CLIENT_VERSION } = {},
  fetcher = fetch,
  { signal } = {}
) {
  const pin = [userId, userName]
    .map((v) => String(v ?? "").trim())
    .find((v) => v && /^[\t\x20-\x7E\x80-\xFF]+$/.test(v))

  const headers = {
    "content-type": "application/json",
    accept: "application/json",
    "user-agent": CLIENT_UA,
    authorization: `Bearer ${ptKey}`,
    ptkey: ptKey,
    "x-timestamp": String(Date.now()),
    "x-nonce": randomUUID(),
    ...(pin ? { "x-pin": pin } : {}),
  }

  const body = {
    joyclawVersion,
    triggerMoment: "daily_first_wakeup",
    ...(deviceNo ? { deviceNo } : {}),
  }

  const { signal: combined, cleanup } = makeAbortSignal(30_000, signal)
  let res
  let text
  try {
    res = await fetcher(CLIENT_WAKEUP_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: combined,
    })
    text = await res.text()
  } finally {
    cleanup()
  }
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  if (res.status === 401 || res.status === 403 || json?.code === 401 || json?.code === 403) {
    throw ptKeyExpiredError(ptKey, res.status === 200 ? 401 : res.status)
  }
  return { status: res.status, json, text }
}
