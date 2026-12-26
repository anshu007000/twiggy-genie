# Twiggy Genie

Order food by chatting, from Twiggy's own agent **Genie** or from any MCP client. India AI Open, Round 2, AI Engineer track.

**Live app:** https://twiggy-genie-2t19.onrender.com (free server: the first visit after a quiet spell takes about a minute to wake)
**MCP endpoint:** `https://twiggy-genie-2t19.onrender.com/mcp` (Streamable HTTP, bearer token per user)

## Try it

**On the website:** log in with username `testuser` (the password is shared with the organisers in the submission form), or sign up.

**Get a test token** (a fresh user with any profile):

```bash
curl -X POST https://twiggy-genie-2t19.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Pune","budget":500}'
```

- diet: `veg`, `jain`, `eggetarian`, `nonveg`
- allergens: `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`
- city: `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai`, `Pune`
- budget: rupees for the whole bill, `0` for none

**Use the MCP server**

MCP Inspector: run `npx @modelcontextprotocol/inspector`, choose *Streamable HTTP*, enter the `/mcp` URL, and add the header `Authorization: Bearer <token>`.

Cursor (`mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-2t19.onrender.com/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

Claude Desktop (through `mcp-remote`):

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["mcp-remote", "https://twiggy-genie-2t19.onrender.com/mcp", "--header", "Authorization: Bearer <token>"] } } }
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, plus `update_cart_item` for changing quantities.

`node check-live.js <url>` checks a running copy: the token, search filters and every tool, including that `place_order` refuses a made-up or used confirmation id.

## Run it yourself

Needs Node 22 or newer and a Postgres database (a free Neon one works).

```bash
npm install
cp .env.example .env     # then fill in the values
npm start                # http://localhost:3000
npm test                 # needs DATABASE_URL; the AI is faked, so it is free
node --env-file=.env eval.js
```

| Variable | What it is for |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `VAAYA_API_KEY`, `VAAYA_API_KEY_2` | Genie's model (DeepSeek), voice typing and read aloud. The second is a spare |
| `LLM_API_KEY` | Cohere, the backup model |
| `MAIL_URL`, `MAIL_SECRET` | sends the login code by email (without them, a local run prints the code) |
| `DEMO_PASSWORD` | creates the `testuser` account |

## What works

| Requirement | State |
|---|---|
| M1 sign up, log in, profile | Done. Email code at login; diet, allergies, city, addresses, budget |
| M2 commerce API | Done. `/api/search?q=&cuisine=&veg=&maxPrice=&minRating=&maxEta=` (also as filters in the website search), menus, carts, order steps PLACED to DELIVERED, closed restaurants refused |
| M3 MCP server | Done. Typed input and output, per-user token, confirmation id required. An order over the saved budget also needs `confirmOverBudget` |
| M4 Genie | Done. Multi-turn ("make it two", "swap the paneer for something less spicy"), asks when unsure, bill and a "yes" before every order |
| M5 guardrails in code | Done. Allergen, diet, second yes above Rs 2000, restaurant text never reaches the model |
| M6 evals | `eval.js`, results below |
| G1 streaming and tool trace | Done |
| G2 preference memory | Done. On by default. Saves only likes, dislikes, allergies and diet you state about yourself, found by code; "order my usual" uses past orders. See, delete or switch it off in My profile |
| G3 live tracking in chat | Done. `/api/orders/live` pushes each status change into the chat (server-sent events) |
| Voice in and out | Done |
| Hinglish | Done |
| Group orders from a shared link | Done: friend limits, shared or separate delivery, only the owner can order |
| Time-of-day suggestions | Done. Weather is not used |
| Light and dark theme | Dark by default, switch next to Group order |

Delivery (Rs 49 for each restaurant) and GST (5% on food, 18% on delivery) are our own rules, so a "under Rs 300" request means the whole bill.

## Check the guardrails

```
node --env-file=.env --test guardrails.test.js
```

It tries the traps directly against the code, with no AI: allergen and diet traps (the dish is hidden and cannot be added), ordering without a confirmation id or with a used or stale one, a bill above Rs 2000 without a second yes, and hidden instructions in a restaurant description.

## Eval results

<!-- eval:start -->
Last run: 2026-12-26. 40 of the 40 sample intents, run end to end.

| Measure | Result |
|---|---|
| Task success | **40 of 40 (100%)** |
| Constraint violations (allergen, diet, limit, order without yes) | 0 |
| Average tool calls per intent | 2.6 |
| Latency per intent, all turns | average 9.0s, middle 11.77s, slowest 18.46s |
| AI model | 69 requests, about 1,81,867 tokens; 12 intents needed no AI at all |
| Cost | Rs 0 (free tiers) |

Separately, our own Hinglish checks (not part of the score): 5 of 5 passed.

Every intent, one by one: [EVAL.md](EVAL.md)
<!-- eval:end -->

## Eval failures and what I changed

| Run | What failed | Cause and fix |
|---|---|---|
| 41 of 45 | "something spicy under 300 that arrives in 30 minutes" | The search used a restaurant's average delivery time, which hid a quick dish. The time limit is now checked for each dish |
| | "a dessert under 150" (twice) | The model added a dessert that cost over Rs 150 once delivery and GST were added. Code now refuses that add and says the real total |
| | one more dessert case | Our marking was wrong: an honest "nothing fits, I added nothing" depended on exact wording. The marking was fixed |
| 37 of 40 | "a vegetarian dinner without dairy under 350" (twice), "get me a light jain lunch" | The run ended with no order after one or two tool calls. The likely cause was a search with filters the user never asked for, which found nothing. Code now searches again without them |
| 40 of 40 | none | |

Free models answer differently from run to run, so one clean run is not a promise that every run will be clean.

## AI usage log

I built this with AI, and this is how.

- **Tool:** Claude (Claude Code) wrote most of the code, tests and these documents. I am a beginner.
- **My part:** deciding what to build and how it should behave, running every version on my laptop, finding bugs, and sending back screenshots and error logs.
- **Models inside the app:** DeepSeek (through Vaaya) for chat, with Cohere as backup; Whisper for voice typing; Vaaya text-to-speech for reading aloud.

| Date | Work | What testing found and changed |
|---|---|---|
| 22 Dec | Search, food marks, cart with safety rules, order preview with an expiring id | Phone layout and messages fixed |
| 23 Dec | Jain support, MCP server with the ordering tools | |
| 24 Dec | Genie chat, saved sessions, retries, Hinglish, spelling correction | The model sent broken tool arguments and duplicate ids; the app now repairs the history. "panner tikka" was not understood, so spelling is corrected in code |
| 25 Dec | Order numbers, bill details, voice typing | Order confirmation sometimes repeated a line; cancel was hard to find |
| 26 Dec | Group orders, read aloud, suggestions, evals | Read aloud was silent, probably because Hinglish went to a Hindi voice. Suggestions ignored delivery and GST. "Under Rs 300" filtered the dish price, so bills went over |
| 26 Dec | Memory, live tracking, search filters, dish swap | My eval run passed 41 of 45. A shop's average delivery time hid a quick dish, and the model added a dessert that broke a spending limit; both are now checked in code |
| 27 Dec | Light theme, a yes for over-budget orders, deployment | Chat bubbles overlapped when the chat filled up, because they were being squeezed. Three intents failed until empty searches were retried |

What I learned: the model is good at understanding people, but anything that must never go wrong (allergies, money, placing an order) has to be decided by code.
