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
          // Paste ptKey (or full pt_key=... cookie):
          // type:"api" with a password prompt sets keyAsked=true in Magpie so only these prompts render.
          type: "api",
          label: "粘贴 ptKey 登录（自动换取 API Key，支持查积分与签到）",
          prompts: [
            {
              type: "password",
              key: "ptKey",
              message: "JoyClaw / 京东 ptKey（支持直接粘贴 ptKey 或含 pt_key=... 的 Cookie）",
              placeholder: "app_open... 或 pt_key=...;",
              validate: (v) => (_pure.normalizePtKey(v) ? undefined : "请粘贴 ptKey"),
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
            const ptKey = _pure.normalizePtKey(inputs?.ptKey)
            if (!ptKey) return { type: "failed", error: "请粘贴 ptKey" }

            let info = null
            let apiKey = ""
            try {
              info = await fetchUserInfo(ptKey, fetchImpl, { signal })
              apiKey = _pure.normalizeApiKey(await exchangeApiKey(ptKey, fetchImpl, { signal }))
            } catch (e) {
              return { type: "failed", error: String(e?.message ?? e) }
            }

            if (!apiKey) {
              return { type: "failed", error: "未能通过该 ptKey 换取 JoyClaw API Key" }
            }

            const note = String(inputs?.note ?? "").trim()
            const userId = info?.userId ? String(info.userId) : ""
            const realName = info?.realName ? String(info.realName) : ""
            const accountId = note || realName || userId || `JoyClaw ${apiKey.slice(-6)}`

            return {
              type: "success",
              access: apiKey,
              refresh: "",
              expires: Date.now() + DEFAULT_EXPIRES_MS,
              accountId,
              uid: userId || undefined,
              ptKey,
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
              message: "JoyClaw API Key（Bearer token）",
              placeholder: "JoyClaw-...",
              validate: (v) => (_pure.normalizeApiKey(v) ? undefined : "请粘贴 JoyClaw API Key"),
            },
            {
              type: "password",
              key: "ptKey",
              message: "ptKey（可选，填写后可查实时积分与每日签到）",
              placeholder: "留空也可正常对话",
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
            const apiKey = _pure.normalizeApiKey(inputs?.apiKey)
            if (!apiKey) return { type: "failed", error: "请粘贴 JoyClaw API Key" }

            const ptKey = _pure.normalizePtKey(inputs?.ptKey)
            let userId = ""
            let realName = ""
            if (ptKey) {
              try {
                const info = await fetchUserInfo(ptKey, fetchImpl, { signal })
                if (info?.userId) userId = String(info.userId)
                if (info?.realName) realName = String(info.realName)
              } catch {
                // optional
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
