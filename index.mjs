import {
  API_URL,
  DEFAULT_EXPIRES_MS,
  ICON,
  NPM,
  PROVIDER,
  PROVIDER_NAME,
  USAGE_CACHE_TTL_MS,
  USAGE_FAIL_TTL_MS,
} from "./src/constants.mjs"
import { _pure } from "./src/pure.mjs"
import { discoverLocalJoyClaw, exchangeApiKey, fetchUserAmount, fetchUserInfo } from "./src/api.mjs"
import { joyclawFetch } from "./src/chat.mjs"
import { beijingDayKey, cleanupLegacyTempInstances, runJoyClawCheckin } from "./src/checkin.mjs"

export const _internal = { _pure, discoverLocalJoyClaw, cleanupLegacyTempInstances, runJoyClawCheckin, beijingDayKey }

const AUTO_CLAIM_FAIL_COOLDOWN_MS = 5 * 60 * 1000
let legacyTempCleaned = false

export const JoyClawAuthPlugin = async ({ client } = {}, options = {}) => {
  const fetchImpl = typeof options?.fetchImpl === "function" ? options.fetchImpl : fetch
  const nowFn = typeof options?.now === "function" ? options.now : Date.now
  if (!legacyTempCleaned) {
    legacyTempCleaned = true
    cleanupLegacyTempInstances()
  }
  const usageCache = new Map() // usageKey -> { at, day, value }
  const usageInFlight = new Map() // usageKey -> Promise
  const autoClaimedDay = new Map() // accountKey -> "YYYY-MM-DD" (Beijing)
  const autoClaimFailAt = new Map() // accountKey -> epoch ms
  const autoClaimInFlight = new Map() // accountKey -> Promise

  const accountKeyOf = (credential) =>
    String(credential?.uid || credential?.ptKey || credential?.apiKey || "")

  const usageCacheKeyOf = (credential) =>
    `${credential?.apiKey || ""}|${credential?.ptKey || ""}|${credential?.accountId || ""}`

  const clearUsageCacheFor = (apiKey) => {
    for (const k of usageCache.keys()) {
      if (k.startsWith(`${apiKey}|`)) usageCache.delete(k)
    }
  }

  const log = (message, level = "info") => {
    try {
      client?.app?.log?.({ service: PROVIDER, level, message })
    } catch {
      // ignore
    }
  }

  /**
   * Automatically claim today's 10,000 points via pure HTTP as soon as a 0-point
   * balance is observed after Beijing midnight (00:00). Deduplicated per account
   * and bounded to once per Beijing day once claimed/done.
   */
  const tryAutoClaimToday = async (credential) => {
    if (!credential?.apiKey || !credential?.ptKey) return null
    const key = accountKeyOf(credential)
    if (!key) return null
    const today = beijingDayKey(nowFn())
    if (autoClaimedDay.get(key) === today) return null

    const lastFail = autoClaimFailAt.get(key)
    if (lastFail && nowFn() - lastFail < AUTO_CLAIM_FAIL_COOLDOWN_MS) return null

    const existing = autoClaimInFlight.get(key)
    if (existing) return existing

    const task = (async () => {
      try {
        const result = await runJoyClawCheckin(credential, { log, fetcher: fetchImpl })
        if (result.outcome === "claimed" || result.outcome === "done") {
          autoClaimedDay.set(key, today)
          autoClaimFailAt.delete(key)
          clearUsageCacheFor(credential.apiKey)
          if (result.outcome === "claimed") {
            log(`凌晨零积分自动续签成功：${credential.accountId || key}（${result.message}）`)
          }
        } else {
          autoClaimFailAt.set(key, nowFn())
        }
        return result
      } catch (err) {
        autoClaimFailAt.set(key, nowFn())
        log(`自动续签异常：${String(err?.message ?? err).slice(0, 120)}`, "warn")
        return null
      } finally {
        autoClaimInFlight.delete(key)
      }
    })()

    autoClaimInFlight.set(key, task)
    return task
  }

  const readUsage = async (credential, { force = false, signal } = {}) => {
    if (!credential.ptKey) {
      return {
        ...(credential.accountId ? { user: credential.accountId } : {}),
        plan: "JoyClaw",
        windows: [
          {
            name: "积分查询",
            used: 0,
            aside: true,
            display: "未配置 ptKey（仅对话可用）",
          },
        ],
      }
    }

    const cacheKey = usageCacheKeyOf(credential)
    const today = beijingDayKey(nowFn())
    if (!force) {
      const hit = usageCache.get(cacheKey)
      const ttl = hit?.value?.error ? USAGE_FAIL_TTL_MS : USAGE_CACHE_TTL_MS
      if (hit && hit.day === today && nowFn() - hit.at < ttl) return hit.value
      const pending = usageInFlight.get(cacheKey)
      if (pending) return pending
    }

    const task = (async () => {
      let value
      try {
        let data = await fetchUserAmount(credential.apiKey, credential.ptKey, fetchImpl, { signal })
        let pts = _pure.num(data?.availablePoints, undefined)
        if (pts !== undefined && pts <= 0) {
          const claimRes = await tryAutoClaimToday(credential)
          if (claimRes?.outcome === "claimed") {
            try {
              data = await fetchUserAmount(credential.apiKey, credential.ptKey, fetchImpl, { signal })
              pts = _pure.num(data?.availablePoints, pts)
            } catch {
              // keep previous data if re-fetch hiccups
            }
          }
        }
        const windows = _pure.windowsOf(data)
        value = {
          ...(credential.accountId ? { user: credential.accountId } : {}),
          plan: "JoyClaw",
          ...(pts !== undefined ? { balance: `${_pure.formatPoints(pts)} 积分` } : {}),
          windows,
        }
      } catch (error) {
        if (error?.signIn === "expired") {
          // Separate ptKey expiry (points/check-in only) from chat API Key expiry
          let ptKeyExpired = false
          try {
            const info = await fetchUserInfo(credential.ptKey, fetchImpl, { signal })
            if (!info) ptKeyExpired = true
          } catch (infoErr) {
            if (infoErr?.signIn === "expired") ptKeyExpired = true
          }
          if (ptKeyExpired) {
            value = {
              ...(credential.accountId ? { user: credential.accountId } : {}),
              plan: "JoyClaw",
              windows: [
                {
                  name: "积分查询",
                  used: 0,
                  aside: true,
                  display: "ptKey 已过期（对话仍可用，重填 ptKey 恢复查积分与签到）",
                },
              ],
            }
          } else {
            value = {
              error: String(error?.message ?? error).slice(0, 300),
              windows: [],
              signIn: "expired",
            }
          }
        } else {
          value = {
            error: String(error?.message ?? error).slice(0, 300),
            windows: [],
          }
        }
      }

      usageCache.set(cacheKey, { at: nowFn(), day: beijingDayKey(nowFn()), value })
      return value
    })()

    if (!force) {
      usageInFlight.set(cacheKey, task)
      task.finally(() => usageInFlight.delete(cacheKey))
    }
    return task
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: NPM,
        api: API_URL,
        models: _pure.staticModels(),
      }
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 4,
      refreshLead: 60_000,

      methods: [
        {
          // One-click local JoyClaw desktop import:
          // authorize() returns immediately with opened:true + callback() per Magpie's OAuth host contract.
          type: "oauth",
          label: "从本机 JoyClaw 客户端导入（推荐）",
          authorize: async () => ({
            url: "",
            instructions: "正在读取本机 JoyClaw 客户端登录态并导入（不会打开浏览器）",
            method: "auto",
            opened: true,
            callback: async (_code, ctx) => {
              const signal = ctx?.signal
              const local = discoverLocalJoyClaw()
              if (!local) {
                return {
                  type: "failed",
                  error:
                    "未检测到本机 JoyClaw 客户端登录态（请先打开 JoyClaw 登录，或改用下方粘贴 ptKey / API Key 方式）",
                }
              }

              let apiKey = _pure.normalizeApiKey(local.apiKey)
              const ptKey = _pure.normalizePtKey(local.ptKey)
              let userId = local.userId
              let realName = local.realName

              if (ptKey) {
                try {
                  const info = await fetchUserInfo(ptKey, fetchImpl, { signal })
                  if (info?.userId) userId = String(info.userId)
                  if (info?.realName) realName = String(info.realName)
                } catch (e) {
                  if (signal?.aborted) return { type: "failed", error: "已取消登录" }
                  log(`userInfo 查询跳过：${e?.message ?? e}`, "warn")
                }
                if (!apiKey) {
                  try {
                    apiKey = _pure.normalizeApiKey(await exchangeApiKey(ptKey, fetchImpl, { signal }))
                  } catch (e) {
                    return { type: "failed", error: String(e?.message ?? e) }
                  }
                }
              }

              if (!apiKey) {
                return { type: "failed", error: "本机 JoyClaw 状态中未找到可用的 API Key" }
              }

              const accountId = realName || userId || `JoyClaw ${apiKey.slice(-6)}`
              return {
                type: "success",
                access: apiKey,
                refresh: "",
                expires: Date.now() + DEFAULT_EXPIRES_MS,
                accountId,
                uid: userId || undefined,
                ptKey: ptKey || undefined,
              }
            },
          }),
        },
        {
          // Paste ptKey OR upload/paste JoyClaw desktop JSON config (team-auth.json / team-user.json / joyteam.json / models.json):
          // type:"api" with a password prompt sets keyAsked=true in Magpie so only these prompts render.
          type: "api",
          label: "粘贴 ptKey / 上传配置文件登录（自动换取 API Key，支持查积分与签到）",
          prompts: [
            {
              type: "password",
              key: "ptKey",
              message: "JoyClaw 客户端 ptKey 或配置文件（支持上传/粘贴 team-auth.json、team-user.json、joyteam.json、models.json）",
              placeholder: "32 位十六进制 ptKey（来自 JoyClaw 客户端，非京东网页端 app_open Cookie）",
              validate: (v) => {
                const p = _pure.parseCredentialInput(v)
                return p.ptKey || p.apiKey
                  ? undefined
                  : "请粘贴 JoyClaw 32 位 ptKey 或上传客户端配置文件（team-auth.json / joyteam.json / models.json）"
              },
            },
            {
              type: "text",
              key: "note",
              message: "备注名（可选，留空自动读取账号昵称）",
              placeholder: "例如 备用号 1",
              required: false,
              validate: () => undefined,
            },
          ],
          authorize: async (inputs, ctx) => {
            const signal = ctx?.signal
            const parsed = _pure.parseCredentialInput(inputs?.ptKey)
            if (!parsed.ptKey && !parsed.apiKey) {
              return {
                type: "failed",
                error: parsed.isJson
                  ? "配置文件中未找到 ptKey（token / PT_KEY）或 JoyClaw API Key，请上传 JoyClaw 状态目录下的 team-auth.json、team-user.json、joyteam.json 或 models.json"
                  : "请粘贴 JoyClaw 32 位 ptKey 或上传客户端配置文件",
              }
            }

            let apiKey = parsed.apiKey
            const ptKey = parsed.ptKey
            let userId = parsed.userId
            let realName = parsed.realName

            if (ptKey) {
              try {
                const info = await fetchUserInfo(ptKey, fetchImpl, { signal })
                if (info?.userId) userId = String(info.userId)
                if (info?.realName) realName = String(info.realName)
                if (!apiKey || !_pure.looksLikeJoyClawApiKey(apiKey)) {
                  apiKey = _pure.normalizeApiKey(await exchangeApiKey(ptKey, fetchImpl, { signal }))
                }
              } catch (e) {
                return { type: "failed", error: String(e?.message ?? e) }
              }
            }

            if (!apiKey) {
              return { type: "failed", error: "未能换取 JoyClaw API Key，请确认 ptKey 来自 JoyClaw 客户端且未过期" }
            }

            const note = String(inputs?.note ?? "").trim()
            const accountId = note || realName || userId || `JoyClaw ${apiKey.slice(-6)}`

            return {
              type: "success",
              access: apiKey,
              refresh: "",
              expires: Date.now() + DEFAULT_EXPIRES_MS,
              accountId,
              uid: userId || undefined,
              ptKey: ptKey || undefined,
            }
          },
        },
        {
          // Direct API Key sign-in (optional ptKey for real-time points & daily check-in)
          type: "api",
          label: "粘贴 JoyClaw API Key（免客户端）",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "JoyClaw API Key（JoyClaw-... Bearer token；若误填 32 位 ptKey 会自动换取）",
              placeholder: "JoyClaw-...",
              validate: (v) => {
                const p = _pure.parseCredentialInput(v)
                return p.apiKey || p.ptKey ? undefined : "请粘贴 JoyClaw API Key（JoyClaw-...）"
              },
            },
            {
              type: "password",
              key: "ptKey",
              message: "ptKey（可选，JoyClaw 客户端 32 位 ptKey，填写后可查实时积分与每日签到）",
              placeholder: "留空也可正常对话（请勿填京东网页端 app_open Cookie）",
              required: false,
              validate: () => undefined,
            },
            {
              type: "text",
              key: "note",
              message: "备注名（可选）",
              placeholder: "例如 JoyClaw 账号",
              required: false,
              validate: () => undefined,
            },
          ],
          authorize: async (inputs, ctx) => {
            const signal = ctx?.signal
            const parsedKey = _pure.parseCredentialInput(inputs?.apiKey)
            const parsedPt = _pure.parseCredentialInput(inputs?.ptKey)

            let apiKey = parsedKey.apiKey || parsedPt.apiKey
            let ptKey = parsedPt.ptKey || parsedKey.ptKey
            let userId = parsedPt.userId || parsedKey.userId
            let realName = parsedPt.realName || parsedKey.realName

            // If user pasted a bare string into apiKey field that isn't JoyClaw-...:
            // - If it looks like a JD web cookie (app_open... / AAJ...), reject clearly.
            // - Otherwise, if we have a ptKey candidate (e.g. user pasted 32-char JoyClaw ptKey into API Key field),
            //   automatically exchange it for a real JoyClaw-... API Key instead of saving a broken credential.
            if (!apiKey && ptKey) {
              if (_pure.looksLikeJdWebPtKey(ptKey)) {
                return {
                  type: "failed",
                  error:
                    "不能把京东购物网页端 Cookie（app_open.../AAJ...）当作 JoyClaw API Key。请填写 JoyClaw-... 格式的 API Key，或粘贴 JoyClaw 客户端 32 位 ptKey / 上传 team-auth.json",
                }
              }
              try {
                const info = await fetchUserInfo(ptKey, fetchImpl, { signal })
                if (info?.userId) userId = String(info.userId)
                if (info?.realName) realName = String(info.realName)
                apiKey = _pure.normalizeApiKey(await exchangeApiKey(ptKey, fetchImpl, { signal }))
              } catch (e) {
                return {
                  type: "failed",
                  error: `该值不是 JoyClaw-... API Key，尝试按 ptKey 换取也失败：${String(e?.message ?? e)}`,
                }
              }
            }

            if (!apiKey || !_pure.looksLikeJoyClawApiKey(apiKey)) {
              return { type: "failed", error: "请粘贴有效的 JoyClaw-... 格式 API Key" }
            }

            if (ptKey && _pure.looksLikeJdWebPtKey(ptKey)) {
              return {
                type: "failed",
                error:
                  "可选 ptKey 栏不能填京东购物网页端 Cookie（app_open.../AAJ...），请留空（不影响正常对话）或改填 JoyClaw 客户端 32 位 ptKey",
              }
            }

            // Validate optional ptKey before storing; never silently persist an expired/invalid ptKey
            if (ptKey) {
              try {
                const info = await fetchUserInfo(ptKey, fetchImpl, { signal })
                if (info) {
                  if (info.userId) userId = String(info.userId)
                  if (info.realName) realName = String(info.realName)
                } else {
                  log("可选 ptKey 未能验证身份，已忽略该 ptKey（仅保存 API Key 对话凭证）", "warn")
                  ptKey = ""
                }
              } catch (e) {
                if (signal?.aborted) return { type: "failed", error: "已取消登录" }
                log(`可选 ptKey 校验失败，已忽略该 ptKey（仅保存 API Key 对话凭证）：${e?.message ?? e}`, "warn")
                ptKey = ""
              }
            }

            const note = String(inputs?.note ?? "").trim()
            const accountId = note || realName || userId || `JoyClaw ${apiKey.slice(-6)}`

            return {
              type: "success",
              access: apiKey,
              refresh: "",
              expires: Date.now() + DEFAULT_EXPIRES_MS,
              accountId,
              uid: userId || undefined,
              ptKey: ptKey || undefined,
            }
          },
        },
      ],

      importFrom:
        "JoyClaw 客户端状态文件：team-auth.json、team-user.json、joyteam.json 或 models.json（macOS: ~/Library/Application Support/JoyClaw/state/，Windows: %APPDATA%\\JoyClaw\\state\\）",

      async import(texts, ctx) {
        const signal = ctx?.signal
        const list = (Array.isArray(texts) ? texts : [texts]).filter((t) => typeof t === "string" && t.trim())
        if (!list.length) {
          return [{ type: "failed", error: "未提供可导入的 JoyClaw 配置文件" }]
        }

        // Resolve real UID via userInfo first for any ptKey-bearing file missing userId,
        // then group conservatively by stable identity:
        // - Files sharing the same explicit userId (with non-conflicting keys) merge together.
        // - Files sharing the exact same ptKey (with non-conflicting userId/apiKey) merge together.
        // - Ambiguous files without a shared userId or ptKey are NEVER blindly stitched together.
        const parsedList = []
        for (const text of list) {
          const p = _pure.parseCredentialInput(text)
          let resolved = {
            apiKey: p.apiKey,
            ptKey: p.ptKey,
            userId: p.userId,
            realName: p.realName,
            infoError: null,
          }
          if (resolved.ptKey && (!resolved.userId || !resolved.realName)) {
            try {
              const info = await fetchUserInfo(resolved.ptKey, fetchImpl, { signal })
              if (info?.userId) resolved.userId = String(info.userId)
              if (info?.realName) resolved.realName = String(info.realName)
            } catch (e) {
              resolved.infoError = String(e?.message ?? e)
            }
          }
          parsedList.push(resolved)
        }

        const grouped = []
        for (const p of parsedList) {
          let targetGroup = null
          if (p.userId) {
            targetGroup = grouped.find(
              (g) =>
                g.userId === p.userId &&
                (!p.ptKey || !g.ptKey || g.ptKey === p.ptKey) &&
                (!p.apiKey || !g.apiKey || g.apiKey === p.apiKey)
            )
          } else if (p.ptKey) {
            targetGroup = grouped.find(
              (g) =>
                g.ptKey === p.ptKey &&
                (!p.apiKey || !g.apiKey || g.apiKey === p.apiKey)
            )
          }
          if (targetGroup) {
            if (!targetGroup.apiKey && p.apiKey) targetGroup.apiKey = p.apiKey
            if (!targetGroup.ptKey && p.ptKey) targetGroup.ptKey = p.ptKey
            if (!targetGroup.userId && p.userId) targetGroup.userId = p.userId
            if (!targetGroup.realName && p.realName) targetGroup.realName = p.realName
            if (!targetGroup.infoError && p.infoError) targetGroup.infoError = p.infoError
          } else {
            grouped.push({ ...p })
          }
        }

        const results = []
        for (const item of grouped) {
          if (!item.ptKey && !item.apiKey) {
            results.push({
              type: "failed",
              error: "文件中未找到 JoyClaw ptKey（token / PT_KEY）或 API Key（JoyClaw-...）",
            })
            continue
          }
          let apiKey = item.apiKey
          const ptKey = item.ptKey
          let userId = item.userId
          let realName = item.realName
          if (ptKey) {
            if (item.infoError) {
              results.push({ type: "failed", error: item.infoError, accountId: realName || userId || undefined })
              continue
            }
            try {
              if (!apiKey || !_pure.looksLikeJoyClawApiKey(apiKey)) {
                apiKey = _pure.normalizeApiKey(await exchangeApiKey(ptKey, fetchImpl, { signal }))
              }
            } catch (e) {
              results.push({ type: "failed", error: String(e?.message ?? e), accountId: realName || userId || undefined })
              continue
            }
          }
          if (!apiKey || !_pure.looksLikeJoyClawApiKey(apiKey)) {
            results.push({ type: "failed", error: "未能获取有效的 JoyClaw-... API Key", accountId: realName || userId || undefined })
            continue
          }
          const accountId = realName || userId || `JoyClaw ${apiKey.slice(-6)}`
          results.push({
            type: "success",
            access: apiKey,
            refresh: "",
            expires: Date.now() + DEFAULT_EXPIRES_MS,
            accountId,
            uid: userId || undefined,
            ptKey: ptKey || undefined,
          })
        }
        return results
      },

      same(a, b) {
        const ca = _pure.credentialOf(a)
        const cb = _pure.credentialOf(b)
        if (!ca || !cb) return false
        if (ca.uid && cb.uid) return ca.uid === cb.uid
        if (ca.ptKey && cb.ptKey) return ca.ptKey === cb.ptKey
        return ca.apiKey === cb.apiKey
      },

      async loader(getAuth) {
        const auth = await getAuth()
        const credential = _pure.credentialOf(auth)
        if (!credential) return {}

        return {
          baseURL: API_URL,
          apiKey: "joyclaw-managed",
          async fetch(input, init) {
            const fresh = await getAuth()
            const current = _pure.credentialOf(fresh)
            if (!current) {
              return new Response(
                JSON.stringify({
                  error: { message: "JoyClaw 账号已登出或凭据已移除，请重新登录", type: "authentication_error" },
                }),
                {
                  status: 401,
                  headers: {
                    "content-type": "application/json; charset=utf-8",
                    "X-Magpie-Sign-In": "expired",
                  },
                }
              )
            }
            const reqClone = input instanceof Request ? new Request(input, init) : null
            const targetUrl =
              typeof input === "string" ? input : input instanceof URL ? input.toString() : (reqClone?.url ?? "")
            const reqMethod = (init?.method ?? reqClone?.method ?? "POST").toUpperCase()
            const reqSignal = init?.signal ?? reqClone?.signal ?? undefined
            let bufferedBody
            const rawBody = reqClone ? reqClone.body : init?.body
            if (rawBody != null) {
              bufferedBody = typeof rawBody === "string" ? rawBody : await new Response(rawBody).text()
            }
            const replayInit = {
              ...(init || {}),
              method: reqMethod,
              body: reqMethod === "GET" || reqMethod === "HEAD" ? undefined : bufferedBody,
              signal: reqSignal,
            }
            const res = await joyclawFetch({ input: targetUrl, init: replayInit, apiKey: current.apiKey, fetcher: fetchImpl })
            if (res.status === 429 && current.ptKey) {
              const claimRes = await tryAutoClaimToday(current)
              if (claimRes?.outcome === "claimed") {
                return joyclawFetch({ input: targetUrl, init: replayInit, apiKey: current.apiKey, fetcher: fetchImpl })
              }
            }
            return res
          },
        }
      },

      async usage(getAuth, ctx = {}) {
        const auth = await getAuth()
        const credential = _pure.credentialOf(auth)
        if (!credential) return { error: "未登录", windows: [] }
        return readUsage(credential, {
          force: Boolean(ctx?.force || ctx?.refresh),
          signal: ctx?.signal,
        })
      },

      async checkin(getAuth, ctx = {}) {
        const auth = await getAuth()
        const credential = _pure.credentialOf(auth)
        if (!credential) return { outcome: "failed", message: "未登录" }
        const result = await runJoyClawCheckin(credential, { log, fetcher: fetchImpl, signal: ctx?.signal })
        if (result.outcome === "claimed" || result.outcome === "done") {
          const key = accountKeyOf(credential)
          if (key) {
            autoClaimedDay.set(key, beijingDayKey(nowFn()))
            autoClaimFailAt.delete(key)
          }
          clearUsageCacheFor(credential.apiKey)
        }
        return result
      },
    },

    provider: {
      id: PROVIDER,
      name: PROVIDER_NAME,

      async models() {
        const local = discoverLocalJoyClaw()
        if (local?.models?.length) {
          return _pure.mergeLocalModels(local.models)
        }
        return _pure.staticModels()
      },
    },
  }
}
