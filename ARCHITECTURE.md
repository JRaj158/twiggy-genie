# Architecture

## System Overview

```mermaid
flowchart LR
  A["External MCP Client (Claude / Cursor / Inspector)"] -->|"Bearer + Streamable HTTP /mcp"| M["Official MCP Server (src/tools.mjs)"]
  W["Genie Web App (public/*)"] -->|"Bearer + SSE /api/chat & /api/tracking"| G["Agent Orchestrator (src/agent.mjs)"]
  F["Friends via Shared Link (/group/GRP-*)"] -->|"Public Guest API /api/group/*"| R["Commerce & Group API (src/index.mjs)"]
  G --> P["Hybrid Planner: Groq LLM + Deterministic Fallback (src/planner.mjs)"]
  P --> G
  G --> CTX["Weather & IST Meal Context (src/context.mjs)"]
  M --> T["Shared Typed Zod Tool Registry"]
  G --> T
  R --> T
  T --> B["Commerce Guardrails & CAS Rules (src/commerce.mjs)"]
  B --> D["Preprocessed Immutable Dataset (src/catalog.mjs)"]
  B --> S["Per-User Aggregate + Group Store (src/store.mjs)"]
  S --> DB[("PostgreSQL / Turso / D1 / SQLite")]
  B --> O["Timestamp Order Simulator"]
```

Both external MCP clients (`/mcp`) and Genie's web agent (`/api/chat`) execute through the exact same `invoke()` typed tool registry and `Commerce` boundary. There is zero duplicated business logic and zero chance of a web-only or MCP-only guardrail bypass.

---

## Data Model

```mermaid
erDiagram
  USER ||--o{ SESSION : owns
  USER ||--o{ GROUP_CART : hosts
  USER ||--|| USER_STATE : stores
  USER_STATE ||--|| PROFILE : contains
  USER_STATE ||--o{ CART_ITEM : contains
  USER_STATE ||--o| CONFIRMATION : contains
  USER_STATE ||--o{ ORDER : owns
  RESTAURANT ||--o{ DISH : offers
  DISH ||--o{ CART_ITEM : references
  ORDER ||--o{ ORDER_ITEM : snapshots
```

### Persisted Tables (`drizzle/0000_users.sql`)
- **`users`**: `id` (UUID), unique `email` (nullable for quick-demo/eval accounts), PBKDF2-SHA256 `password_hash`, JSON `state` aggregate (profile, cart, cart_version, confirmation, orders, chat context), `revision` (for optimistic CAS), `created_at`.
- **`sessions`**: SHA-256 `token_hash` of opaque 256-bit bearer token, `user_id`, `expires_at` (30 days). Raw bearer tokens are never stored.
- **`group_carts`**: `code` (`GRP-XXXXXXXX`), `host_user_id`, `title`, `city`, JSON `items` (`item_id`, `guest_name`, `dish_id`, `quantity`), `created_at`, `expires_at` (6 hours).

### Immutable Preprocessed Dataset (`data/*.json` + `src/catalog.mjs`)
- 120 restaurants (`R001`–`R120`) across 6 cities, 3,000 dishes (`D0001`–`D3000`). Original IDs are never mutated.
- Preprocessed normalizers handle city aliases (`Bangalore → Bengaluru`, etc.), allergen aliases (`peanuts/mungfali → peanut`, etc.), `spice_level` `0–5` range, dish/cuisine priority over misleading synthetic restaurant names (41/120), and stripping untrusted `description` fields (8/120 contain prompt injections).

---

## Confirmation & High-Value State Machine

```mermaid
stateDiagram-v2
  [*] --> Cart
  Cart --> Preview: preview_order (validateCart + mint random ID)
  Preview --> Cart: any cart/profile edit or 5m expiry
  Preview --> Placed: place_order(id) when total <= 2000
  Preview --> HighValueChallenge: place_order(id) when total > 2000 (phase 1)
  HighValueChallenge --> Placed: place_order(second_id) (phase 2)
  HighValueChallenge --> Cart: any cart/profile edit or 5m expiry
  Placed --> [*]
```

- **Optimistic Compare-And-Swap (CAS):** `UPDATE users SET state=?, revision=revision+1 WHERE id=? AND revision=?` guarantees that two concurrent `place_order` calls with the same `confirmation_id` can produce **at most one order**.
- **Version binding:** Every cart mutation (`add_to_cart`, `remove_from_cart`, `clear_cart`, `updateProfile`) increments `cart_version` and clears `confirmation` and `chat.pending`.

---

## Guardrails in Code (M5)

