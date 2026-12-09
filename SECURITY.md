# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.1.x` (latest) | :white_check_mark: |

## Credential Handling & Privacy

- All credentials (`ptKey`, `apiKey`) stay strictly local in Magpie's own storage and are only sent to official JoyClaw / JD Cloud endpoints (`joyclaw-api.jd.com` / configured upstream API base).
- No third-party telemetry, no credential forwarding, and automatic cleanup of legacy temporary files on startup.

## Reporting a Vulnerability

If you find a security issue (such as credential leakage or unsafe local file handling):

1. **Do NOT post tokens, cookies, or exploit details in a public issue.**
2. Use **[GitHub Private Vulnerability Reporting](https://github.com/441777523/magpie-joyclaw-auth/security/advisories/new)** under **Security → Advisories → Report a vulnerability** (preferred), or reach out privately to [`@441777523`](https://github.com/441777523).
3. We aim to acknowledge reports within **72 hours** and ship a patch promptly.
