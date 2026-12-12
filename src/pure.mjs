import { API_URL, DAILY_GRANT_POINTS, NPM, STATIC_MODELS } from "./constants.mjs"

const round = (n) => Math.round(n * 100) / 100

function num(value, fallback) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") {
    return fallback
  }
  const n = typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : Number(value)
  return Number.isFinite(n) ? n : fallback
}

function formatPoints(points) {
  const n = Math.max(0, round(points))
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

function looksLikeJdWebPtKey(raw) {
  const s = String(raw ?? "").trim()
  return /^app_open/i.test(s) || /^AAJ[A-Za-z0-9_-]{20,}$/.test(s)
}

function looksLikeJoyClawApiKey(raw) {
  return /^JoyClaw-[^\s"'`;]{8,}$/i.test(String(raw ?? "").trim())
}

function looksLikeJoyClawPtKey(raw) {
  return /^[0-9a-fA-F]{32}$/.test(String(raw ?? "").trim())
}

function stripWrapping(raw) {
  return String(raw ?? "")
    .replace(/^\uFEFF/u, "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^Bearer\s+/i, "")
    .trim()
}

function extractFromConfigObject(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null
  const prov =
    obj?.providers?.["custom-ai-api-jdcloud-com"] ||
    obj?.models?.providers?.["custom-ai-api-jdcloud-com"] ||
    null
  const apiKeyCandidate =
    prov?.apiKey ||
    obj?.apiKey ||
    obj?.access ||
    obj?.key ||
    obj?.metadata?.apiKey ||
    ""
  const ptKeyCandidate =
    obj?.env?.PT_KEY ||
    obj?.env?.ptKey ||
    obj?.ptKey ||
    obj?.pt_key ||
    obj?.metadata?.ptKey ||
    obj?.token ||
    ""
  const userId = String(obj?.userId ?? obj?.uid ?? obj?.metadata?.uid ?? "").trim()
  const realName = String(obj?.realName ?? obj?.accountId ?? obj?.metadata?.accountId ?? "").trim()
  const apiKey = stripWrapping(apiKeyCandidate)
  const ptKey = stripWrapping(ptKeyCandidate)
  if (!apiKey && !ptKey && !userId && !realName) return null
  return { apiKey, ptKey, userId, realName }
}

/**
 * Parse user-pasted or uploaded credential text.
 * Supports:
 * - JoyClaw desktop JSON config files (team-auth.json, team-user.json, joyteam.json, models.json)
 * - Raw 32-char hex ptKey, JoyClaw-... API Key, PT_KEY=... / pt_key=... strings
 * - Multi-file concatenated text (e.g. when a host UI concatenates uploaded files)
 */
function parseCredentialInput(raw) {
  const empty = { apiKey: "", ptKey: "", userId: "", realName: "", isJson: false, looksWebCookie: false }
  const text = String(raw ?? "").replace(/^\uFEFF/u, "").trim()
  if (!text) return empty

  // 1. Direct JSON object (team-auth.json / team-user.json / joyteam.json / models.json)
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text)
      const hit = extractFromConfigObject(parsed)
      if (hit) {
        return {
          ...hit,
          isJson: true,
          looksWebCookie: looksLikeJdWebPtKey(hit.ptKey),
        }
      }
      return { ...empty, isJson: true }
    } catch {
      // May be concatenated JSON files or truncated snippet; fall through to pattern extraction
    }
  }

  // 2. JSON-like text (e.g. multiple files concatenated together)
  if (text.includes("{") && text.includes("}")) {
    let apiKey = ""
    let ptKey = ""
    let userId = ""
    let realName = ""
    const apiMatch = text.match(/"(?:apiKey|access|key)"\s*:\s*"(JoyClaw-[^"\r\n]+)"/i)
    if (apiMatch?.[1]) apiKey = stripWrapping(apiMatch[1])
    const ptMatch =
      text.match(/"(?:PT_KEY|ptKey|pt_key)"\s*:\s*"([^"\r\n]+)"/) ||
      text.match(/"token"\s*:\s*"([0-9a-fA-F]{32})"/) ||
      text.match(/"token"\s*:\s*"([^"\r\n]+)"/)
    if (ptMatch?.[1]) ptKey = stripWrapping(ptMatch[1])
    const uidMatch = text.match(/"(?:userId|uid)"\s*:\s*"([^"\r\n]+)"/)
    if (uidMatch?.[1]) userId = uidMatch[1].trim()
    const nameMatch = text.match(/"(?:realName|accountId)"\s*:\s*"([^"\r\n]+)"/)
    if (nameMatch?.[1]) realName = nameMatch[1].trim()
    if (apiKey || ptKey) {
      return {
        apiKey,
        ptKey,
        userId,
        realName,
        isJson: true,
        looksWebCookie: looksLikeJdWebPtKey(ptKey),
      }
    }
  }

  // 3. Plain text, env line, header line, or Cookie string
  const s = stripWrapping(text)
  if (!s) return empty

  // Explicit JoyClaw-... API key anywhere in text
  const directApiMatch = s.match(/(?:^|[\s"'=:])(JoyClaw-[^\s"'`;]{8,})/i)
  if (directApiMatch?.[1] && !/(?:pt_key|ptkey|PT_KEY)\s*[=:]/i.test(s)) {
    return {
      ...empty,
      apiKey: directApiMatch[1].trim(),
    }
  }

  // Cookie or key=value / key:value format
  const kvMatch = s.match(/(?:^|[;\s])(?:pt_key|ptkey|PT_KEY)\s*[=:]\s*["']?([^;\s"'\r\n]+)/i)
  if (kvMatch?.[1]) {
    const ptKey = kvMatch[1].replace(/;+$/, "").trim()
    return {
      ...empty,
      apiKey: directApiMatch?.[1] ? directApiMatch[1].trim() : "",
      ptKey,
      looksWebCookie: looksLikeJdWebPtKey(ptKey),
    }
  }

  // Single-line bare token (strip trailing semicolons and reject multiline garbage)
  const firstLine = s.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || ""
  const clean = firstLine.replace(/;+$/, "").trim()
  if (looksLikeJoyClawApiKey(clean)) {
    return { ...empty, apiKey: clean }
  }
  return {
    ...empty,
    ptKey: clean,
    looksWebCookie: looksLikeJdWebPtKey(clean),
  }
}

function normalizeApiKey(raw) {
  const text = String(raw ?? "").replace(/^\uFEFF/u, "").trim()
  if (!text) return ""
  if (text.startsWith("{") || (text.includes("{") && text.includes('"apiKey"'))) {
    return parseCredentialInput(text).apiKey
  }
  const s = stripWrapping(text)
  if (/[\r\n]/.test(s)) {
    return parseCredentialInput(text).apiKey
  }
  return s
}

function normalizePtKey(raw) {
  const text = String(raw ?? "").replace(/^\uFEFF/u, "").trim()
  if (!text) return ""
  const parsed = parseCredentialInput(text)
  if (parsed.isJson) return parsed.ptKey
  if (parsed.ptKey) return parsed.ptKey
  return ""
}

function credentialOf(auth) {
  if (!auth || typeof auth !== "object") return null
  const md = auth.metadata && typeof auth.metadata === "object" ? auth.metadata : null
  const apiKey = normalizeApiKey(auth.access ?? auth.key ?? md?.apiKey ?? "")
  if (!apiKey) return null
  return {
    apiKey,
    ptKey: normalizePtKey(auth.ptKey ?? md?.ptKey ?? ""),
    accountId: String(auth.accountId ?? md?.accountId ?? "").trim(),
    uid: String(auth.uid ?? md?.uid ?? "").trim(),
  }
}

function modelShape(m, base = {}) {
  const images = !!m.vision
  const reasoning = !!m.reasoning
  return {
    ...base,
    id: m.id,
    name: m.name || m.id,
    api: {
      id: m.id,
      url: base?.api?.url || API_URL,
      npm: base?.api?.npm || NPM,
    },
    status: "active",
    limit: {
      context: num(m.context, base?.limit?.context ?? 0),
      output: num(m.output, base?.limit?.output ?? 0),
    },
    capabilities: {
      temperature: true,
      reasoning,
      attachment: images,
      toolcall: m.toolCall !== false,
      input: { text: true, image: images, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    variants: {},
    free: false,
  }
}

function staticModels(base = {}) {
  const out = {}
  for (const m of STATIC_MODELS) {
    out[m.id] = modelShape(m, base)
  }
  return out
}

function positiveNum(value, fallback) {
  const n = num(value, undefined)
  return n !== undefined && n > 0 ? n : fallback
}

function mergeLocalModels(localModels = [], base = {}) {
  const out = staticModels(base)
  const knownById = new Map(STATIC_MODELS.map((m) => [m.id, m]))
  for (const row of localModels) {
    const id = typeof row?.id === "string" ? row.id.trim() : ""
    if (!id) continue
    const known = knownById.get(id)
    const context = positiveNum(row.contextWindow ?? row.context_length, known?.context ?? 256_000)
    const output = positiveNum(row.maxTokens ?? row.max_output_tokens, known?.output ?? 65_536)
    const vision =
      typeof row.vision === "boolean"
        ? row.vision
        : Array.isArray(row.input)
          ? row.input.includes("image")
          : (known?.vision ?? false)
    const reasoning =
      typeof row.reasoning === "boolean" ? row.reasoning : (known?.reasoning ?? false)
    const toolCallRaw = row.toolCall ?? row.toolcall
    const toolCall = typeof toolCallRaw === "boolean" ? toolCallRaw : (known?.toolCall ?? true)
    out[id] = modelShape(
      {
        id,
        name: known?.name || row.name || id,
        context,
        output,
        vision,
        reasoning,
        toolCall,
      },
      base
    )
  }
  return out
}

/**
 * Convert getUserAmount availablePoints into Magpie usage windows.
 * - points <= 0: emits a routing-active used=100 window so empty accounts sink to the bottom.
 * - 0 < points <= DAILY_GRANT_POINTS (10000): shows daily usage ratio against 10,000 grant.
 * - points > DAILY_GRANT_POINTS: shows as aside (paid / large pool without artificial cap).
 */
function windowsOf(amountData) {
  const points = num(amountData?.availablePoints, undefined)
  if (points === undefined) return []
  const pts = Math.max(0, points)

  if (pts <= 0) {
    return [
      {
        name: "可用积分",
        used: 100,
        display: "积分已耗尽",
        unit: "积分",
      },
    ]
  }

  if (pts <= DAILY_GRANT_POINTS) {
    const consumed = round(Math.max(0, DAILY_GRANT_POINTS - pts))
    const rawUsed = round(Math.max(0, Math.min(100, (consumed / DAILY_GRANT_POINTS) * 100)))
    const used = pts > 0 && rawUsed >= 100 ? 99.99 : rawUsed
    return [
      {
        name: "可用积分",
        used,
        amount: consumed,
        limit: DAILY_GRANT_POINTS,
        display: `${formatPoints(pts)} / ${DAILY_GRANT_POINTS} 积分`,
        unit: "积分",
      },
    ]
  }

  return [
    {
      name: "可用积分",
      used: 0,
      aside: true,
      display: `${formatPoints(pts)} 积分`,
      unit: "积分",
    },
  ]
}

/**
 * Conservative JSON truncation repair: closes unmatched braces/brackets only
 * when the cut does not fall inside a string literal.
 */
function tryRepairJson(payload) {
  let inStr = false
  let esc = false
  let brace = 0
  let brack = 0
  for (let i = 0; i < payload.length; i++) {
    const c = payload[i]
    if (esc) {
      esc = false
      continue
    }
    if (c === "\\") {
      if (inStr) esc = true
      continue
    }
    if (c === '"') {
      inStr = !inStr
      continue
    }
    if (inStr) continue
    if (c === "{") brace++
    else if (c === "}") brace--
    else if (c === "[") brack++
    else if (c === "]") brack--
  }
  if (inStr || brace < 0 || brack < 0) return null
  let fixed = payload
  while (brack-- > 0) fixed += "]"
  while (brace-- > 0) fixed += "}"
  try {
    JSON.parse(fixed)
    return fixed
  } catch {
    return null
  }
}

/**
 * Sanitize a single SSE event block. Returns null if the event should be dropped.
 */
function sanitizeSseEvent(evt) {
  if (!evt || !evt.trim()) return null
  const lines = evt.split(/\r?\n/)
  const outLines = []
  let dirty = false
  let hasDataLine = false

  for (const line of lines) {
    if (line.startsWith(":") || line.trim() === "") {
      outLines.push(line)
      continue
    }
    if (!line.startsWith("data:")) {
      outLines.push(line)
      continue
    }
    const payload = line.slice(5).replace(/^ /, "")
    if (payload === "") {
      dirty = true
      continue
    }
    if (payload === "[DONE]") {
      hasDataLine = true
      outLines.push("data: [DONE]")
      continue
    }
    try {
      JSON.parse(payload)
      hasDataLine = true
      outLines.push(`data: ${payload}`)
      continue
    } catch {
      const fixed = tryRepairJson(payload)
      if (fixed !== null) {
        hasDataLine = true
        outLines.push(`data: ${fixed}`)
      } else {
        dirty = true
      }
    }
  }

  if (dirty && !hasDataLine) return null
  if (!outLines.length) return null
  return `${outLines.join("\n")}\n\n`
}

/**
 * Assemble sanitized SSE events into a standard non-streaming OpenAI chat.completion object.
 * Returns null if no valid JSON completion chunk was observed (empty stream / HTML / garbage).
 */
function sseToJson(events, fallbackModel = "JoyAI-1.3T") {
  let id = ""
  let model = ""
  let created = 0
  let usage = null
  let validChunks = 0
  const choiceMap = new Map()

  const ensureChoice = (index) => {
    const idx = Number.isInteger(index) && index >= 0 ? index : 0
    if (!choiceMap.has(idx)) {
      choiceMap.set(idx, {
        index: idx,
        content: "",
        reasoning: "",
        finish: "",
        toolCalls: [],
      })
    }
    return choiceMap.get(idx)
  }

  for (const evt of events) {
    const lines = String(evt).split(/\r?\n/)
    for (const line of lines) {
      if (!line.startsWith("data:")) continue
      const raw = line.slice(5).trim()
      if (!raw || raw === "[DONE]") continue
      let j
      try {
        j = JSON.parse(raw)
      } catch {
        const fixed = tryRepairJson(raw)
        if (!fixed) continue
        try {
          j = JSON.parse(fixed)
        } catch {
          continue
        }
      }
      if (!j || typeof j !== "object" || Array.isArray(j)) continue
      validChunks++
      if (j.id) id = j.id
      if (j.model) model = j.model
      if (j.created) created = j.created
      if (j.usage) usage = j.usage
      const list = Array.isArray(j.choices) ? j.choices : []
      for (let pos = 0; pos < list.length; pos++) {
        const ch = list[pos]
        if (!ch || typeof ch !== "object") continue
        const state = ensureChoice(typeof ch.index === "number" ? ch.index : pos)
        if (ch.finish_reason) state.finish = ch.finish_reason
        const d = ch.delta && typeof ch.delta === "object" ? ch.delta : {}
        if (typeof d.content === "string") state.content += d.content
        if (typeof d.reasoning_content === "string") state.reasoning += d.reasoning_content
        if (Array.isArray(d.tool_calls)) {
          for (const tc of d.tool_calls) {
            if (!tc || typeof tc !== "object") continue
            const i = Number.isInteger(tc.index) && tc.index >= 0 ? tc.index : 0
            state.toolCalls[i] = state.toolCalls[i] || {
              id: "",
              type: "function",
              function: { name: "", arguments: "" },
            }
            if (tc.id) state.toolCalls[i].id = tc.id
            if (tc.function?.name) state.toolCalls[i].function.name += tc.function.name
            if (tc.function?.arguments) state.toolCalls[i].function.arguments += tc.function.arguments
          }
        }
      }
    }
  }

  if (validChunks === 0) return null

  const sorted = [...choiceMap.values()].sort((a, b) => a.index - b.index)
  const choices = (sorted.length ? sorted : [ensureChoice(0)]).map((c) => {
    const message = { role: "assistant", content: c.content }
    if (c.reasoning) message.reasoning_content = c.reasoning
    const cleanTools = c.toolCalls.filter(Boolean)
    if (cleanTools.length) message.tool_calls = cleanTools
    return {
      index: c.index,
      message,
      finish_reason: c.finish || "stop",
    }
  })

  return {
    id: id || "chatcmpl-joyclaw",
    object: "chat.completion",
    created: created || Math.floor(Date.now() / 1000),
    model: model || fallbackModel,
    choices,
    usage: usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }
}

function isInsufficientPointsError(status, json, text = "") {
  // Never misclassify a normal OpenAI chat completion payload containing words like "insufficient"
  if (status === 200 && json && typeof json === "object" && Array.isArray(json.choices)) {
    return false
  }
  const hasErrorEnvelope = Boolean(
    json &&
      typeof json === "object" &&
      (json.error || (typeof json.code === "number" && json.code !== 0) || (typeof json.code === "string" && json.code !== "0" && json.code !== ""))
  )
  const isErrorStatus = typeof status === "number" && status >= 400
  if (!isErrorStatus && !hasErrorEnvelope) return false

  const code = String(json?.error?.code ?? json?.code ?? "")
  if (code === "1058") return true
  const msg = String(json?.error?.message ?? json?.msg ?? (!json ? text : ""))
  if (status === 403) {
    return /积分不足|余额不足|quota|insufficient/i.test(msg)
  }
  return /积分不足|余额不足|insufficient_quota|insufficient points|insufficient balance/i.test(msg)
}

export const _pure = {
  num,
  formatPoints,
  looksLikeJdWebPtKey,
  looksLikeJoyClawApiKey,
  looksLikeJoyClawPtKey,
  parseCredentialInput,
  normalizeApiKey,
  normalizePtKey,
  credentialOf,
  modelShape,
  staticModels,
  mergeLocalModels,
  windowsOf,
  tryRepairJson,
  sanitizeSseEvent,
  sseToJson,
  isInsufficientPointsError,
}
