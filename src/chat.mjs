import { CHAT_TIMEOUT_MS, OPENAI_UA } from "./constants.mjs"
import { makeAbortSignal } from "./api.mjs"
import { _pure } from "./pure.mjs"

function jsonResponse(status, obj, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  })
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

/**
 * Streaming SSE sanitizer: repairs truncated JSON frames, drops empty data lines,
 * stops emitting trailing frames after [DONE], and only appends synthetic [DONE]
 * if at least one valid data event was observed.
 */
function createSseSanitizeStream() {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buf = ""
  let sawDone = false
  let sawValidData = false

  return new TransformStream({
    transform(chunk, controller) {
      if (sawDone) return
      buf += decoder.decode(chunk, { stream: true })
      let idx
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        const sep = buf.slice(idx).match(/^\r?\n\r?\n/)?.[0] ?? "\n\n"
        const evt = buf.slice(0, idx)
        buf = buf.slice(idx + sep.length)
        const clean = _pure.sanitizeSseEvent(evt)
        if (clean) {
          controller.enqueue(encoder.encode(clean))
          if (clean.includes("data: [DONE]")) {
            sawDone = true
            buf = ""
            return
          }
          if (clean.includes("data:")) sawValidData = true
        }
      }
    },
    flush(controller) {
      if (sawDone) return
      buf += decoder.decode()
      if (buf.trim()) {
        const clean = _pure.sanitizeSseEvent(buf)
        if (clean) {
          controller.enqueue(encoder.encode(clean))
          if (clean.includes("data: [DONE]")) {
            sawDone = true
            return
          }
          if (clean.includes("data:")) sawValidData = true
        }
      }
      if (!sawDone && sawValidData) {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      }
    },
  })
}

