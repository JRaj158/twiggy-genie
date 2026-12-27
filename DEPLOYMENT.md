# Deployment Guide (GitHub + Durable Database + Render + Groq)

## 1. Local Verification

```bash
npm ci
cp .env.example .env
npm test                       # Runs all 27 tests (contract + 12 adversarial regressions + simulator)
EVAL_NO_LLM=1 npm run eval     # Deterministic 40-intent baseline
npm run dev
```

Verify locally at `http://127.0.0.1:8787` and `http://127.0.0.1:8787/api/health`.

---

## 2. Provision a Free Durable Database (REQUIRED for Render Free!)

Render Free Web Services spin down after 15 minutes of inactivity and wipe local filesystem changes on spin-down or restart. Do **not** rely on local SQLite on Render Free.

Choose either free durable option (takes ~2 minutes):
- **Option A (Recommended) — Neon Free PostgreSQL:** Go to [neon.tech](https://neon.tech/) → Create Project → Copy the `postgresql://...` connection string (`DATABASE_URL`). Tables (`users`, `sessions`, `group_carts`) are created automatically on server startup.
- **Option B — Supabase Free PostgreSQL:** Copy the Session/Transaction Pooler `postgresql://...` connection string as `DATABASE_URL`.
- **Option C — Turso Free libSQL:** Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.

*(Alternative: deploy to Cloudflare Workers + Cloudflare D1 using `wrangler.example.toml` for native durable storage with zero spin-down.)*

---

## 3. Publish Fresh Public GitHub Repository

Verify no secrets, build artifacts, or `node_modules` are tracked (`.env`, `node_modules/`, `dist/`, `*.sqlite*`, `.DS_Store` are in `.gitignore`):

```bash
git init -b main
git add .
git status --short
git commit -m "Build Twiggy Genie commerce API, MCP server, and Genie agent"
git remote add origin https://github.com/<YOUR_USERNAME>/twiggy-genie.git
git push -u origin main
```

---

## 4. Deploy Free Web Service on Render (Exact `/mcp` Support)

`Dockerfile` and `render.yaml` are preconfigured for Render's Docker Web Service (`node:24-slim`, reverse-proxy `X-Forwarded-Proto` handling, CORS on `/mcp`).

1. Go to [Render Dashboard](https://dashboard.render.com/) → **New + → Blueprint** (or **Web Service**).
2. Connect your public `twiggy-genie` GitHub repository.
3. Set these Environment Variables in Render:
   - **`DATABASE_URL`**: Your Neon / Supabase PostgreSQL URL (confirm `storage: "postgres"` in `/api/health`!)
   - **`LLM_API_KEY`**: Your Groq API key
   - **`LLM_BASE_URL`**: `https://api.groq.com/openai/v1` (prefilled by `render.yaml`)
   - **`LLM_MODEL`**: `llama-3.3-70b-versatile` (prefilled by `render.yaml`)
4. Deploy and wait ~2 minutes for `/api/health` to go live.

---

## 5. Production Verification Checklist (Run Before Submitting!)

Replace `<RENDER_URL>` with your exact `https://<service>.onrender.com` URL (no trailing slash, no `MCP_PATH` override):

```bash
export BASE_URL="https://<service>.onrender.com"

# 1. Confirm exact /mcp, durable storage ("postgres" or "turso"), and Groq configured
curl -fsS "$BASE_URL/api/health"

# 2. Run all 27 tests against exact /mcp (official MCP client SDK + adversarial regressions)
npm test

# 3. Run 40-intent evaluation against live URL and confirm planner_modes shows "llm"
EVAL_OUT=eval-production.json npm run eval
```

4. **Persistence check:** Sign up with an email/password in an incognito browser, place a simulated order, trigger a manual restart/redeploy in Render, and confirm login + order history still exist after restart.
5. Update `README.md` with your live Render URL and measured production `eval-production.json` numbers, commit, and push.

---

## 6. Submission Summary (3 lines, < 600 chars)

> Built Twiggy Genie: a dataset-backed food commerce API, an authenticated Streamable HTTP MCP server at `/mcp`, and the Genie web agent powered by Groq tool-calling with deterministic server-side guardrails and durable PostgreSQL storage.
> Enforces diet, multi-allergen lists, closed-restaurant rules, budget caps, prompt-injection stripping, stale-confirmation invalidation, and CAS-backed single-use + ₹2,000 two-phase confirmation IDs in code.
> Includes SSE streaming with tool traces, past-order memory, live SSE tracking in chat, Hinglish, voice ordering, constrained weather/time suggestions, idempotent shared-link group orders, 27 tests, and a 40-intent eval.
