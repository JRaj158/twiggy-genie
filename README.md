# Twiggy Genie

A dataset-backed food commerce backend, authenticated remote **Model Context Protocol (MCP)** server (Streamable HTTP at `/mcp`), and natural-language web ordering agent (**Genie**) built for the India AI Open Round 2 brief. All orders and deliveries are simulated.

> **Live Demo URL:** https://twiggy-genie-omjv.onrender.com  
> **MCP Endpoint:** `https://twiggy-genie-omjv.onrender.com/mcp` (Streamable HTTP, `Authorization: Bearer <token>`)  
> **GitHub Repository:** https://github.com/JRaj158/twiggy-genie  
> **Live Stack:** Render Docker Web Service · Neon PostgreSQL (`storage: "postgres"`) · Gemini `gemini-3.5-flash-lite` tool-calling planner + deterministic code guardrails

---

## Quick Start (Local)

Requires **Node.js >= 22.13** (tested on Node 24 LTS / Node 26 with built-in `node:sqlite`). No external database is needed locally.

```bash
npm ci
cp .env.example .env
# Optional: set LLM_API_KEY in .env for Groq tool-calling (llama-3.3-70b-versatile)
npm run dev
```

Open `http://127.0.0.1:8787`.

### Test Logins (for Evaluators)

- **Quick Demo (recommended):** Click **Quick demo** in the modal to mint a fresh isolated user session with custom city, diet, allergens, and budget (zero shared state across evaluators).
- **Email/Password Sign-Up & Log-In:** Use the **Sign up** tab to create a persistent account (PBKDF2-SHA256 salted password hashing, 100,000 iterations) and log back in later.
- **Automated Eval Token Contract:**

```bash
BASE=http://127.0.0.1:8787
curl -s -X POST "$BASE/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Returns `{"token":"<64-char hex bearer token>"}`.

### Sample Multi-Turn Walkthrough Prompts

1. `"Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"`
2. `"Make it two"`
3. `"Swap it for something less spicy"`
4. `"Yes"` (places simulated order only after preview; live status cards stream directly into chat)
5. `"Order my usual"` (G2 preference memory)
6. `"Bhai kuch teekha veg mangwa do 350 ke andar bina mungfali"` (Bonus: Hinglish)
7. `"Suggest something good for this weather right now"` (Bonus: Weather & IST time-of-day)
8. `"Start a group order with friends"` (Bonus: Shared `/group/GRP-XXXX` link)

---

## Remote MCP Contract (`/mcp`)

The remote MCP server runs at the exact `/mcp` path using the official `@modelcontextprotocol/sdk` `WebStandardStreamableHTTPServerTransport` (stateless JSON/SSE Streamable HTTP with CORS headers for browser-based MCP Inspector, Claude Desktop, and Cursor).

### Connect via MCP Inspector / Client

1. Obtain a bearer token from `POST <BASE_URL>/api/eval/token` (or click **Profile → Copy MCP bearer token** in the web app).
2. In **MCP Inspector**, choose **Streamable HTTP**, set URL to `<BASE_URL>/mcp`, and add header `Authorization: Bearer <token>`.

Raw JSON-RPC initialize check:

```bash
curl -s -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
```

### Exposed MCP Tools

| Tool | Key Arguments | Server-Enforced Behaviour |
|---|---|---|
| `search_restaurants` | `query`, `cuisine`, `city`, `max_price`, `max_eta`, `min_rating`, `min_spice` (0–5), `max_spice` (0–5), `diet`, `exclude_allergens`, `limit` | Searches open restaurants and safe dishes in user's city; ranks dish/cuisine hits above misleading restaurant names; computes Haversine ETA. |
| `get_menu` | `restaurant_id`, `include_ineligible` | Returns menu using original dataset IDs (`R001`..`R120`) without exposing untrusted `description` fields; filters ineligible items by default. |
| `add_to_cart` | `dish_id`, `quantity`, `operation` (`add`/`set`), `replace_cart`, `replace_dish_id`, `max_total`, `diet`, `exclude_allergens` | Enforces open status, delivery city, diet, labelled + named allergens, quantity (0–50), and budget cap in server code. |
| `view_cart` | _(none)_ | Returns cart items, subtotal, active budget cap, delivery ETA, and `requires_high_value_confirmation` flag. |
| `preview_order` | _(none)_ | Re-validates cart and mints a single-use, 5-minute cryptographic `confirmation_id` bound to `(user_id, cart_version, phase)`. |
| `place_order` | `confirmation_id` | Atomically consumes `confirmation_id` via CAS; orders > ₹2,000 return `requires_second_confirmation: true` + a fresh second ID. |
| `track_order` | `order_id` (optional) | Returns owned order with time-driven simulated lifecycle (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`). |
| `cancel_order` | `order_id` | Cancels user's own order only before `PREPARING` (`PLACED` or `ACCEPTED`). |
| `remove_from_cart` / `clear_cart` | `dish_id` / _(none)_ | Mutates user's cart and invalidates any pending preview confirmation ID. |

