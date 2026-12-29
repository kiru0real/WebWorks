# NexoraCRM — security review

Date: 2026-12-29
Scope: extracted source archive and the patched working copy. No `.git`, `.env`, `node_modules`, database file, or package lock was included in the supplied archive.

## Checklist

| # | Result | Findings / changes |
|---|---|---|
| 1 | Fixed in code | Added `contacts.owner_id`; queries and mutations for contacts, deals, tasks, dashboard, reports, and activity are scoped to the current user. Related contact IDs are checked for ownership. Legacy unowned rows are assigned to the bootstrap administrator on migration. |
| 2 | Fixed in code | Team list is restricted to admin/manager; team creation and modification require admin on the server. Prevents disabling/demoting the last active admin. UI hiding is not relied on for authorization. |
| 3 | Partially fixed | Kept the project's existing server-side session implementation, strengthened it with random 256-bit tokens, SHA-256 token hashes, HttpOnly/SameSite cookies, Secure in production, and a 12-hour default TTL. It is still custom authentication, not a managed/standard auth framework such as Auth.js or Passport; a future migration is required to satisfy the “ready-made solution” part fully. |
| 4 | Not applicable | No password-reset flow or reset-token endpoint exists in this project. |
| 5 | Fixed in code | Passwords use bcryptjs with cost 12. New passwords are validated to 12–72 UTF-8 bytes. No plaintext password is stored. |
| 6 | Checked | No third-party API integrations, browser-exposed `VITE_*` secrets, or common API/private-key patterns were found in the supplied source files. No API key rotation can be inferred from this source snapshot. |
| 7 | Fixed for future commits | Added `.gitignore` rules for `.env`, other local env files, local DB data, dependencies, and build output; added a secret-free `.env.example`. The archive did not include a real `.env`, and ignore rules do not untrack files that were committed earlier. |
| 8 | Not verifiable | No `.git` directory or Git bundle was supplied, so commit history and deleted secrets could not be scanned. Current source-file scan did not identify API keys. Review the original repository history separately. |
| 9 | Partially fixed | Production mode requires an HTTPS `APP_ORIGIN`, redirects HTTP to HTTPS, emits HSTS, and marks the session cookie Secure. A TLS certificate and HTTPS reverse proxy/load balancer must still be configured by the operator. |
| 10 | Fixed in code | React renders user strings as text; no `dangerouslySetInnerHTML` or direct `innerHTML` assignment was found. Helmet CSP remains enabled. Inline styles are permitted for the app's computed chart widths; inline scripts are not permitted. |
| 11 | Partially fixed | Login: 10 attempts per IP per 15 minutes. Team creation: 10 per IP per hour. Authenticated write APIs: 120 per IP per minute. There is no public registration, password-reset endpoint, or paid API in this project, so no limit was added for absent endpoints. The in-memory limiter is per-process; multi-instance production needs a shared store such as Redis. |
| 12 | Fixed in code | Security logs cover failed logins, rate-limit events, CSRF failures, role denials, and team-member changes. They do not include passwords, session tokens, cookies, or request bodies. |
| 13 | Not applicable | No file-upload endpoint or file-processing code exists. JSON and URL-encoded request bodies are limited to 256 KB. |
| 14 | Not applicable | No payment provider, checkout, or payment-verification endpoint exists. |
| 15 | Checked | Every declared runtime dependency is imported by the application; development dependencies are used by scripts, Vite configuration, or TypeScript. No clearly unused package was found. |
| 16 | Partially verified | Declared package ranges already start at patched baselines for reviewed React and Vite advisories. No lockfile was supplied. `npm install` could not reach npm registry (`EAI_AGAIN`); consequently `npm audit` and a full build could not be completed. `node --check server/server.cjs` and SQLite schema/migration smoke checks passed. |

## Dependency notes

The manifest declares React `^19.3.1` and Vite `^8.3.8`. The reviewed React Server Components advisory lists 19.3.1 as patched; this app does not use React Server Components. The reviewed Vite advisories list 8.3.7 as the patched 8.3.x release, so the declared minimum 8.3.8 is above that floor. Express is declared as `^5.3.0`; its 5.3.0 release notes mention patched `qs` security issues. This is a manifest-level review only, not a substitute for an audit of the actual resolved dependency tree.

## Operator actions still required

1. Copy `.env.example` to `.env`. Set a unique `ADMIN_PASSWORD` (12–72 UTF-8 bytes) before first launch. On the first startup of this updated code against an existing database, the bootstrap admin password is rotated once and that admin's existing sessions are revoked.
2. For production, configure TLS at the reverse proxy and set `NODE_ENV=production`, `APP_ORIGIN=https://your-domain`, and `TRUST_PROXY=1` only when exactly one trusted proxy is in front of Node. Ensure the proxy forwards the original scheme correctly.
3. When npm registry access is available, run `npm install` to create and commit `package-lock.json`, then `npm audit`, review transitive findings, and run `npm run build`. Run functional tests with two ordinary accounts and verify cross-user GET/PUT/PATCH/DELETE attempts return no data (404/empty results), plus admin/manager/sales role checks.
4. Scan the original Git repository (not this archive) for current and historical secrets. If any token/key is found, revoke it at its provider, issue a replacement, update deployment secrets, and purge the secret from history if appropriate. A `.gitignore` entry alone does not remove a secret already committed.
5. Consider replacing the custom login/session layer with a maintained authentication framework or managed identity provider before a public production launch.
