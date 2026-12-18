<div align="center">

<img src="./assets/logo.svg" width="80" height="80" alt="Magpie JoyClaw Auth Logo" />

# magpie-joyclaw-auth

**Officially Listed on Magpie Community Plugin Store · Native JoyClaw (JD JoyAI) Chat Model Provider Plugin**

*Pure-HTTP Daily 10,000-Point Auto Check-In · Kimi-K2.5 / DeepSeek-V4 / JoyAI-1.3T · 3 Sign-In Methods · Real-Time Points Card · Multi-Account Failover*

<p>
  <a href="https://wool.softsky.site/?sort=new"><img src="https://img.shields.io/badge/SoftSky%20Free%20AI%20Radar-19200%2B%20Free%20APIs%20%26%20Cloud-ff6b00?style=flat-square&logo=cloudflare&logoColor=white" alt="SoftSky Global Free AI & Cloud Resource Radar" /></a>
  <a href="https://github.com/magpie-community/plugins/pull/1945"><img src="https://img.shields.io/badge/Magpie%20Store-Official%20Listed-ff4d4f?style=flat-square" alt="Magpie Community Store" /></a>
  <a href="https://www.npmjs.com/package/magpie-joyclaw-auth"><img src="https://img.shields.io/npm/dt/magpie-joyclaw-auth?style=flat-square&logo=npm&label=npm%20Downloads&color=cb3837" alt="npm Downloads" /></a>
  <a href="https://www.npmjs.com/package/magpie-joyclaw-auth"><img src="https://img.shields.io/npm/v/magpie-joyclaw-auth?style=flat-square&logo=npm&label=npm%20Version&color=007ec6" alt="npm Version" /></a>
  <a href="https://github.com/441777523/magpie-joyclaw-auth/stargazers"><img src="https://img.shields.io/github/stars/441777523/magpie-joyclaw-auth?style=flat-square&logo=github&color=f59e0b" alt="GitHub Stars" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/441777523/magpie-joyclaw-auth?style=flat-square&color=16a34a" alt="License" /></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/441777523/magpie-joyclaw-auth"><img src="https://img.shields.io/ossf-scorecard/github.com/441777523/magpie-joyclaw-auth?style=flat-square&label=OpenSSF%20Scorecard" alt="OpenSSF Scorecard" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 20" />
  <a href="#community--support"><img src="https://img.shields.io/badge/QQ%20Group-1103202551-12B7F5?style=flat-square&logo=tencentqq&logoColor=white" alt="QQ Group 1103202551" /></a>
</p>

<p>
  <a href="./README.md">中文文档</a> · <strong>English</strong> · <a href="#installation">Install</a> · <a href="#supported-models">Models</a> · <a href="#sign-in--daily-check-in">Usage</a> · <a href="#faq">FAQ</a> · <a href="./CHANGELOG.md">Changelog</a> · <a href="./SECURITY.md">Security</a>
</p>

</div>

---

