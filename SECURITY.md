# Security Policy

## Scope

**Tedcub Robot** runs real-physics MuJoCo simulations, local MCP tool servers, a persistent `SOP.md` memory layer (`trails.log`), and an optional local HTTP/SSE workbench (`127.0.0.1`). Security-relevant areas include:

- **Memory Poisoning / Prompt Injection**: Bypassing the 6-rule anti-poisoning gate (`src/embodied_studio/sop_memory/`) to inject unverified `[+]` recipes, override `[x]` safety prohibitions, or exfiltrate secrets/local paths into `sop/trails.log`.
- **Credential & Secret Exposure**: Accidental leakage of `GEMINI_API_KEY` or other provider credentials into logs, traces, or memory files.
- **Local Server Isolation**: Unauthorized remote access or CORS bypass against the loopback-bound workbench server.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.8.x` | Yes |
| `< 0.8.0` | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub Issue for sensitive security vulnerabilities. Instead:

1. Use **GitHub Private Vulnerability Reporting** under the **Security** tab of `hooosberg/tedcub-robot` (recommended), or
2. Contact the maintainer via the GitHub profile at [github.com/hooosberg](https://github.com/hooosberg).

Please include reproduction steps, affected files/versions, and potential impact. We aim to acknowledge reports within 72 hours.