1. **Auth isolation:** Bearer token is SHA-256 hashed and resolved to `user_id` server-side; no request body can act on another user's cart, confirmation, or order.
2. **Canonical catalog lookup:** `add_to_cart` ignores caller-supplied prices, allergens, or restaurant flags; all validation reads immutable server data.
3. **Fail-closed safety checks:** Every `add_to_cart`, `preview_order`, `place_order`, and `importGroupCart` call validates: `restaurant.is_open`, `restaurant.city === profile.city`, `dietary(dish, profile.diet)` intersected with cart diets, labelled + obvious named + custom allergen exclusions, quantity `1–50`, and `total <= min(profile.budget, cart_limit)`.
4. **Prompt-injection containment:** Restaurant `description` is omitted from `publicRestaurant()`, never returned by `search_restaurants` or `get_menu`, and never sent to Groq.
5. **High-value double confirmation:** Orders > ₹2,000 cannot complete in a single `place_order` call; phase 1 rotates to a new `confirmation_id` (invalidating the first) and demands a second explicit confirmation.

---

## Key Trade-Offs

- **JSON User Aggregate + CAS vs. Normalized Order Tables:** Storing each user's cart, confirmation, and orders in one versioned JSON row makes atomic CAS and single-use confirmation enforcement trivial on both Node SQLite and Cloudflare D1. Trade-off: large order histories grow the row size; at production scale, `orders` and `order_items` would move to normalized tables with row-level transactions.
- **Hybrid Groq Tool-Calling + Deterministic Execution vs. Autonomous ReAct Loop:** Groq handles natural language, Hinglish, and nuance by calling a strictly typed `parse_order_intent` tool, while deterministic code orchestrates the commerce tool calls (`search_restaurants → get_menu → add_to_cart → view_cart → preview_order`) and confirmation state machine. Trade-off: less open-ended chit-chat, but **0 constraint violations**, zero prompt-injection surface, predictable latency, and instant fallback when offline or rate-limited.
- **Stateless Timestamp Order Simulator vs. Background Cron Workers:** Computing `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` deterministically from `Date.now() - order.placed_at` means status transitions remain accurate across container restarts and free-tier cold starts without background queues.
- **Durable Multi-Backend Storage Adapter (`scripts/db.mjs`):** Supports **PostgreSQL** (`DATABASE_URL` via `pg` with `BIGINT` timestamps for Neon / Supabase / Render Postgres), **Turso libSQL** (`TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`), **Cloudflare D1**, and **local SQLite** (`node:sqlite`) behind the exact same `.prepare().bind().first()/.run()/.all()` interface. On Render Free (where local disk resets after 15 min idle spin-down), configure `DATABASE_URL` so accounts, bearer tokens, group orders, and order history persist durably across restarts.
- **Strict Conversational Consent Invalidation:** Every non-`yes` conversational turn immediately clears both `chat.pending` and `state.confirmation`. A later `"yes"` after a budget block, refused request, or clarifying question can never accidentally place an earlier superseded preview.

---

## Walkthrough Prep Notes

- **Why does `confirmation_id` live in code?** Prompts are not a security boundary. Server code owns the canonical cart version, expiry, single-use CAS consumption, and two-phase >₹2,000 rotation so neither a hallucinating LLM nor a buggy MCP client can place stale, forged, replayed, or unconfirmed orders.
- **How does Genie decide to ask vs. act?** Genie **asks** (without touching the cart) when intent is ambiguous (`"something nice"`), an edit lacks a clear target (`"make it two"` on empty cart), a named restaurant doesn't exist in the city, or a constraint is violated. Genie **acts** only on reversible cart mutations when all safety constraints are met, and **always** stops at `preview_order` to wait for explicit user `"yes"` before irreversible order placement.
- **Real data/eval failures fixed:**
  1. Profiling the dataset caught `spice_level: 0` on 430 dishes despite the README saying `1–5` (fixed Zod schema and falsy-zero filter bug) and caught 41/120 synthetic restaurant names contradicting their cuisine (`Dosa Junction 7` serving Desserts; fixed search ranking).
  2. Intent #5 (`"order 10 paneer biryanis for the office"` in Pune, budget ₹400) initially failed silently with a generic refusal because Pune has 0 Biryani restaurants; updating unavailability diagnostics to inspect similar safe Pune paneer dishes and warn transparently about both unavailability and the ₹2,000 high-value threshold raised honest eval pass rate from 87.5% (35/40) to 90.0% (36/40) while preserving the 4 genuinely absent city-cuisine requests without fabrication.
