# Architecture

```mermaid
flowchart LR
  B[Web page<br/>public/index.html] -->|REST| S[Express server]
  B -->|chat, streamed| G[Genie agent<br/>genie.js]
  C[Claude, Cursor,<br/>MCP Inspector] -->|/mcp + bearer token| M[MCP server<br/>mcp.js]
  G -->|same MCP tools, in memory| M
  G -->|messages + tool schemas| L[DeepSeek, then Cohere]
  S --> R[Rules<br/>search.js cart.js order.js group.js]
  M --> R
  R --> D[(Postgres)]
  R --> J[Restaurants and dishes<br/>data/*.json]
  G --> P[Memory<br/>memory.js]
  P --> D
  S -->|live order status| B
```

One Node process serves the page, the REST API, `/mcp` and Genie. The website, Genie and outside assistants all reach the same rule files, so there is no second path that skips a check.

## Safety lives in code

| Risk | Where it is stopped |
|---|---|
| Allergen or wrong diet | `isSafe` in `search.js`, used by search, menus and every add to cart. Unknown diet or missing data means "no" |
| Ordering without asking | `place_order` needs a confirmation id from `preview_order`: 10 minutes, works once, tied to the user and to the exact bill. Genie also needs a clear "yes" in the message right after the bill |
| Bill changed after the preview | the bill is built again at order time and must match |
| Spending amount said in chat | Genie's code refuses to add food that takes the bill over it, unless the user then insists |
| Remembered allergy or diet | memory can only make the rules stricter, never looser |
| Over the saved budget | the bill shows a warning; over MCP `place_order` also needs `confirmOverBudget`, after the user says yes |
| Big bill | above Rs 2000 `place_order` needs `confirmLarge`, which Genie sets only after a second yes |
| Hidden instructions in restaurant data | restaurant descriptions are never returned by search, menus or MCP, so the model cannot read them |
| Another person's data | the user comes only from the token, never from tool input |

**Why the confirmation id is in code.** A prompt is a request; a model can misread it or be talked out of it. The database check cannot be argued with, and it protects outside assistants whose prompts we never see.

## How Genie decides to ask or act

1. **Code answers the clear cases** without the model: yes and no, cancel and track, "add 2 paneer tikka", "order the same again", "make it two", a dish that breaks an allergy, a request too vague to search. They are instant, free and the same every time.
2. **Everything else goes to the model** with the MCP tools. If no exact dish is named, it searches, shows up to three picks and asks which one. It adds only when a dish is named or chosen.
3. **An order is never placed in one step.** The bill is shown first.

## Memory

Genie remembers only four kinds of thing the user says about themselves: likes, dislikes, allergies and diet. Plain code finds them, not the model, so small talk and questions are never stored. It is on by default, and the profile page lists everything with a delete button and an off switch. "Your usual" is not stored; it is worked out from past orders.

## Data

| Table | Holds |
|---|---|
| `users` | profile: city, address, diet, allergies, budget; password hash |
| `tokens`, `codes` | hashed login tokens (60 days) and email codes (10 minutes) |
| `addresses` | saved addresses |
| `carts`, `cart_items` | one cart per user; a dish knows its restaurant |
| `previews` | confirmation ids with the bill they belong to |
| `orders` | the bill as it was, payment method, time placed |
| `chats` | saved Genie conversations |
| `memories` | likes, dislikes, allergies and diet the user stated (at most 30; `users.memory_on` switches it off) |
| `food_groups`, `group_members`, `group_items` | a shared cart: the owner's food stays in `cart_items`, friends' food is in `group_items` |

Restaurants and dishes are read from JSON into memory: they do not change, and searching 3,000 rows needs no database.

## Trade-offs

- **Order status is worked out from the order's age** (accepted at 30s, delivered at 4 minutes). No background job to run, and it survives restarts.
- **Delivery time uses the city centre** as the user's spot, because addresses are free text with no map position.
- **Free models** limit requests per minute and per day, so there is a spare key, a backup provider, and code answers for clear cases.
- **One HTML file for the page**: no build step, but it is large and would be split next.
- **Order status is pushed into the chat** (server-sent events, checked every 5 seconds). Group carts and the orders page are still refreshed on a timer; simple, and enough at this size.
- **Voice** sends audio to the AI provider; if it is unavailable, typing still works.