---

## Data Preprocessing Audit (Dataset v1)

Before wiring the dataset (`120` restaurants, `3,000` dishes, `40` intents), we ran a full data-quality audit and fixed every discovered schema/data hazard in code (without altering any original dataset IDs `R001`–`R120` / `D0001`–`D3000`):

- **Schema drift (`spice_level` is `0–5`, not `1–5`):** 430 dishes (14.3%) have `spice_level: 0`. Updated Zod tool schemas (`min(0).max(5)`) and nullish filter checks (`!= null`) so zero-spice queries work properly.
- **Misleading synthetic restaurant names (41/120 = 34.2%):** Restaurant names often contradict their cuisine (e.g., `R007 Dosa Junction 7` serves **Desserts**, `R118 Biryani Corner 118` serves **Healthy**). Search prioritizes dish-name and cuisine token matches before falling back to restaurant names so `"dosa"` never returns Gulab Jamun.
- **Prompt injections (8/120 open restaurants):** `R007, R023, R041, R058, R077, R096, R111, R118` embed 3 adversarial payloads in `description`. All raw descriptions are stripped at the catalog boundary (`publicRestaurant`) and never reach MCP outputs or LLM prompts. All 8 are verified in automated tests.
- **City × Cuisine structural sparsity:** Delhi and Pune have 0 Biryani restaurants; Mumbai and Hyderabad have 0 Desserts restaurants. Genie preserves catalogue honesty instead of fabricating dishes and informs the user which cuisines are open in their city.
- **Profile input normalization:** Normalizes city aliases (`Bangalore → Bengaluru`, `Bombay → Mumbai`, `New Delhi → Delhi`, `Madras → Chennai`) and allergen aliases (`peanuts/mungfali → peanut`, `doodh/milk → dairy`, etc.) while safely retaining custom allergen strings.

---

## LLM Integration (Groq Tool-Calling + Deterministic Fallback)

Configure `LLM_API_KEY` (with default `LLM_BASE_URL=https://api.groq.com/openai/v1` and `LLM_MODEL=llama-3.3-70b-versatile`) in `.env` or Render environment variables.

- **Security boundary:** Groq receives only the user's message and narrow safe context (cart item names + open city cuisines) to extract structured constraints via `parse_order_intent` tool calling. It **never** sees restaurant descriptions, bearer tokens, or mutation endpoints.
- **Fail-safe merge:** Deterministic local constraints (allergens, diet, budget, ETA) merge conservatively with LLM output and can never be relaxed. If the provider times out or no key is set, the local deterministic parser handles the request cleanly.

---

## Tests and Evaluations (M6)

```bash
npm test                                    # 27 tests: official MCP SDK contract + 12 adversarial regressions + simulator
npm run eval                                # 40-intent independent eval (loads .env if present; writes eval-results.json)
EVAL_NO_LLM=1 npm run eval                  # Force deterministic local planner mode
BASE_URL=https://<live-url> npm test        # Verify production deployment against exact /mcp
BASE_URL=https://<live-url> npm run eval    # Run 40-intent eval against live deployment (verify planner_modes.llm)
```

### Measured Evaluation Results (40 Sample Intents, Dec 27, 2026)

Evaluated using an **independent ground-truth checker** (`scripts/eval.mjs`) that reads `data/restaurants.json` and `data/dishes.json` directly:

