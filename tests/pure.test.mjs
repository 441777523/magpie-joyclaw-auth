import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _internal, JoyClawAuthPlugin } from "../index.mjs"
import { joyclawFetch } from "../src/chat.mjs"

const { _pure, cleanupLegacyTempInstances, runJoyClawCheckin } = _internal

test("staticModels exposes 4 verified JoyClaw models with accurate vision flags", () => {
  const models = _pure.staticModels()
  assert.deepEqual(Object.keys(models).sort(), [
    "DeepSeek-V4-Flash",
    "DeepSeek-V4-pro",
    "JoyAI-1.3T",
    "Kimi-K2.5",
  ])
  assert.equal(models["Kimi-K2.5"].capabilities.input.image, true)
  assert.equal(models["DeepSeek-V4-Flash"].capabilities.input.image, true)
  assert.equal(models["DeepSeek-V4-pro"].capabilities.input.image, false)
  assert.equal(models["JoyAI-1.3T"].capabilities.input.image, false)
  assert.equal(models["DeepSeek-V4-Flash"].limit.context, 1_000_000)
})

test("windowsOf handles empty, daily-range, and >10000 points pools", () => {
  const empty = _pure.windowsOf({ availablePoints: "0.00" })
  assert.equal(empty.length, 1)
  assert.equal(empty[0].used, 100)
  assert.equal(empty[0].aside, undefined)

  const normal = _pure.windowsOf({ availablePoints: "9970.00" })
  assert.equal(normal.length, 1)
  assert.equal(normal[0].used, 0.3)
  assert.equal(normal[0].limit, 10000)
  assert.equal(normal[0].amount, 30)

  const big = _pure.windowsOf({ availablePoints: "25000.00" })
  assert.equal(big.length, 1)
  assert.equal(big[0].aside, true)
})

test("tryRepairJson and sanitizeSseEvent repair truncated JSON and drop empty frames", () => {
  assert.equal(_pure.tryRepairJson('{"a":1,"b":[2,3'), '{"a":1,"b":[2,3]}')
  assert.equal(_pure.tryRepairJson('{"a":"unclosed'), null)
  assert.equal(_pure.sanitizeSseEvent("data: "), null)
  assert.equal(
    _pure.sanitizeSseEvent('data: {"choices":[{"delta":{"content":"hi"}}'),
    'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'
  )
})

test("sseToJson assembles content, reasoning_content, and tool_calls", () => {
  const events = [
    'data: {"id":"cmpl-1","model":"DeepSeek-V4-Flash","choices":[{"delta":{"reasoning_content":"think "}}]}',
    'data: {"id":"cmpl-1","model":"DeepSeek-V4-Flash","choices":[{"delta":{"content":"OK"}}]}',
    'data: {"id":"cmpl-1","model":"DeepSeek-V4-Flash","choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
    "data: [DONE]",
  ]
  const res = _pure.sseToJson(events)
  assert.equal(res.id, "cmpl-1")
  assert.equal(res.choices[0].message.content, "OK")
  assert.equal(res.choices[0].message.reasoning_content, "think ")
  assert.equal(res.usage.total_tokens, 7)
})

test("joyclawFetch forces stream:true upstream and reassembles JSON for non-stream callers", async () => {
  let seenBody = null
  const mockFetch = async (_url, init) => {
    seenBody = JSON.parse(init.body)
    const sse =
      'data: {"id":"x1","model":"DeepSeek-V4-Flash","choices":[{"delta":{"content":"pong"}}]}\n\n' +
      'data: {"id":"x1","model":"DeepSeek-V4-Flash","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
      "data: [DONE]\n\n"
    return new Response(sse, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })
  }

  const res = await joyclawFetch({
    input: "https://agentrs.jd.com/api/saas/openai-u/v1/chat/completions",
    init: {
      method: "POST",
      body: JSON.stringify({
        model: "DeepSeek-V4-Flash",
        messages: [{ role: "user", content: "ping" }],
        stream: false,
      }),
    },
    apiKey: "JoyClaw-test",
    fetcher: mockFetch,
  })

  assert.equal(seenBody.stream, true)
  assert.equal(res.status, 200)
  const json = await res.json()
  assert.equal(json.choices[0].message.content, "pong")
})

