import { createHash } from "node:crypto"
import { existsSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fetchUserAmount, fetchUserInfo, reportClientWakeup } from "./api.mjs"
import { _pure } from "./pure.mjs"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const LEGACY_TEMP_DIR_NAME = "magpie-joyclaw-instances"

/**
 * Remove legacy 0.1.0 isolated instance folders left in the system temp directory.
 * Safe and idempotent; intended to run once at plugin startup.
 */
export function cleanupLegacyTempInstances(tempRoot = tmpdir()) {
  try {
    const legacyDir = join(tempRoot, LEGACY_TEMP_DIR_NAME)
    if (!existsSync(legacyDir)) return false
    rmSync(legacyDir, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}

/**
 * Stable 64-char hex device identifier derived per JoyClaw account
 * (matches JoyClaw desktop's SHA-256 deviceId format without colliding across accounts).
 */
export function buildDeviceNo(credential, info) {
  const seed = String(info?.userId || credential?.uid || credential?.ptKey || "joyclaw").trim()
  return createHash("sha256").update(`joyclaw-device:${seed}`).digest("hex")
}

/**
 * Execute daily check-in for one JoyClaw account via pure HTTP (`report-client-wakeup`).
 * No local JoyClaw desktop client launch is required.
 * Returns one of Magpie's 6 legal outcomes: claimed | done | ineligible | inactive | captcha | failed.
 */
export async function runJoyClawCheckin(credential, { log = () => {}, fetcher = fetch } = {}) {
  if (!credential?.apiKey) {
    return { outcome: "failed", message: "未登录" }
  }
  if (!credential.ptKey) {
    return { outcome: "ineligible", message: "未配置 ptKey，无法触发每日积分签到" }
  }

  // ① Check current points first
  let beforePts = 0
  try {
    const before = await fetchUserAmount(credential.apiKey, credential.ptKey, fetcher)
    beforePts = _pure.num(before?.availablePoints, 0)
    if (beforePts > 0) {
      return {
        outcome: "done",
        message: `今日积分已到账（当前 ${_pure.formatPoints(beforePts)} 积分）`,
      }
    }
  } catch (err) {
    if (err?.signIn === "expired") {
      return { outcome: "failed", message: "登录态已失效，请重新登录该账号" }
    }
    return { outcome: "failed", message: `查询积分失败：${String(err?.message ?? err).slice(0, 120)}` }
  }

  // ② Validate ptKey and resolve userId / userName for X-Pin header
  let info = null
  try {
    info = await fetchUserInfo(credential.ptKey, fetcher)
  } catch {
    return { outcome: "failed", message: "ptKey 已过期，请重新登录该账号" }
  }
  if (!info) {
    return { outcome: "failed", message: "ptKey 无效，请重新登录该账号" }
  }

  // ③ Trigger JoyClaw daily_first_wakeup pure HTTP check-in endpoint
  const deviceNo = buildDeviceNo(credential, info)
  log(`触发 JoyClaw 纯 HTTP 每日积分签到：${credential.accountId || info.userId || "JoyClaw"}`)
  let res
  try {
    res = await reportClientWakeup(
      {
        ptKey: credential.ptKey,
        userId: String(info.userId || credential.uid || ""),
        userName: String(info.userName || info.realName || ""),
        deviceNo,
      },
      fetcher
    )
  } catch (err) {
    if (err?.signIn === "expired") {
      return { outcome: "failed", message: "ptKey 已过期，请重新登录该账号" }
    }
    return { outcome: "failed", message: `每日积分签到请求失败：${String(err?.message ?? err).slice(0, 120)}` }
  }

  if (res.json?.code !== 0) {
    const detail = res.json?.msg || `HTTP ${res.status}`
    return { outcome: "failed", message: `每日积分签到失败：${String(detail).slice(0, 120)}` }
  }

  const granted = _pure.num(res.json?.data, NaN)
  if (Number.isFinite(granted) && granted > 0) {
    let afterPts = Math.max(0, beforePts) + granted
    try {
      if (fetcher === fetch) await sleep(300)
      const after = await fetchUserAmount(credential.apiKey, credential.ptKey, fetcher)
      const cur = _pure.num(after?.availablePoints, NaN)
      if (Number.isFinite(cur) && cur > 0) afterPts = cur
    } catch {
      // keep optimistic granted balance if follow-up query hiccups
    }
    return {
      outcome: "claimed",
      credit: Math.round(granted),
      message: `每日积分已到账（+${_pure.formatPoints(granted)}，当前 ${_pure.formatPoints(afterPts)} 积分）`,
    }
  }

  // Re-check balance once in case points arrived asynchronously
  try {
    const after = await fetchUserAmount(credential.apiKey, credential.ptKey, fetcher)
    const afterPts = _pure.num(after?.availablePoints, 0)
    if (afterPts > 0 && afterPts > beforePts) {
      return {
        outcome: "claimed",
        credit: Math.round(afterPts - Math.max(0, beforePts)),
        message: `每日积分已到账（当前 ${_pure.formatPoints(afterPts)} 积分）`,
      }
    }
  } catch {
    // ignore
  }

  // Upstream returned code=0 with data <= 0 (e.g. -1): today's daily grant was already claimed
  return {
    outcome: "done",
    message: "今日积分已领取（当前余额 0 积分，次日 00:00 刷新）",
  }
}