export async function joyclawFetch({ input, init, apiKey, fetcher = fetch }) {
  const request = input instanceof Request ? new Request(input, init) : null
  const target =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : (request?.url ?? "")
  const method = (init?.method ?? request?.method ?? "POST").toUpperCase()
  const callerSignal = init?.signal ?? request?.signal ?? null
  const { signal, cleanup } = makeAbortSignal(CHAT_TIMEOUT_MS, callerSignal)

  let bodyText = ""
  const rawBody = request ? request.body : init?.body
  if (rawBody != null) {
    bodyText = typeof rawBody === "string" ? rawBody : await new Response(rawBody).text()
  }

  let wantStream = true
  let modelName = "JoyAI-1.3T"
  const isChatCompletions = target.includes("/chat/completions") && method === "POST"

  if (isChatCompletions && bodyText) {
    try {
      const parsed = JSON.parse(bodyText)
      wantStream = parsed.stream === true
      if (parsed.model) modelName = String(parsed.model)
      // Upstream agentrs.jd.com returns HTTP 200 {code:500,"系统异常"} unless stream:true
      if (parsed.stream !== true) {
        parsed.stream = true
        bodyText = JSON.stringify(parsed)
      }
    } catch {
      // Forward non-JSON body as-is
    }
  }

  const headers = new Headers()
  headers.set("authorization", `Bearer ${apiKey}`)
  headers.set("accept", "application/json")
  headers.set("accept-language", "*")
  headers.set("sec-fetch-mode", "cors")
  headers.set("user-agent", OPENAI_UA)
  if (bodyText) {
    headers.set("content-type", "application/json")
  }

  let upstreamRes
  try {
    upstreamRes = await fetcher(target, {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : bodyText || undefined,
      signal,
    })
  } catch (err) {
    cleanup()
    throw err
  }

  const ct = (upstreamRes.headers.get("content-type") || "").toLowerCase()
  const retryAfter = upstreamRes.headers.get("retry-after")

  // Preserve null-body responses (e.g. 204/205/304 or HEAD) without throwing TypeError
  if (method === "HEAD" || NULL_BODY_STATUSES.has(upstreamRes.status)) {
    cleanup()
    const passHeaders = new Headers(upstreamRes.headers)
    return new Response(null, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: passHeaders,
    })
  }

  // Handle non-2xx or JSON error envelopes (e.g. HTTP 200 {code:500} or 403/1058 no-quota)
  if (!upstreamRes.ok || ct.includes("application/json")) {
    let text
    try {
      text = await upstreamRes.text()
    } finally {
      cleanup()
    }
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }

    const bizCode = json && typeof json === "object" ? String(json.code ?? json.error?.code ?? "") : ""
    if (upstreamRes.status === 401 || bizCode === "401") {
      return jsonResponse(
        401,
        json || { error: { message: "JoyClaw API Key 无效或已过期", type: "authentication_error" } },
        { "X-Magpie-Sign-In": "expired" }
      )
    }

    if (_pure.isInsufficientPointsError(upstreamRes.status, json, text)) {
      return jsonResponse(
        429,
        {
          error: {
            message: "JoyClaw 积分不足（403/1058），请切换账号或等待次日积分发放",
            type: "rate_limit_error",
            code: "rate_limited",
            status: 429,
          },
        },
        retryAfter ? { "Retry-After": retryAfter } : {}
      )
    }

    if (upstreamRes.ok && json && typeof json === "object" && !Array.isArray(json.choices)) {
      const hasBizError =
        Boolean(json.error) ||
        (json.code !== undefined && json.code !== null && String(json.code) !== "0" && String(json.code) !== "")
      if (hasBizError) {
        if (bizCode === "403") {
          return jsonResponse(403, {
            error: {
              message: `JoyClaw 权限不足: ${json.msg || json.error?.message || text.slice(0, 200)}`,
              type: "permission_error",
              code: "403",
            },
          })
        }
        return jsonResponse(502, {
          error: {
            message: `JoyClaw 上游异常: ${json.msg || json.error?.message || text.slice(0, 200)}`,
            type: "upstream_error",
            code: bizCode || "upstream_error",
          },
        })
      }
    }

    const extraHeaders = { "content-type": ct || "application/json; charset=utf-8" }
    if (retryAfter) extraHeaders["retry-after"] = retryAfter
    return new Response(text, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: extraHeaders,
    })
  }

  // Reject unexpected non-SSE responses on chat completions (e.g. HTML gateway/WAF page)
  if (isChatCompletions && !ct.includes("text/event-stream")) {
    let text = ""
    try {
      text = await upstreamRes.text()
    } finally {
      cleanup()
    }
    const snippet = text.replace(/\s+/g, " ").trim().slice(0, 160)
    return jsonResponse(502, {
      error: {
        message: `JoyClaw 上游返回非 SSE 响应（Content-Type: ${ct || "unknown"}）：${snippet || "empty body"}`,
        type: "upstream_error",
        code: "invalid_upstream_response",
      },
    })
  }

  // Upstream returned SSE stream
  if (isChatCompletions && !wantStream) {
    let rawSse
    try {
      rawSse = await upstreamRes.text()
    } finally {
      cleanup()
    }
    const events = rawSse.split(/\r?\n\r?\n/).filter(Boolean)
    const assembled = _pure.sseToJson(events, modelName)
    if (!assembled) {
      return jsonResponse(502, {
        error: {
          message: "JoyClaw 上游返回空流或无效 SSE 响应，未收到有效模型输出",
          type: "upstream_error",
          code: "empty_upstream_stream",
        },
      })
    }
    return jsonResponse(200, assembled)
  }

  if (upstreamRes.body && ct.includes("text/event-stream")) {
    const sanitized = upstreamRes.body.pipeThrough(createSseSanitizeStream()).pipeThrough(
      new TransformStream({
        flush() {
          cleanup()
        },
      })
    )
    const outHeaders = new Headers(upstreamRes.headers)
    outHeaders.delete("content-length")
    outHeaders.delete("content-encoding")
    outHeaders.delete("transfer-encoding")
    outHeaders.set("content-type", "text/event-stream; charset=utf-8")
    outHeaders.set("cache-control", "no-cache")
    return new Response(sanitized, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: outHeaders,
    })
  }

  cleanup()
  return upstreamRes
}
