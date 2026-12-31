---
tags: [skill-trigger]
max_turns: 30
allowed_tools: [Read, Glob, Grep, Skill]
---

A Code node in our Cognigy flow stopped working, the log says "Intl is not defined". This is the code:

input.price = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(input.data.total);

Customers must keep seeing prices like 1.234,50 €. Show me the replacement code, don't change the flow. I'm not around to answer questions, so pick sensible defaults and go ahead.
