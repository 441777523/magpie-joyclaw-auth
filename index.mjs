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
import { cleanupLegacyTempInstances, runJoyClawCheckin } from "./src/checkin.mjs"

export const _internal = { _pure, discoverLocalJoyClaw, cleanupLegacyTempInstances, runJoyClawCheckin }

let legacyTempCleaned = false

export const JoyClawAuthPlugin = async ({ client } = {}, options = {}) => {
  const fetchImpl = typeof options?.fetchImpl === "function" ? options.fetchImpl : fetch
  if (!legacyTempCleaned) {
    legacyTempCleaned = true
    cleanupLegacyTempInstances()
  }
  const usageCache = new Map() // apiKey -> { at, value }

  const log = (message, level = "info") => {
    try {
      client?.app?.log?.({ service: PROVIDER, level, message })
    } catch {
      // ignore
    }
  }

  const readUsage = async (credential) => {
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

    const hit = usageCache.get(credential.apiKey)
    const ttl = hit?.value?.error ? USAGE_FAIL_TTL_MS : USAGE_CACHE_TTL_MS
    if (hit && Date.now() - hit.at < ttl) return hit.value

    let value
    try {
      const data = await fetchUserAmount(credential.apiKey, credential.ptKey, fetchImpl)
      const pts = _pure.num(data?.availablePoints, undefined)
      const windows = _pure.windowsOf(data)
      value = {
        ...(credential.accountId ? { user: credential.accountId } : {}),
        plan: "JoyClaw",
        ...(pts !== undefined ? { balance: `${_pure.formatPoints(pts)} 积分` } : {}),
        windows,
      }
    } catch (error) {
      value = {
        error: String(error?.message ?? error).slice(0, 300),
        windows: [],
        ...(error?.signIn === "expired" ? { signIn: "expired" } : {}),
      }
    }

    usageCache.set(credential.apiKey, { at: Date.now(), value })
    return value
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

            if (!apiKey) {
              return { type: "failed", error: "请粘贴 JoyClaw-... 格式的 API Key" }
            }

            if (ptKey && _pure.looksLikeJdWebPtKey(ptKey)) {
              return {
                type: "failed",
                error:
                  "可选 ptKey 栏不能填京东购物网页端 Cookie（app_open.../AAJ...），请留空（不影响正常对话）或改填 JoyClaw 客户端 32 位 ptKey",
              }
            }

            if (ptKey && !userId && !realName) {
              try {
                const info = await fetchUserInfo(ptKey, fetchImpl, { signal })
                if (info?.userId) userId = String(info.userId)
                if (info?.realName) realName = String(info.realName)
              } catch (e) {
                if (signal?.aborted) return { type: "failed", error: "已取消登录" }
                log(`可选 ptKey 校验跳过：${e?.message ?? e}`, "warn")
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

        // Parse each uploaded file; merge complementary files of the same account (e.g. team-auth.json + team-user.json + models.json)
        const parsedList = list.map((t) => _pure.parseCredentialInput(t))
        const grouped = []
        const mergeTarget = { apiKey: "", ptKey: "", userId: "", realName: "" }
        let distinctPtKeys = new Set(parsedList.map((p) => p.ptKey).filter(Boolean))
        let distinctApiKeys = new Set(parsedList.map((p) => p.apiKey).filter(Boolean))

        if (distinctPtKeys.size <= 1 && distinctApiKeys.size <= 1) {
          for (const p of parsedList) {
            if (!mergeTarget.apiKey && p.apiKey) mergeTarget.apiKey = p.apiKey
            if (!mergeTarget.ptKey && p.ptKey) mergeTarget.ptKey = p.ptKey
            if (!mergeTarget.userId && p.userId) mergeTarget.userId = p.userId
            if (!mergeTarget.realName && p.realName) mergeTarget.realName = p.realName
          }
          grouped.push(mergeTarget)
        } else {
          for (const p of parsedList) grouped.push(p)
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
            try {
              const info = await fetchUserInfo(ptKey, fetchImpl, { signal })
              if (info?.userId) userId = String(info.userId)
              if (info?.realName) realName = String(info.realName)
              if (!apiKey || !_pure.looksLikeJoyClawApiKey(apiKey)) {
                apiKey = _pure.normalizeApiKey(await exchangeApiKey(ptKey, fetchImpl, { signal }))
              }
            } catch (e) {
              results.push({ type: "failed", error: String(e?.message ?? e), accountId: realName || userId || undefined })
              continue
            }
          }
          if (!apiKey) {
            results.push({ type: "failed", error: "未能换取 JoyClaw API Key", accountId: realName || userId || undefined })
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

      async loader(getAuth) {
        const auth = await getAuth()
        const credential = _pure.credentialOf(auth)
        if (!credential) return {}

        return {
          baseURL: API_URL,
          apiKey: "joyclaw-managed",
          async fetch(input, init) {
            const fresh = await getAuth()
            const current = _pure.credentialOf(fresh) ?? credential
            return joyclawFetch({ input, init, apiKey: current.apiKey })
          },
        }
      },

      async usage(getAuth) {
        const auth = await getAuth()
        const credential = _pure.credentialOf(auth)
        if (!credential) return { error: "未登录", windows: [] }
        return readUsage(credential)
      },

      async checkin(getAuth) {
        const auth = await getAuth()
        const credential = _pure.credentialOf(auth)
        if (!credential) return { outcome: "failed", message: "未登录" }
        const result = await runJoyClawCheckin(credential, { log })
        if (result.outcome === "claimed" || result.outcome === "done") {
          usageCache.delete(credential.apiKey)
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