test("joyclawFetch maps 403/1058 insufficient points to 429 rate_limited for failover", async () => {
  const mockFetch = async () =>
    new Response(JSON.stringify({ error: { code: "1058", message: "积分不足" } }), {
      status: 403,
      headers: { "content-type": "application/json" },
    })

  const res = await joyclawFetch({
    input: "https://agentrs.jd.com/api/saas/openai-u/v1/chat/completions",
    init: { method: "POST", body: JSON.stringify({ model: "DeepSeek-V4-Flash", messages: [] }) },
    apiKey: "JoyClaw-test",
    fetcher: mockFetch,
  })

  assert.equal(res.status, 429)
  const body = await res.json()
  assert.equal(body.error.code, "rate_limited")
})

test("plugin factory exports only one function and populates config.provider.joyclaw", async () => {
  const plugin = await JoyClawAuthPlugin()
  const cfg = {}
  await plugin.config(cfg)
  assert.equal(cfg.provider.joyclaw.name, "JoyClaw")
  assert.equal(Object.keys(cfg.provider.joyclaw.models).length, 4)
  assert.equal(plugin.auth.methods.length, 3)
  assert.equal(plugin.auth.methods[0].type, "oauth")
  assert.equal(plugin.auth.methods[1].type, "api")
  assert.equal(plugin.auth.methods[2].type, "api")
  assert.equal(plugin.auth.refresh, undefined)
})

test("normalizePtKey and normalizeApiKey handle cookies, quotes, and Bearer prefixes", () => {
  assert.equal(_pure.normalizePtKey("  app_open_abc123  "), "app_open_abc123")
  assert.equal(_pure.normalizePtKey("pt_pin=jd_123; pt_key=app_open_xyz789; foo=bar"), "app_open_xyz789")
  assert.equal(_pure.normalizePtKey('"ptKey=AAJ_test_456;"'), "AAJ_test_456")
  assert.equal(_pure.normalizeApiKey("Bearer JoyClaw-key-001"), "JoyClaw-key-001")
  assert.deepEqual(
    _pure.credentialOf({ type: "api", key: "JoyClaw-k", metadata: { ptKey: "pt_key=p1;", accountId: "acc", uid: "u1" } }),
    { apiKey: "JoyClaw-k", ptKey: "p1", accountId: "acc", uid: "u1" }
  )
})

test("discoverLocalJoyClaw falls back to joyteam.json env.PT_KEY and models.providers", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "joyclaw-state-test-"))
  const prev = process.env.JOYCLAW_STATE_DIR
  try {
    writeFileSync(
      join(sandbox, "joyteam.json"),
      JSON.stringify({
        env: { PT_KEY: "app_open_from_joyteam" },
        models: {
          providers: {
            "custom-ai-api-jdcloud-com": {
              apiKey: "JoyClaw-from-joyteam",
              models: [{ id: "Kimi-K2.5", contextWindow: 256000, maxTokens: 100000 }],
            },
          },
        },
      }),
      "utf8"
    )
    process.env.JOYCLAW_STATE_DIR = sandbox
    const found = _internal.discoverLocalJoyClaw()
    assert.ok(found)
    assert.equal(found.ptKey, "app_open_from_joyteam")
    assert.equal(found.apiKey, "JoyClaw-from-joyteam")
    assert.equal(found.models.length, 1)
  } finally {
    if (prev === undefined) delete process.env.JOYCLAW_STATE_DIR
    else process.env.JOYCLAW_STATE_DIR = prev
    rmSync(sandbox, { recursive: true, force: true })
  }
})

