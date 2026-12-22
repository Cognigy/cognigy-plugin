---
tags: [tool-choice]
max_turns: 30
allowed_tools: [Read, Glob, Grep, Skill]
---

Build me a Cognigy agent in a brand-new project that tells customers where their order is. Give it a tool that looks up an order by its number at https://api.example.com/orders/{orderNumber} and passes only the order's status and delivery date on to the agent, never the customer's address. I'm not around to answer questions, so pick sensible defaults and go ahead.
