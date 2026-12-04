export const PROVIDER = "joyclaw"
export const PROVIDER_NAME = "JoyClaw"
export const NPM = "@ai-sdk/openai-compatible"

export const UPSTREAM_ORIGIN = "https://agentrs.jd.com"
export const JOYCLAW_API_ORIGIN = "https://joyclaw-api.jd.com"
export const API_URL = `${UPSTREAM_ORIGIN}/api/saas/openai-u/v1`
export const USER_INFO_URL = `${UPSTREAM_ORIGIN}/api/saas/user/v1/userInfo`
export const EXCHANGE_KEY_URL = `${UPSTREAM_ORIGIN}/api/saas/joyClaw-k/v1/getJoyClawUserApiKey`
export const USER_AMOUNT_URL = `${UPSTREAM_ORIGIN}/api/saas/coupon/v1/getUserAmount?channelCode=JoyClaw`
export const CLIENT_WAKEUP_URL = `${JOYCLAW_API_ORIGIN}/api/saas/joyclawbase/v1/report-client-wakeup`

export const OPENAI_UA = "OpenAI/JS 6.26.0"
export const CLIENT_VERSION = "0.2.1"
export const CLIENT_UA = `JoyClaw/${CLIENT_VERSION}`

export const DAILY_GRANT_POINTS = 10000
export const USAGE_CACHE_TTL_MS = 60_000
export const USAGE_FAIL_TTL_MS = 5_000
export const CHAT_TIMEOUT_MS = 600_000
export const DEFAULT_EXPIRES_MS = 365 * 24 * 60 * 60 * 1000

export const ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0%25' stop-color='%23ff4d4f'/%3E%3Cstop offset='100%25' stop-color='%23cf1322'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='64' height='64' rx='16' fill='url(%23g)'/%3E%3Ctext x='32' y='41' font-size='26' font-weight='700' text-anchor='middle' fill='white' font-family='sans-serif'%3EJC%3C/text%3E%3C/svg%3E"

/**
 * Verified JoyClaw chat models (context/output from JoyClaw models.json;
 * vision verified against live agentrs.jd.com endpoints).
 */
export const STATIC_MODELS = [
  {
    id: "Kimi-K2.5",
    name: "Kimi K2.5",
    context: 256_000,
    output: 100_000,
    reasoning: true,
    vision: true,
    toolCall: true,
  },
  {
    id: "DeepSeek-V4-Flash",
    name: "DeepSeek V4 Flash",
    context: 1_000_000,
    output: 100_000,
    reasoning: true,
    vision: true,
    toolCall: true,
  },
  {
    id: "DeepSeek-V4-pro",
    name: "DeepSeek V4 Pro",
    context: 1_000_000,
    output: 100_000,
    reasoning: true,
    vision: false,
    toolCall: true,
  },
  {
    id: "JoyAI-1.3T",
    name: "JoyAI 1.3T",
    context: 320_000,
    output: 100_000,
    reasoning: false,
    vision: false,
    toolCall: true,
  },
]