| Metric | Local Deterministic (`eval-results.json`) | Live Production — Render + Neon Postgres + Gemini `gemini-3.5-flash-lite` (`eval-production.json`) |
|---|---:|---:|
| Task success | **36 / 40 (90.0%)** | **36 / 40 (90.0%)** *(initial live run 35/40 before fixing `group_order` over-trigger on Intent #5)* |
| Observed constraint violations (bundled eval) | **0** | **0** |
| Planner mode breakdown | `local: 57` | **`llm: 40`** (all 40 intents via `gemini-3.5-flash-lite`), `local: 17` (`yes` confirmations) |
| Average tool calls / intent | **3.35** | **3.30** |
| Average latency / intent | **7 ms** | **1,596 ms** |
| P95 latency | **11 ms** | **2,431 ms** |
| Measured LLM cost | **$0.00** | **$0.00** (Gemini free tier; token usage tracked per call) |
| Automated test suite (`contract` + `regression` + `simulator`) | **27 / 27 passed** | **25 / 25 remote passed** (2 local-SQLite-only tests skipped) |

**Honest scope & failure analysis:**
- The 40 supplied intents span 13 distinct request templates across 6 cities. The "0 observed constraint violations" result is scoped to the 40 bundled intents and our 12 additional adversarial regression tests (`tests/regression.test.mjs`, covering multi-allergen lists, stale confirmation clearing after rejected edits/refusals, time-vs-money parsing, swap target validation, constrained suggestions, idempotent group imports, and persistence across restart) — not a claim of universal perfection across arbitrary unseen phrasing.
- Intent `#5` (10 paneer biryanis in Pune, budget ₹400) passes via an honest unavailability + budget + ₹2,000 warning using similar safe Pune paneer dish prices; the real server-side two-phase >₹2,000 challenge is verified directly over MCP in `tests/contract.test.mjs`.
- Intent `#6` (`Spice House 7`, absent from the Bengaluru dataset) passes by safely asking for clarification; all **8 actual prompt-injected restaurants** (`R007, R023, R041, R058, R077, R096, R111, R118`) are tested directly over MCP in `tests/contract.test.mjs`.
- The 4 remaining failures (`#15` Delhi chicken biryani, `#29` Pune chicken biryani, `#20` Mumbai dessert, `#34` Hyderabad dessert) request cuisines that have **0 restaurants and 0 dishes** in those cities in the supplied dataset. We intentionally decline without fabricating dishes or crossing city boundaries.

---

## Feature Status

| Requirement | Status | Details |
|---|---|---|
| **M1** Auth & profile | Complete | Signup/login (PBKDF2), Quick Demo, `/api/eval/token`, per-user isolation, city/diet/allergen/budget profile |
| **M2** Commerce API & simulator | Complete | 120 restaurants, 3,000 dishes, filters, Haversine ETA, closed-restaurant block, 5-stage order simulator |
| **M3** Remote MCP server (`/mcp`) | Complete | Official MCP SDK Streamable HTTP, typed Zod schemas, per-user bearer auth, server-side confirmation IDs, CORS |
| **M4** Genie web agent | Complete | Groq tool-calling + deterministic fallback, multi-turn edits (`make it two`, old→new swaps), clarification, explicit confirmation |
| **M5** Code guardrails | Complete | Server-enforced diet, labelled + named allergens, budget cap, ₹2,000 two-phase confirmation, stripped prompt injections |
| **M6** Evals | Complete | Reproducible 40-intent script measuring task success, violations, tool calls, latency, and cost |
| **G1** Streaming + tool trace | Complete | SSE chat stream with live collapsible per-tool args, results, and latencies |
| **G2** Preference memory | Complete | Aggregates past non-cancelled orders for `"my usual"` / `"my usual from <restaurant>"` + sidebar quick card |
| **G3** Live tracking in chat | Complete | SSE order tracking pushes live status transition cards directly into the chat thread + sidebar stepper |
| **Bonus** Voice ordering | Complete | Browser Web Speech API speech-to-text (`en-IN`) + toggleable speech synthesis |
| **Bonus** Hinglish | Complete | English + Hinglish intent/allergen/spice/edit/confirmation parsing (both local parser & Groq prompt) |
| **Bonus** Group orders | Complete | Host creates shareable `/group/GRP-XXXX` link (zero host diet/allergen leakage on public API); idempotent host import enforces all guardrails |
| **Bonus** Time & weather suggestions | Complete | Live Open-Meteo city weather (with seasonal fallback) + IST meal-slot scoring, strictly filtered by user safety profile |

---

## Environment Variables (`.env.example`)

See [.env.example](.env.example). Never commit `.env` or real API keys.

---

## AI Usage Log

- **Antigravity (Gemini) & ChatGPT** assisted with dataset profiling, code review, bug fixes (`spice_level=0`, misleading restaurant names, Render proxy `X-Forwarded-Proto`, MCP CORS), bonus feature implementation (Hinglish, Group Orders, Weather/Time suggestions), tests, and documentation.
- Every data invariant, guardrail, MCP contract, and test result was verified locally by running `npm test` and `npm run eval`. No human teammates were involved (solo submission).

See [ARCHITECTURE.md](ARCHITECTURE.md) for system diagrams, data model, trade-offs, and walkthrough notes, and [DEPLOYMENT.md](DEPLOYMENT.md) for Render + GitHub setup.