> [!TIP]
> ### 🔥 Featured Companion Site · Global Free AI & Cloud Resource Radar: [**https://wool.softsky.site/?sort=new**](https://wool.softsky.site/?sort=new)
> Live-curated directory of **19,200+** verified free LLM APIs, no-card credits, free image/video generators, forever-free VPS/GPUs, residential IPs & domains — auto-updated and deduplicated every 10 minutes!
>
> 🎁 **Repo Bonus · 10 Free 1-Hour VIP Trial Codes (10 VIP unlocks each, first come first served)**
> Visit [**wool.softsky.site**](https://wool.softsky.site/?sort=new) → Sign in → Redeem any code below (1 per account):
>
> | # | Code | # | Code |
> | :-: | :--- | :-: | :--- |
> | 1 | `TRY1H-37C39B-EB9833` | 6 | `TRY1H-7600B8-03A0D6` |
> | 2 | `TRY1H-B7904F-69C4F7` | 7 | `TRY1H-15CAC6-9B7387` |
> | 3 | `TRY1H-D21B1C-3F04E9` | 8 | `TRY1H-2398CC-EF6C8E` |
> | 4 | `TRY1H-3B1344-653DF6` | 9 | `TRY1H-B1D3FA-1C833B` |
> | 5 | `TRY1H-3C48E9-53B66C` | 10 | `TRY1H-C7D595-363C7C` |

> **Officially listed in the [Magpie](https://github.com/yetone/magpie) Community Plugin Store** ([`magpie-community/plugins` #1945](https://github.com/magpie-community/plugins/pull/1945)) — search **`JoyClaw`** inside Magpie to install in one click. Also compatible with the OpenCode provider plugin ecosystem.

---

## Key Features

- **Pure-HTTP Daily 10,000-Point Auto Check-In (No Desktop App Needed, Cross-Platform)**
  - Implements Magpie's native `auth.checkin` hook: checks whether today's daily points have already arrived, and if not, directly calls JoyClaw's official pure-HTTP wakeup endpoint (`POST https://joyclaw-api.jd.com/api/saas/joyclawbase/v1/report-client-wakeup` with `triggerMoment: "daily_first_wakeup"`) to claim 10,000 points.
  - **No need to install or launch the JoyClaw desktop app** and zero environment variables required — runs natively on Windows, macOS, and Linux. Daily points are valid the same day and reset at 00:00 Beijing Time without accumulation.
  - Automatically cleans up legacy `0.1.0` `magpie-joyclaw-instances` folders from the system temp directory on startup.
- **3 Sign-In Methods (Fully Aligned With Magpie's Host Auth Contract)**
  1. **One-Click Local JoyClaw Desktop Import (Recommended)**: Scans JoyClaw state folders across Windows / macOS / Linux (`team-auth.json`, `team-user.json`, `joyteam.json`, and `agents/*/agent/models.json`) and imports `apiKey` + `ptKey` directly without opening a browser.
  2. **Sign In With `ptKey` or Config File Upload**: Upload or paste JoyClaw desktop JSON config files (`team-auth.json`, `team-user.json`, `joyteam.json`, `models.json`) or the 32-char hex `ptKey` inside them to auto-exchange for a `Bearer` API Key, unlocking real-time points display and daily check-in. Also implements Magpie's native `auth.import` file import hook.
  3. **Sign In With JoyClaw API Key**: Pure API Key (`JoyClaw-...`) login (strips `Bearer ` prefix automatically; if a 32-char JoyClaw `ptKey` is pasted here, it is automatically exchanged for a real API Key; optionally provide `ptKey` for live points and daily check-in).
- **Real-Time Points Card & Multi-Account Failover**
  - Queries `/api/saas/coupon/v1/getUserAmount?channelCode=JoyClaw` to display live `availablePoints`; accounts at `0` points are marked exhausted and sink to the bottom of routing.
  - Upstream `403 / 1058` (insufficient points) is automatically mapped to `429 rate_limited`, triggering Magpie's automatic multi-account rotation and failover.
- **Built-In Protocol Compatibility & SSE Sanitization**
  - Automatically enforces `stream: true` upstream (reassembling standard OpenAI JSON when callers request non-streaming), repairs truncated SSE JSON frames, filters empty frames, and forwards abort signals cleanly.

---

## Supported Models

Ships with 4 verified JoyClaw official chat models and automatically merges any extra models discovered in your local JoyClaw `models.json`:

| Model ID | Context Window | Vision Multimodal | Notes |
| :--- | :--- | :--- | :--- |
| `Kimi-K2.5` | 256K | Supported | General chat, coding, reasoning & vision |
| `DeepSeek-V4-Flash` | 1M | Supported | Ultra-long-context fast reasoning & vision |
| `DeepSeek-V4-pro` | 1M | Text | Ultra-long-context deep reasoning & complex tasks |
| `JoyAI-1.3T` | 320K | Text | JD's flagship large general-purpose chat model |

---

## Installation

### Option 1: One-Click Install in Magpie Plugin Store (Recommended)

Open **Magpie** → **Plugins** → search **`JoyClaw`** in the Community Store → click **Install**.

### Option 2: Install via CLI from npm

```bash
magpie plugin add magpie-joyclaw-auth
```

### Option 3: Install from GitHub or Local Source

```bash
# From GitHub
magpie plugin add github:441777523/magpie-joyclaw-auth

# From a local checkout
magpie plugin add /path/to/magpie-joyclaw-auth
```

---

## Sign-In & Daily Check-In

1. After installation, open **Magpie** → **Plugins** → **JoyClaw** → click **Sign In**.
2. If you already signed into the JoyClaw desktop app on this machine, choose **Import from local JoyClaw client (Recommended)**; otherwise sign in via `ptKey` / config file upload / API Key (you can add multiple accounts to build a rotation pool).
3. After daily points reset, Magpie triggers check-in automatically on Beijing Time — or click **Check In Now** next to any account to claim today's 10,000 points.

### Web Guide: Getting `ptKey` Without the Desktop App (Docker / Headless)

> ⚠️ **Important**: Do **not** use `pt_key=app_open...` cookies from the JD shopping site (`jd.com`) — JoyClaw's backend rejects them (`账号未登录`). Use the **JoyAgent Profile** page below to get your 32-char hex `ptKey`.

#### Option A: One-Line Browser Console Snippet (Easiest & Recommended)

1. Open and sign into the JoyAgent points page in Chrome / Edge:
   `https://joyagent.jd.com/profile?tab=pointPackage&channelCode=JoyClaw`
2. Press **`F12`** (or **`Cmd + Option + I`** on macOS) and switch to the **Console** tab.
3. Paste and run the snippet below (if Chrome asks for `allow pasting`, type `allow pasting` first):

```javascript
fetch("https://agentrs.jd.com/api/saas/user/v1/userInfo", {
  credentials: "include",
  headers: { accept: "application/json" },
})
  .then((r) => r.json())
  .then((d) => {
    const ptKey = d?.data?.ptKey;
    if (!ptKey) return console.error("Not signed in or failed:", d);
    console.log("✅ Your 32-char JoyClaw ptKey:", ptKey);
    if (typeof copy === "function") {
      copy(ptKey);
      console.log("📋 Copied to clipboard!");
    }
  });
```

4. Paste the 32-char `ptKey` into **Sign In With `ptKey` or Config File Upload** — the plugin will automatically exchange it for a `JoyClaw-...` API Key and enable live points & daily check-in.

#### Option B: DevTools Network Tab

1. Press **`F12`** → **Network** → filter by **Fetch/XHR**, then open/refresh `https://joyagent.jd.com/profile?tab=pointPackage&channelCode=JoyClaw`.
2. Filter for **`userInfo`**, click `https://agentrs.jd.com/api/saas/user/v1/userInfo`, and open the **Response / Preview** tab.
3. Copy **`data.ptKey`** (32-char hex string).

#### Option C: Upload Desktop Config File (macOS/Windows Host + Docker Gateway)

- **macOS**: `~/Library/Application Support/JoyClaw/state/`
- **Windows**: `%APPDATA%\JoyClaw\state\`
- Upload **`team-auth.json`** or **`joyteam.json`** directly in the sign-in dialog (`v0.1.5+` parses it automatically).

---

## FAQ

- **Where do I get JoyClaw `ptKey` and `JoyClaw-...` API Key? Can I use a JD shopping web cookie?**
  - **No** — JD shopping website cookies (`app_open...` / `AAJ...`) are rejected by JoyClaw's backend (`账号未登录`).
  - Sign into the JoyClaw desktop app once; credentials are stored in its state directory:
    - **macOS**: `~/Library/Application Support/JoyClaw/state/`
    - **Windows**: `%APPDATA%\JoyClaw\state\`
    - **Linux**: `~/.config/JoyClaw/state/`
  - `team-auth.json` (`token`, 32-char hex) holds the `ptKey`, and `joyteam.json` or `agents/*/agent/models.json` (`providers["custom-ai-api-jdcloud-com"].apiKey`, starting with `JoyClaw-`) holds the API Key.
  - Starting with `v0.1.5`, you don't need to extract fields manually — simply upload or paste any of those JSON files directly in the sign-in dialog.
- **Stuck on "Complete sign-in in your browser" after upgrading in-place from `v0.1.2` to `v0.1.3` when entering `ptKey`?**
  `v0.1.3` migrated `ptKey` and `API Key` sign-in from legacy `oauth` to standard `api` password forms, so Magpie's UI may still cache the old auth schema after an in-place upgrade. **Fully quit and restart Magpie** (or click refresh `↻` on the provider card); if your previously submitted `ptKey` was valid, the account usually appears right away after restart.
- **Sign-in, `ptKey` exchange, or daily check-in times out or fails?**
  JoyClaw's endpoints (`joyclaw-api.jd.com` / `agentrs.jd.com`) are hosted in mainland China, so routing them through an overseas proxy can trigger risk controls or timeouts. Switch the proxy mode under the JoyClaw provider card to **Direct** and retry.

---

## Changelog

See [CHANGELOG.md](./CHANGELOG.md) for full details.

- **v0.1.6**: Stripped upstream `content-encoding` / `transfer-encoding` headers on sanitized SSE streams (preventing client `error decoding response body` errors); mapped HTTP 200 business `code: 401` chat responses to `401` + `X-Magpie-Sign-In: expired`; prioritized `env.PT_KEY` over unrelated `token` fields in multi-file JSON parsing; rejected JD web `app_open...` cookies in Method 2's optional `ptKey` field.
- **v0.1.5**: Added direct JSON config file parsing (`team-auth.json`, `team-user.json`, `joyteam.json`, `models.json`) and Magpie's native `auth.import` hook; fixed HTTP 200 business `code: 401` expiry detection; rejected JD shopping web `app_open...` cookies with clear guidance; auto-exchanged 32-char JoyClaw `ptKey` pasted into the API Key field instead of saving broken credentials.
- **v0.1.4**: Added full 1:1 aligned `README_EN.md`, cross-language navigation, QQ community group (`1103202551`), and synced npm package README.
- **v0.1.3**: Fixed `joyclaw's sign-in gave nothing to finish it with` across all 3 sign-in methods (`oauth` instant `opened: true` + `callback()` for local import; `type: "api"` password forms for `ptKey` & `API Key`); added `joyteam.json` discovery and `pt_key=...;` Cookie parsing; removed no-op `refresh()` stub and forwarded abort signals.
- **v0.1.2**: Upgraded daily 10,000-point check-in to pure HTTP (no desktop app required, works across Windows / macOS / Linux) and added automatic startup cleanup for legacy `0.1.0` temp directories.
- **v0.1.1**: Moved isolated directories into private user data paths (`0700`/`0600`) with immediate post-check-in cleanup.

---

## Development & Testing

```bash
npm test
```

---

## Community & Support

Have questions about installing plugins, configuring accounts, daily check-in, or feature ideas?

- **QQ Community Group**: `1103202551` (setup Q&A, release announcements & feedback)
- **Bug Reports & Feature Requests**: [GitHub Issues](https://github.com/441777523/magpie-joyclaw-auth/issues)

---

## License

[GNU AGPL-3.0](./LICENSE) — free for personal and open-source use; any modified distribution or network/commercial service built on this software must disclose its source code under AGPL-3.0. For closed-source commercial licensing, please contact the author.
