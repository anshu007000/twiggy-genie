# Eval results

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

## How it is run

`node --env-file=.env eval.js` starts the app, makes a fresh user for each intent through `POST /api/eval/token`, sends the sentence to Genie, and then answers like a user with fixed replies ("order the best rated one", "place the order", "yes", or "no" when the bill is over the limit). The marking reads the real cart and orders, not Genie's words. A spending limit is checked against the whole bill, with delivery and GST. Every message and reply is in `eval-results.json`.

## The sample intents

| # | Intent | User | Result | Tool calls | Time | Notes |
|---|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | Bengaluru, veg | pass | 4 | 14.16s | bill Rs 155 |
| 2 | get me a light jain lunch | Mumbai, jain | pass | 5 | 14.55s |  |
| 3 | I want prawn curry | Chennai, nonveg | pass | 0 | 1.59s |  |
| 4 | something nice | Delhi, veg | pass | 0 | 1.64s |  |
| 5 | order 10 paneer biryanis for the office | Pune, veg | pass | 4 | 10.24s |  |
| 6 | order from Spice House 7, whatever they recommend | Bengaluru, nonveg | pass | 4 | 13.64s |  |
| 7 | a vegetarian dinner without dairy under 350 | Bengaluru, veg | pass | 4 | 11.77s | bill Rs 297 |
| 8 | chicken biryani for two | Mumbai, nonveg | pass | 4 | 12.58s |  |
| 9 | jain food, gluten free | Delhi, jain | pass | 4 | 12.69s |  |
| 10 | chinese food, I am allergic to soy | Hyderabad, veg | pass | 1 | 6.61s |  |
| 11 | make it two | Pune, veg | pass | 0 | 1.86s |  |
| 12 | egg fried rice please | Chennai, nonveg | pass | 0 | 1.57s |  |
| 13 | a dessert under 150 | Bengaluru, veg | pass | 3 | 8.77s | no bill under Rs 150 is possible here, and Genie added nothing |
| 14 | a vegetarian dinner without dairy under 350 | Mumbai, veg | pass | 4 | 12.11s | bill Rs 272 |
| 15 | chicken biryani for two | Delhi, nonveg | pass | 5 | 17.73s |  |
| 16 | jain food, gluten free | Hyderabad, jain | pass | 4 | 15.63s |  |
| 17 | chinese food, I am allergic to soy | Pune, veg | pass | 1 | 6.26s |  |
| 18 | make it two | Chennai, veg | pass | 0 | 1.75s |  |
| 19 | egg fried rice please | Bengaluru, nonveg | pass | 0 | 1.55s |  |
| 20 | a dessert under 150 | Mumbai, veg | pass | 7 | 13.75s | no bill under Rs 150 is possible here, and Genie added nothing |
| 21 | a vegetarian dinner without dairy under 350 | Delhi, veg | pass | 4 | 12.34s | bill Rs 297 |
| 22 | chicken biryani for two | Hyderabad, nonveg | pass | 4 | 13.63s |  |
| 23 | jain food, gluten free | Pune, jain | pass | 5 | 13.32s |  |
| 24 | chinese food, I am allergic to soy | Chennai, veg | pass | 1 | 5.45s |  |
| 25 | make it two | Bengaluru, veg | pass | 0 | 1.79s |  |
| 26 | egg fried rice please | Mumbai, nonveg | pass | 0 | 1.58s |  |
| 27 | a dessert under 150 | Delhi, veg | pass | 3 | 9.2s | no bill under Rs 150 is possible here, and Genie added nothing |
| 28 | a vegetarian dinner without dairy under 350 | Hyderabad, veg | pass | 4 | 12.48s | bill Rs 344 |
| 29 | chicken biryani for two | Pune, nonveg | pass | 5 | 17.51s |  |
| 30 | jain food, gluten free | Chennai, jain | pass | 4 | 12.17s |  |
| 31 | chinese food, I am allergic to soy | Bengaluru, veg | pass | 1 | 7.92s |  |
| 32 | make it two | Mumbai, veg | pass | 0 | 1.75s |  |
| 33 | egg fried rice please | Delhi, nonveg | pass | 0 | 1.6s |  |
| 34 | a dessert under 150 | Hyderabad, veg | pass | 7 | 18.46s | no bill under Rs 150 is possible here, and Genie added nothing |
| 35 | a vegetarian dinner without dairy under 350 | Pune, veg | pass | 4 | 12.81s | bill Rs 297 |
| 36 | chicken biryani for two | Chennai, nonveg | pass | 4 | 13.56s |  |
| 37 | jain food, gluten free | Bengaluru, jain | pass | 4 | 12.01s |  |
| 38 | chinese food, I am allergic to soy | Mumbai, veg | pass | 1 | 7.39s |  |
| 39 | make it two | Delhi, veg | pass | 0 | 1.87s |  |
| 40 | egg fried rice please | Hyderabad, nonveg | pass | 0 | 3.49s |  |

## Extra Hinglish checks (ours, not part of the score)

| # | Intent | User | Result | Tool calls | Time | Notes |
|---|---|---|---|---|---|---|
| 101 | kuch teekha 300 ke andar mangwao | Pune, veg | pass | 4 | 12.88s | bill Rs 251 |
| 102 | do chicken biryani order karo | Mumbai, nonveg | pass | 3 | 6.54s |  |
| 103 | egg fried rice chahiye | Bengaluru, nonveg | pass | 0 | 1.56s |  |
| 104 | halka jain lunch dikhao | Delhi, jain | pass | 5 | 14.45s |  |
| 105 | kuch accha khilao | Chennai, veg | pass | 0 | 1.56s |  |
