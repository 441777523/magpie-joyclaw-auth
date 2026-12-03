import { createHash } from "node:crypto"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { execFileSync, spawn } from "node:child_process"
import { fetchUserAmount, fetchUserInfo } from "./api.mjs"
import { _pure } from "./pure.mjs"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Serialize check-ins so Magpie never launches multiple JoyClaw Electron instances at once
let checkinQueue = Promise.resolve()

function enqueueCheckin(fn) {
  const run = checkinQueue.then(fn, fn)
  checkinQueue = run.catch(() => {})
  return run
}

/**
 * Cross-platform discovery of the local JoyClaw desktop executable.
 * Priority: JOYCLAW_EXE env -> platform standard install paths -> Windows Uninstall registry.
 */
export function findJoyClawExecutable() {
  const envExe = String(process.env.JOYCLAW_EXE || "").trim()
  if (envExe && existsSync(envExe)) return envExe

  const home = homedir()
  const candidates = []

  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || join(home, "AppData", "Local")
    const progFiles = process.env.ProgramFiles || "C:\\Program Files"
    candidates.push(
      join(localAppData, "Programs", "JoyClaw", "JoyClaw.exe"),
      join(localAppData, "JoyClaw", "JoyClaw.exe"),
      join(progFiles, "JoyClaw", "JoyClaw.exe")
    )
    for (const c of candidates) {
      if (existsSync(c)) return c
    }
    // Check Windows Uninstall registry (InstallLocation / DisplayIcon)
    try {
      const ps = `Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*, HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '*JoyClaw*' } | ForEach-Object { if ($_.InstallLocation) { $_.InstallLocation }; if ($_.DisplayIcon) { $_.DisplayIcon } }`
      const out = execFileSync("powershell", ["-NoProfile", "-Command", ps], {
        encoding: "utf8",
        timeout: 10_000,
      })
      for (const rawLine of out.split(/\r?\n/)) {
        const line = rawLine.trim().replace(/^"|"$/g, "").replace(/,\d+$/, "")
        if (!line) continue
        const dir = /\.(exe|ico)$/i.test(line) ? dirname(line) : line
        const exe = join(dir, "JoyClaw.exe")
        if (existsSync(exe)) return exe
      }
    } catch {
      // ignore registry lookup failure
    }
    return null
  }

  if (process.platform === "darwin") {
    candidates.push(
      "/Applications/JoyClaw.app/Contents/MacOS/JoyClaw",
      join(home, "Applications", "JoyClaw.app", "Contents", "MacOS", "JoyClaw")
    )
  } else {
    candidates.push("/usr/bin/joyclaw", "/opt/JoyClaw/joyclaw", join(home, ".local", "bin", "joyclaw"))
  }

  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return null
}

function isAutoLaunchEnabled() {
  const v = String(process.env.JOYCLAW_AUTO_LAUNCH || "").trim().toLowerCase()
  return v === "1" || v === "true" || v === "yes"
}

function instanceDirFor(credential, info) {
  const uid = String(info?.userId || credential.uid || "").trim()
  const safeTag = uid
    ? uid.replace(/[^a-zA-Z0-9._-]/g, "_")
    : "ptk-" + createHash("sha1").update(credential.ptKey).digest("hex").slice(0, 10)
  if (process.platform === "win32" && process.env.APPDATA) {
    return join(process.env.APPDATA, "JoyClaw", "instances", safeTag)
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "magpie-joyclaw-instances", safeTag)
  }
  const xdgData = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")
  return join(xdgData, "magpie-joyclaw-instances", safeTag)
}

function seedIsolatedAuth(dir, credential, info) {
  const stateDir = join(dir, "state")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const now = new Date().toISOString()
  writeFileSync(
    join(stateDir, "team-auth.json"),
    JSON.stringify({ token: credential.ptKey, source: "joycode-pt-key", updatedAt: now }, null, 2),
    { encoding: "utf8", mode: 0o600 }
  )
  writeFileSync(
    join(stateDir, "team-user.json"),
    JSON.stringify(
      {
        userId: String(info?.userId || credential.uid || ""),
        realName: String(info?.realName || credential.accountId || ""),
        ptKey: credential.ptKey,
        ptKeySource: "joycode-pt-key",
        updatedAt: now,
      },
      null,
      2
    ),
    { encoding: "utf8", mode: 0o600 }
  )
}

function cleanupIsolatedAuth(dir) {
  const stateDir = join(dir, "state")
  for (const file of ["team-auth.json", "team-user.json"]) {
    try {
      rmSync(join(stateDir, file), { force: true })
    } catch {
      // ignore cleanup error
    }
  }
}

function runPsWithDir(dir, psBody) {
  if (process.platform !== "win32") return
  try {
    execFileSync("powershell", ["-NoProfile", "-Command", psBody], {
      encoding: "utf8",
      env: { ...process.env, JOY_INSTANCE_DIR: dir },
      timeout: 15_000,
    })
  } catch {
    // ignore
  }
}

