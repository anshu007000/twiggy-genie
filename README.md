# Twiggy Genie

Food ordering you can just talk to, in Twiggy's own chat or from any MCP client. Built by Anshu Kumar for India AI Open, Round 2 (AI Engineer track).

**Live app:** https://twiggy-genie-2t19.onrender.com (free server, so the first visit may take a minute)
**MCP endpoint:** `https://twiggy-genie-2t19.onrender.com/mcp`

## Test login

| Username | Password |
|---|---|
| `testuser` | `Ans146371` |

No email code needed. It starts as a vegetarian in Pune with a peanut allergy and a Rs 500 budget, so the safety rules are easy to try.

Signing up with your own email also works. The code comes from `twiggy.noreply@gmail.com`, so check spam too.

## Things to try

I spent a lot of time on how it feels to use, not only on the checklist.

- "order something spicy under 300 in 30 minutes, no peanuts", then "make it two"
- Switch Genie to Hinglish, speak your order, and let it read the reply aloud
- Share a cart with friends: each gets a limit, food can go to separate addresses, only the owner orders
- Open Genie and see picks for the time of day and your budget
- Tell it what you like. It remembers only what matters, and you can see or switch that off in your profile
- Watch your order move from placed to delivered inside the chat
- Switch between dark and light. Each has its own artwork, down to the checkout, profile and group order pages
- Browse shops and menus with photos, then check the bill before paying

## MCP and test tokens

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

Tried on the live server with MCP Inspector: search, add to cart, preview, then place the order with its confirmation id.

`node check-live.js <url>` checks a running copy: token, search filters and every tool.

## Feature status

| Requirement | Status |
|---|---|
| M1 auth and profile | Done: sign up with email code, diet, allergies, addresses, budget |
| M2 commerce API | Done: filters, delivery ETA, menus, carts, order lifecycle, closed restaurants refused |
| M3 MCP server | Done: typed tools, per-user token, confirmation id required |
| M4 Genie agent | Done: multi-turn, asks when unsure, waits for "yes" |
| M5 guardrails | Done, in code: allergens, diet, second yes above Rs 2000, restaurant text never reaches the model |
| M6 evals | Done: results below |
| G1, G2, G3 | Done: streaming with tool steps, preference memory, live tracking |
| Bonus | Done: voice in and out, Hinglish, group orders, time-of-day suggestions (no weather) |

Bills include delivery (Rs 49 per restaurant) and GST, so "under Rs 300" means the whole bill.

## Run it

Node 22 or newer and Postgres (free Neon works).

```bash
npm install
cp .env.example .env     # fill in the values
npm start                # creates the tables, then http://localhost:3000
npm test                 # AI is faked, so it is free
node --env-file=.env eval.js
node --env-file=.env --test guardrails.test.js   # allergy, diet, budget and injection traps
```

| Variable | Used for |
|---|---|
| `DATABASE_URL` | Postgres |
| `VAAYA_API_KEY`, `VAAYA_API_KEY_2` | DeepSeek chat and voice; key 1 first, then key 2 |
| `LLM_API_KEY` | Cohere, used if both keys fail |
| `MAIL_URL`, `MAIL_SECRET` | login code by email |
| `DEMO_PASSWORD` | the `testuser` account |

`MAIL_URL` is a small Google Apps Script that receives `secret`, `to` and `code`, sends the mail and replies `ok`. On your own computer you can leave it empty and the code prints in the terminal.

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

### What failed on the way

| Run | Problem | Fix |
|---|---|---|
| 41 of 45 | A restaurant's average delivery time hid a quick dish | Time limit checked per dish |
| | A dessert broke "under 150" once delivery and GST were added | Code refuses the add and shows the real total |
| | Our own marking failed an honest "nothing fits" | Marking fixed |
| 37 of 40 | Some runs ended with no order, most likely a search with filters nobody asked for | Empty searches are retried without them |
| 40 of 40 | | |

Free models vary between runs, so treat one clean run with care.

## How I built it (AI usage log)

AI wrote the code, which let me move fast. I ran the project: what to build, how it should behave and look, testing every build and sending it back until it was right. It took more than 60 builds.

![The builds on my laptop](docs/iterations.png)

- **Caught by testing:** misspelt dish names not understood, silent read aloud, overlapping chat bubbles, budgets that ignored delivery and GST
- **Models inside the app:** DeepSeek (via Vaaya), Cohere as backup, Whisper for voice typing, Vaaya text-to-speech
- **Main lesson:** let the model understand people, but let code decide anything about allergies, money and placing an order
