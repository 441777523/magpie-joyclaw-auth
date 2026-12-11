import { CHAT_TIMEOUT_MS, OPENAI_UA } from "./constants.mjs"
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

/**
 * Streaming SSE sanitizer: repairs truncated JSON frames and drops empty data lines
 * without buffering the whole response.
 */
function createSseSanitizeStream() {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buf = ""
  let sawDone = false

  return new TransformStream({
    transform(chunk, controller) {
      buf += decoder.decode(chunk, { stream: true })
      let idx
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        const sep = buf.slice(idx).match(/^\r?\n\r?\n/)?.[0] ?? "\n\n"
        const evt = buf.slice(0, idx)
        buf = buf.slice(idx + sep.length)
        const clean = _pure.sanitizeSseEvent(evt)
        if (clean) {
          if (clean.includes("data: [DONE]")) sawDone = true
          controller.enqueue(encoder.encode(clean))
        }
      }
    },
    flush(controller) {
      buf += decoder.decode()
      if (buf.trim()) {
        const clean = _pure.sanitizeSseEvent(buf)
        if (clean) {
          if (clean.includes("data: [DONE]")) sawDone = true
          controller.enqueue(encoder.encode(clean))
        }
      }
      if (!sawDone) {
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
  const signal = callerSignal ?? AbortSignal.timeout(CHAT_TIMEOUT_MS)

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

  const upstreamRes = await fetcher(target, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : bodyText || undefined,
    signal,
  })

  const ct = (upstreamRes.headers.get("content-type") || "").toLowerCase()

  // Handle non-2xx or JSON error envelopes (e.g. HTTP 200 {code:500} or 403/1058 no-quota)
  if (!upstreamRes.ok || ct.includes("application/json")) {
    const text = await upstreamRes.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }

    if (upstreamRes.status === 401 || json?.code === 401) {
      return jsonResponse(
        401,
        json || { error: { message: "JoyClaw API Key 无效或已过期", type: "authentication_error" } },
        { "X-Magpie-Sign-In": "expired" }
      )
    }

    if (_pure.isInsufficientPointsError(upstreamRes.status, json, text)) {
      return jsonResponse(429, {
        error: {
          message: "JoyClaw 积分不足（403/1058），请切换账号或等待次日积分发放",
          type: "rate_limit_error",
          code: "rate_limited",
          status: 429,
        },
      })
    }

    if (upstreamRes.ok && json && typeof json.code === "number" && json.code !== 0) {
      return jsonResponse(502, {
        error: {
          message: `JoyClaw 上游异常: ${json.msg || text.slice(0, 200)}`,
          type: "upstream_error",
          code: String(json.code),
        },
      })
    }

    return new Response(text, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: { "content-type": ct || "application/json; charset=utf-8" },
    })
  }

  // Upstream returned SSE stream
  if (isChatCompletions && !wantStream) {
    const rawSse = await upstreamRes.text()
    const events = rawSse.split(/\r?\n\r?\n/).filter(Boolean)
    const assembled = _pure.sseToJson(events, modelName)
    return jsonResponse(200, assembled)
  }

  if (upstreamRes.body && ct.includes("text/event-stream")) {
    const sanitized = upstreamRes.body.pipeThrough(createSseSanitizeStream())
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

  return upstreamRes
}
