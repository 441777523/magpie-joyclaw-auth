import { API_URL, DAILY_GRANT_POINTS, NPM, STATIC_MODELS } from "./constants.mjs"

const round = (n) => Math.round(n * 100) / 100

function num(value, fallback) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : Number(value)
  return Number.isFinite(n) ? n : fallback
}

function formatPoints(points) {
  const n = Math.max(0, round(points))
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

function normalizeApiKey(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^Bearer\s+/i, "")
    .trim()
}

function normalizePtKey(raw) {
  let s = String(raw ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^Bearer\s+/i, "")
    .trim()
  if (!s) return ""
  const cookieMatch = s.match(/(?:^|[;\s])(?:pt_key|ptkey)\s*=\s*([^;\s"']+)/i)
  if (cookieMatch?.[1]) {
    s = cookieMatch[1].trim()
  } else {
    s = s.replace(/;+$/, "").trim()
  }
  return s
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

function mergeLocalModels(localModels = [], base = {}) {
  const out = staticModels(base)
  const knownById = new Map(STATIC_MODELS.map((m) => [m.id, m]))
  for (const row of localModels) {
    const id = typeof row?.id === "string" ? row.id.trim() : ""
    if (!id) continue
    const known = knownById.get(id)
    const context = num(row.contextWindow ?? row.context_length, known?.context ?? 256_000)
    const output = num(row.maxTokens ?? row.max_output_tokens, known?.output ?? 65_536)
    const vision = known ? known.vision : Array.isArray(row.input) && row.input.includes("image")
    const reasoning = known ? known.reasoning : !!row.reasoning
    out[id] = modelShape(
      {
        id,
        name: known?.name || row.name || id,
        context,
        output,
        vision,
        reasoning,
        toolCall: true,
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
    const used = round(Math.max(0, Math.min(100, (consumed / DAILY_GRANT_POINTS) * 100)))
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
 */
function sseToJson(events, fallbackModel = "JoyAI-1.3T") {
  let id = ""
  let model = ""
  let created = 0
  let content = ""
  let reasoning = ""
  let finish = ""
  let usage = null
  const toolCalls = []

  for (const evt of events) {
    const dataLine = String(evt)
      .split(/\r?\n/)
      .find((l) => l.startsWith("data:"))
    if (!dataLine) continue
    const raw = dataLine.slice(5).trim()
    if (!raw || raw === "[DONE]") continue
    let j
    try {
      j = JSON.parse(raw)
    } catch {
      const fixed = tryRepairJson(raw)
      if (!fixed) continue
      j = JSON.parse(fixed)
    }
    if (j.id) id = j.id
    if (j.model) model = j.model
    if (j.created) created = j.created
    if (j.usage) usage = j.usage
    const ch = (j.choices || [])[0]
    if (!ch) continue
    if (ch.finish_reason) finish = ch.finish_reason
    const d = ch.delta || {}
    if (d.content) content += d.content
    if (d.reasoning_content) reasoning += d.reasoning_content
    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        const i = tc.index || 0
        toolCalls[i] = toolCalls[i] || {
          id: "",
          type: "function",
          function: { name: "", arguments: "" },
        }
        if (tc.id) toolCalls[i].id = tc.id
        if (tc.function?.name) toolCalls[i].function.name += tc.function.name
        if (tc.function?.arguments) toolCalls[i].function.arguments += tc.function.arguments
      }
    }
  }

  const message = { role: "assistant", content }
  if (reasoning) message.reasoning_content = reasoning
  const cleanTools = toolCalls.filter(Boolean)
  if (cleanTools.length) message.tool_calls = cleanTools

  return {
    id: id || "chatcmpl-joyclaw",
    object: "chat.completion",
    created: created || Math.floor(Date.now() / 1000),
    model: model || fallbackModel,
    choices: [{ index: 0, message, finish_reason: finish || "stop" }],
    usage: usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }
}

function isInsufficientPointsError(status, json, text = "") {
  const code = String(json?.error?.code ?? json?.code ?? "")
  if (status === 403 && code === "1058") return true
  const msg = String(json?.error?.message ?? json?.msg ?? text ?? "")
  return /积分不足|余额不足|insufficient/i.test(msg)
}

export const _pure = {
  num,
  formatPoints,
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
