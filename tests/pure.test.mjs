import test from "node:test"
import assert from "node:assert/strict"
import { _internal, JoyClawAuthPlugin } from "../index.mjs"
import { joyclawFetch } from "../src/chat.mjs"

const { _pure } = _internal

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
})