test("all 3 auth methods match Magpie host contract (oauth callback & api keyAsked)", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "joyclaw-auth-test-"))
  const prev = process.env.JOYCLAW_STATE_DIR
  try {
    writeFileSync(join(sandbox, "team-auth.json"), JSON.stringify({ token: "app_open_local_1" }), "utf8")
    writeFileSync(join(sandbox, "team-user.json"), JSON.stringify({ userId: "jd_u1", realName: "测试昵称" }), "utf8")
    process.env.JOYCLAW_STATE_DIR = sandbox

    const mockFetch = async (url) => {
      if (String(url).includes("userInfo")) {
        return new Response(JSON.stringify({ code: 0, data: { userId: "jd_u1", realName: "测试昵称" } }), { status: 200 })
      }
      if (String(url).includes("getJoyClawUserApiKey")) {
        return new Response(JSON.stringify({ code: 0, data: "JoyClaw-exchanged-key" }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const plugin = await JoyClawAuthPlugin({}, { fetchImpl: mockFetch })

    // Method 0: local import -> oauth returning { opened: true, method: "auto", callback } immediately
    const m0 = plugin.auth.methods[0]
    const start0 = await m0.authorize()
    assert.equal(start0.opened, true)
    assert.equal(start0.method, "auto")
    assert.equal(typeof start0.callback, "function")
    const res0 = await start0.callback()
    assert.equal(res0.type, "success")
    assert.equal(res0.access, "JoyClaw-exchanged-key")
    assert.equal(res0.refresh, "")
    assert.equal(res0.ptKey, "app_open_local_1")
    assert.equal(res0.accountId, "测试昵称")
    assert.equal(res0.uid, "jd_u1")

    // Method 1: paste ptKey (cookie format) -> type:"api" with password prompt
    const m1 = plugin.auth.methods[1]
    assert.ok(m1.prompts.some((p) => p.type === "password"))
    const res1 = await m1.authorize({ ptKey: "pt_key=app_open_cookie_2; pt_pin=abc", note: "小号A" })
    assert.equal(res1.type, "success")
    assert.equal(res1.access, "JoyClaw-exchanged-key")
    assert.equal(res1.ptKey, "app_open_cookie_2")
    assert.equal(res1.accountId, "小号A")

    // Method 2: paste API Key directly -> type:"api" with password prompt
    const m2 = plugin.auth.methods[2]
    assert.ok(m2.prompts.some((p) => p.type === "password"))
    const res2 = await m2.authorize({ apiKey: "Bearer JoyClaw-direct-999", ptKey: "", note: "" })
    assert.equal(res2.type, "success")
    assert.equal(res2.access, "JoyClaw-direct-999")
    assert.equal(res2.ptKey, undefined)
    assert.equal(res2.refresh, "")
  } finally {
    if (prev === undefined) delete process.env.JOYCLAW_STATE_DIR
    else process.env.JOYCLAW_STATE_DIR = prev
    rmSync(sandbox, { recursive: true, force: true })
  }
})

test("runJoyClawCheckin claims daily 10,000 points via pure HTTP report-client-wakeup", async () => {
  const calls = []
  let amountCalls = 0
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers, body: init.body })
    if (String(url).includes("getUserAmount")) {
      amountCalls++
      const pts = amountCalls === 1 ? "0.00" : "10000.00"
      return new Response(JSON.stringify({ code: 0, data: { availablePoints: pts } }), { status: 200 })
    }
    if (String(url).includes("userInfo")) {
      return new Response(JSON.stringify({ code: 0, data: { userId: "u123", userName: "tester" } }), { status: 200 })
    }
    if (String(url).includes("report-client-wakeup")) {
      return new Response(JSON.stringify({ code: 0, msg: "成功", data: 10000 }), { status: 200 })
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const res = await runJoyClawCheckin(
    { apiKey: "JoyClaw-test", ptKey: "ptk_abc", accountId: "主号" },
    { fetcher: mockFetch }
  )

  assert.equal(res.outcome, "claimed")
  assert.equal(res.credit, 10000)
  const wakeupCall = calls.find((c) => String(c.url).includes("report-client-wakeup"))
  assert.ok(wakeupCall)
  assert.equal(wakeupCall.method, "POST")
  assert.equal(wakeupCall.headers.authorization, "Bearer ptk_abc")
  assert.equal(wakeupCall.headers.ptkey, "ptk_abc")
  assert.equal(wakeupCall.headers["x-pin"], "u123")
  const payload = JSON.parse(wakeupCall.body)
  assert.equal(payload.triggerMoment, "daily_first_wakeup")
  assert.match(payload.deviceNo, /^[0-9a-f]{64}$/)
})

test("runJoyClawCheckin returns done when daily points were already claimed and spent", async () => {
  const mockFetch = async (url) => {
    if (String(url).includes("getUserAmount")) {
      return new Response(JSON.stringify({ code: 0, data: { availablePoints: "-12.50" } }), { status: 200 })
    }
    if (String(url).includes("userInfo")) {
      return new Response(JSON.stringify({ code: 0, data: { userId: "u123" } }), { status: 200 })
    }
    if (String(url).includes("report-client-wakeup")) {
      return new Response(JSON.stringify({ code: 0, msg: "成功", data: -1 }), { status: 200 })
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const res = await runJoyClawCheckin(
    { apiKey: "JoyClaw-test", ptKey: "ptk_abc" },
    { fetcher: mockFetch }
  )
  assert.equal(res.outcome, "done")
})

test("cleanupLegacyTempInstances removes 0.1.0 temp directory idempotently", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "joyclaw-cleanup-test-"))
  try {
    const legacy = join(sandbox, "magpie-joyclaw-instances", "u123", "state")
    mkdirSync(legacy, { recursive: true })
    writeFileSync(join(legacy, "team-auth.json"), "{}", "utf8")
    assert.equal(cleanupLegacyTempInstances(sandbox), true)
    assert.equal(existsSync(join(sandbox, "magpie-joyclaw-instances")), false)
    assert.equal(cleanupLegacyTempInstances(sandbox), false)
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
})

test("parseCredentialInput parses macOS/Windows JoyClaw JSON config files (team-auth, team-user, joyteam, models)", () => {
  const teamAuth = _pure.parseCredentialInput(
    JSON.stringify({ token: "82C8E936CCB0112233445566778899AA", source: "desktop-sync" })
  )
  assert.equal(teamAuth.ptKey, "82C8E936CCB0112233445566778899AA")
  assert.equal(teamAuth.isJson, true)

  const teamUser = _pure.parseCredentialInput(
    JSON.stringify({ userId: "jd_u99", realName: "Mac用户", ptKey: "AA11BB22CC33DD44EE55FF6677889900" })
  )
  assert.equal(teamUser.ptKey, "AA11BB22CC33DD44EE55FF6677889900")
  assert.equal(teamUser.userId, "jd_u99")
  assert.equal(teamUser.realName, "Mac用户")

  const joyteam = _pure.parseCredentialInput(
    JSON.stringify({
      env: { PT_KEY: "11223344556677889900AABBCCDDEEFF" },
      models: { providers: { "custom-ai-api-jdcloud-com": { apiKey: "JoyClaw-from-mac-joyteam" } } },
    })
  )
  assert.equal(joyteam.ptKey, "11223344556677889900AABBCCDDEEFF")
  assert.equal(joyteam.apiKey, "JoyClaw-from-mac-joyteam")

  const modelsOnly = _pure.parseCredentialInput(
    JSON.stringify({ providers: { "custom-ai-api-jdcloud-com": { apiKey: "JoyClaw-from-models-only" } } })
  )
  assert.equal(modelsOnly.apiKey, "JoyClaw-from-models-only")
  assert.equal(modelsOnly.ptKey, "")
})

test("Method 1 accepts uploaded JSON config files and rejects JD web app_open cookies with clear guidance", async () => {
  const mockFetch = async (url, init) => {
    const pt = init?.headers?.ptKey || ""
    if (pt === "82C8E936CCB0112233445566778899AA") {
      if (String(url).includes("userInfo")) {
        return new Response(JSON.stringify({ code: 0, data: { userId: "jd_mac", realName: "Mac昵称" } }), { status: 200 })
      }
      if (String(url).includes("getJoyClawUserApiKey")) {
        return new Response(JSON.stringify({ code: 0, data: "JoyClaw-mac-exchanged" }), { status: 200 })
      }
    }
    return new Response(JSON.stringify({ code: 401, msg: "账号未登录" }), { status: 200 })
  }

  const plugin = await JoyClawAuthPlugin({}, { fetchImpl: mockFetch })
  const m1 = plugin.auth.methods[1]

  // Uploaded macOS team-auth.json
  const ok = await m1.authorize({
    ptKey: JSON.stringify({ token: "82C8E936CCB0112233445566778899AA", source: "desktop-sync" }),
  })
  assert.equal(ok.type, "success")
  assert.equal(ok.access, "JoyClaw-mac-exchanged")
  assert.equal(ok.ptKey, "82C8E936CCB0112233445566778899AA")
  assert.equal(ok.accountId, "Mac昵称")

  // Uploaded models.json (apiKey only, no ptKey)
  const okModels = await m1.authorize({
    ptKey: JSON.stringify({ providers: { "custom-ai-api-jdcloud-com": { apiKey: "JoyClaw-only-key-123" } } }),
  })
  assert.equal(okModels.type, "success")
  assert.equal(okModels.access, "JoyClaw-only-key-123")
  assert.equal(okModels.ptKey, undefined)

  // JD shopping web cookie app_open...
  const webFail = await m1.authorize({ ptKey: "pt_pin=jd_abc; pt_key=app_openAAJpTestCookie123456;" })
  assert.equal(webFail.type, "failed")
  assert.match(webFail.error, /app_open/)
  assert.match(webFail.error, /team-auth\.json/)
})

test("Method 2 auto-exchanges 32-char ptKey pasted into API Key field and rejects JD web app_open cookies", async () => {
  const mockFetch = async (url, init) => {
    const pt = init?.headers?.ptKey || ""
    if (pt === "82C8E936CCB0112233445566778899AA") {
      if (String(url).includes("userInfo")) {
        return new Response(JSON.stringify({ code: 0, data: { userId: "jd_u2", realName: "自动换取号" } }), { status: 200 })
      }
      if (String(url).includes("getJoyClawUserApiKey")) {
        return new Response(JSON.stringify({ code: 0, data: "JoyClaw-auto-exchanged-2" }), { status: 200 })
      }
    }
    return new Response(JSON.stringify({ code: 401, msg: "账号未登录" }), { status: 200 })
  }

  const plugin = await JoyClawAuthPlugin({}, { fetchImpl: mockFetch })
  const m2 = plugin.auth.methods[2]

  // User puts 32-char ptKey into both fields -> auto-exchanges to real JoyClaw-... API Key
  const autoOk = await m2.authorize({
    apiKey: "82C8E936CCB0112233445566778899AA",
    ptKey: "82C8E936CCB0112233445566778899AA",
  })
  assert.equal(autoOk.type, "success")
  assert.equal(autoOk.access, "JoyClaw-auto-exchanged-2")
  assert.equal(autoOk.ptKey, "82C8E936CCB0112233445566778899AA")
  assert.equal(autoOk.accountId, "自动换取号")

  // User puts JD web app_open cookie into both fields -> rejected cleanly instead of saving broken key
  const rejected = await m2.authorize({
    apiKey: "app_openAAJpFakeWebCookie12345",
    ptKey: "app_openAAJpFakeWebCookie12345",
  })
  assert.equal(rejected.type, "failed")
  assert.match(rejected.error, /app_open/)
})

test("auth.import merges complementary macOS config files (team-auth.json + team-user.json)", async () => {
  const mockFetch = async (url, init) => {
    if (init?.headers?.ptKey === "82C8E936CCB0112233445566778899AA") {
      if (String(url).includes("userInfo")) {
        return new Response(JSON.stringify({ code: 0, data: { userId: "jd_imp", realName: "导入账号" } }), { status: 200 })
      }
      if (String(url).includes("getJoyClawUserApiKey")) {
        return new Response(JSON.stringify({ code: 0, data: "JoyClaw-imported-key" }), { status: 200 })
      }
    }
    return new Response(JSON.stringify({ code: 401, msg: "账号未登录" }), { status: 200 })
  }

  const plugin = await JoyClawAuthPlugin({}, { fetchImpl: mockFetch })
  assert.equal(typeof plugin.auth.import, "function")
  const results = await plugin.auth.import([
    JSON.stringify({ token: "82C8E936CCB0112233445566778899AA" }),
    JSON.stringify({ userId: "jd_imp", realName: "导入账号" }),
  ])
  assert.equal(results.length, 1)
  assert.equal(results[0].type, "success")
  assert.equal(results[0].access, "JoyClaw-imported-key")
  assert.equal(results[0].accountId, "导入账号")
})

test("joyclawFetch strips content-encoding/transfer-encoding on sanitized SSE and maps HTTP 200 code:401", async () => {
  const sseMock = async () =>
    new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "content-encoding": "gzip",
        "transfer-encoding": "chunked",
        "content-length": "999",
      },
    })
  const sseRes = await joyclawFetch({
    input: "https://agentrs.jd.com/api/saas/openai-u/v1/chat/completions",
    init: { method: "POST", body: JSON.stringify({ model: "DeepSeek-V4-Flash", messages: [], stream: true }) },
    apiKey: "JoyClaw-test",
    fetcher: sseMock,
  })
  assert.equal(sseRes.headers.get("content-encoding"), null)
  assert.equal(sseRes.headers.get("transfer-encoding"), null)
  assert.equal(sseRes.headers.get("content-length"), null)
  assert.match(sseRes.headers.get("content-type"), /^text\/event-stream/)

  const expMock = async () =>
    new Response(JSON.stringify({ code: 401, msg: "账号未登录" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  const expRes = await joyclawFetch({
    input: "https://agentrs.jd.com/api/saas/openai-u/v1/chat/completions",
    init: { method: "POST", body: JSON.stringify({ model: "DeepSeek-V4-Flash", messages: [], stream: true }) },
    apiKey: "JoyClaw-test",
    fetcher: expMock,
  })
  assert.equal(expRes.status, 401)
  assert.equal(expRes.headers.get("x-magpie-sign-in"), "expired")
})

test("parseCredentialInput prioritizes PT_KEY over unrelated gateway token and Method 2 rejects web cookie in optional ptKey", async () => {
  const concat =
    '{"gateway":{"auth":{"token":"unrelated-gw-token-999"}},"env":{"PT_KEY":"82C8E936CCB0112233445566778899AA"}}' +
    '\n{"providers":{"custom-ai-api-jdcloud-com":{"apiKey":"JoyClaw-abc+def/123="}}}'
  const parsed = _pure.parseCredentialInput(concat)
  assert.equal(parsed.ptKey, "82C8E936CCB0112233445566778899AA")
  assert.equal(parsed.apiKey, "JoyClaw-abc+def/123=")

  const plugin = await JoyClawAuthPlugin()
  const badOpt = await plugin.auth.methods[2].authorize({
    apiKey: "JoyClaw-valid-key-123456",
    ptKey: "app_openAAJpWebCookie123456",
  })
  assert.equal(badOpt.type, "failed")
  assert.match(badOpt.error, /app_open/)
})
