import { createHash } from "node:crypto"
import { existsSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DAILY_GRANT_POINTS } from "./constants.mjs"
import { fetchUserAmount, fetchUserInfo, reportClientWakeup } from "./api.mjs"
import { _pure } from "./pure.mjs"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const LEGACY_TEMP_DIR_NAME = "magpie-joyclaw-instances"
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

/**
 * Current Beijing (UTC+8) calendar date string `YYYY-MM-DD`.
 * JoyClaw daily points reset at 00:00 Beijing Time.
 */
export function beijingDayKey(nowMs = Date.now()) {
  const d = new Date(nowMs + BEIJING_OFFSET_MS)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, "0")
  const day = String(d.getUTCDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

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
export async function runJoyClawCheckin(credential, { log = () => {}, fetcher = fetch, signal } = {}) {
  if (!credential?.apiKey) {
    return { outcome: "failed", message: "未登录" }
  }
  if (!credential.ptKey) {
    return { outcome: "ineligible", message: "未配置 ptKey，无法触发每日积分签到" }
  }

  // ① Check current points first
  let beforePts = 0
  try {
    const before = await fetchUserAmount(credential.apiKey, credential.ptKey, fetcher, { signal })
    beforePts = _pure.num(before?.availablePoints, 0)
    if (beforePts > 0) {
      return {
        outcome: "done",
        message: `今日积分已到账（当前 ${_pure.formatPoints(beforePts)} 积分）`,
      }
    }
  } catch (err) {
    if (err?.signIn === "expired") {
      return { outcome: "failed", signIn: "expired", message: "登录态已失效，请重新登录该账号" }
    }
    return { outcome: "failed", message: `查询积分失败：${String(err?.message ?? err).slice(0, 120)}` }
  }

  // ② Validate ptKey and resolve userId / userName for X-Pin header
  let info = null
  try {
    info = await fetchUserInfo(credential.ptKey, fetcher, { signal })
  } catch (err) {
    if (err?.signIn === "expired") {
      return { outcome: "failed", signIn: "expired", message: "ptKey 已过期，请重新登录该账号" }
    }
    return { outcome: "failed", message: `校验账号状态失败：${String(err?.message ?? err).slice(0, 120)}` }
  }
  if (!info) {
    return { outcome: "failed", message: "无法确认账号身份信息，请稍后重试或重新登录" }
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
      fetcher,
      { signal }
    )
  } catch (err) {
    if (err?.signIn === "expired") {
      return { outcome: "failed", signIn: "expired", message: "ptKey 已过期，请重新登录该账号" }
    }
    return { outcome: "failed", message: `每日积分签到请求失败：${String(err?.message ?? err).slice(0, 120)}` }
  }

  if (res.json?.code !== 0 && res.json?.code !== "0") {
    const detail = res.json?.msg || `HTTP ${res.status}`
    return { outcome: "failed", message: `每日积分签到失败：${String(detail).slice(0, 120)}` }
  }

  const granted = _pure.num(res.json?.data, NaN)
  if (Number.isFinite(granted) && granted > 0) {
    // Note: upstream `report-client-wakeup` returns a positive record ID (e.g. 523900)
    // rather than the granted points amount, so verify the observed balance delta separately.
    let observedAfter = NaN
    try {
      if (fetcher === fetch) await sleep(300)
      const after = await fetchUserAmount(credential.apiKey, credential.ptKey, fetcher, { signal })
      observedAfter = _pure.num(after?.availablePoints, NaN)
    } catch {
      observedAfter = NaN
    }

    if (Number.isFinite(observedAfter) && observedAfter > Math.max(0, beforePts)) {
      const observedDelta = Math.round(observedAfter - Math.max(0, beforePts))
      return {
        outcome: "claimed",
        credit: observedDelta,
        message: `每日积分已到账（+${_pure.formatPoints(observedDelta)}，当前 ${_pure.formatPoints(observedAfter)} 积分）`,
      }
    }

    const expectedCredit = granted <= DAILY_GRANT_POINTS ? Math.round(granted) : DAILY_GRANT_POINTS
    return {
      outcome: "claimed",
      credit: expectedCredit,
      message: "每日签到已受理（积分余额同步中，请稍后刷新查看实测余额）",
    }
  }

  // Re-check balance once in case points arrived asynchronously
  try {
    const after = await fetchUserAmount(credential.apiKey, credential.ptKey, fetcher, { signal })
    const afterPts = _pure.num(after?.availablePoints, NaN)
    if (Number.isFinite(afterPts) && afterPts > 0 && afterPts > beforePts) {
      return {
        outcome: "claimed",
        credit: Math.round(afterPts - Math.max(0, beforePts)),
        message: `每日积分已到账（当前 ${_pure.formatPoints(afterPts)} 积分）`,
      }
    }
  } catch {
    if (granted !== -1) {
      return { outcome: "failed", message: "每日签到结果未确认且余额复查失败，请稍后重试" }
    }
  }

  // Upstream explicitly returned -1: today's daily grant was already claimed
  if (granted === -1) {
    return {
      outcome: "done",
      message: "今日积分已领取（当前余额 0 积分，次日 00:00 刷新）",
    }
  }

  return {
    outcome: "failed",
    message: "上游返回成功但未确认积分到账，请稍后重试",
  }
}