function hideInstanceWindows(dir) {
  const ps = `Add-Type -Namespace JCW -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);'
Get-CimInstance Win32_Process -Filter "Name='JoyClaw.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:JOY_INSTANCE_DIR) } | ForEach-Object {
  $gp = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
  if ($gp -and $gp.MainWindowHandle -ne 0) { [void][JCW.U]::ShowWindow($gp.MainWindowHandle, 0) }
}`
  runPsWithDir(dir, ps)
}

function killInstanceProcesses(dir, childPid) {
  if (process.platform === "win32") {
    const ps = `Get-CimInstance Win32_Process -Filter "Name='JoyClaw.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:JOY_INSTANCE_DIR) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
    runPsWithDir(dir, ps)
  } else if (childPid) {
    try {
      process.kill(childPid, "SIGTERM")
    } catch {
      // ignore
    }
  }
}

/**
 * Execute daily check-in for one JoyClaw account.
 * Returns one of Magpie's 6 legal outcomes: claimed | done | ineligible | inactive | captcha | failed.
 */
export async function runJoyClawCheckin(credential, { log = () => {}, waitSec = 180, pollSec = 10 } = {}) {
  if (!credential?.apiKey) {
    return { outcome: "failed", message: "未登录" }
  }
  if (!credential.ptKey) {
    return { outcome: "ineligible", message: "未配置 ptKey，无法自动触发每日积分" }
  }

  // ① Check current points first (zero client launch if already credited today)
  let beforePts = 0
  try {
    const before = await fetchUserAmount(credential.apiKey, credential.ptKey)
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

  // ② Validate ptKey before launching client
  let info = null
  try {
    info = await fetchUserInfo(credential.ptKey)
  } catch {
    return { outcome: "failed", message: "ptKey 已过期，请重新登录该账号" }
  }
  if (!info) {
    return { outcome: "failed", message: "ptKey 无效，请重新登录该账号" }
  }

  // ③ Require explicit opt-in before launching the local JoyClaw desktop client in the background
  if (!isAutoLaunchEnabled()) {
    return {
      outcome: "ineligible",
      message: "当前未开启后台自动启动 JoyClaw 客户端：请手动打开 JoyClaw 领取今日积分，或设置环境变量 JOYCLAW_AUTO_LAUNCH=1 后启用自动签到",
    }
  }

  // ④ Find local JoyClaw desktop executable
  const exe = findJoyClawExecutable()
  if (!exe) {
    return {
      outcome: "failed",
      message: "未检测到本机 JoyClaw 客户端（请安装 JoyClaw 或设置 JOYCLAW_EXE 环境变量后重试）",
    }
  }

  // ④ Run isolated client launch sequentially so multi-account check-ins don't collide
  return enqueueCheckin(async () => {
    // Re-check in case points arrived while queued
    try {
      const again = await fetchUserAmount(credential.apiKey, credential.ptKey)
      const pts = _pure.num(again?.availablePoints, 0)
      if (pts > 0) {
        return { outcome: "done", message: `今日积分已到账（当前 ${_pure.formatPoints(pts)} 积分）` }
      }
    } catch {
      // continue
    }

    const dir = instanceDirFor(credential, info)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    killInstanceProcesses(dir)
    await sleep(1000)
    seedIsolatedAuth(dir, credential, info)

    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_NO_ATTACH_CONSOLE

    log(`静默启动 JoyClaw 隔离实例触发每日积分：${credential.accountId || info.userId}`)
    const child = spawn(exe, [`--user-data-dir=${dir}`], {
      detached: true,
      stdio: "ignore",
      env,
      windowsHide: true,
    })
    child.unref()

    let hideTimer = null
    if (process.platform === "win32") {
      hideInstanceWindows(dir)
      const hideUntil = Date.now() + 120_000
      hideTimer = setInterval(() => {
        if (Date.now() > hideUntil) {
          clearInterval(hideTimer)
          return
        }
        hideInstanceWindows(dir)
      }, 4000)
      hideTimer.unref?.()
    }

    const deadline = Date.now() + waitSec * 1000
    try {
      while (Date.now() < deadline) {
        await sleep(pollSec * 1000)
        try {
          const cur = await fetchUserAmount(credential.apiKey, credential.ptKey)
          const pts = _pure.num(cur?.availablePoints, 0)
          if (pts > beforePts && pts > 0) {
            return {
              outcome: "claimed",
              credit: Math.round(pts - beforePts),
              message: `每日积分已到账（当前 ${_pure.formatPoints(pts)} 积分）`,
            }
          }
        } catch {
          // transient error during polling; keep waiting until deadline
        }
      }
      return {
        outcome: "failed",
        message: `等待 ${waitSec}s 后积分仍未到账，请稍后重试或手动打开 JoyClaw 客户端`,
      }
    } finally {
      if (hideTimer) clearInterval(hideTimer)
      killInstanceProcesses(dir, child.pid)
      await sleep(500)
      cleanupIsolatedAuth(dir)
    }
  })
}
