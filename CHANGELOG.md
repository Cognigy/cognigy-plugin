## [1.30.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.29.2...v1.30.0) (2027-01-02)

### Features

* **skills:** add cognigyscript-workarounds skill ([#108](https://github.com/Cognigy/cognigy-plugin/issues/108)) ([cace5cd](https://github.com/Cognigy/cognigy-plugin/commit/cace5cd363d343a34282b8449e22c4de93d3e9ee))

## [1.29.2](https://github.com/Cognigy/cognigy-plugin/compare/v1.29.1...v1.29.2) (2026-12-31)

### Bug Fixes

* **tools:** label tools that overwrite existing data as destructive ([#105](https://github.com/Cognigy/cognigy-plugin/issues/105)) ([32ca3ad](https://github.com/Cognigy/cognigy-plugin/commit/32ca3ad5ee9fca491d2fe2754cd28f1266a2ce45))

## [1.29.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.29.0...v1.29.1) (2026-12-30)

### Bug Fixes

* **ci:** publish to npm only from main (CGY-55212) ([#107](https://github.com/Cognigy/cognigy-plugin/issues/107)) ([69b055b](https://github.com/Cognigy/cognigy-plugin/commit/69b055b3303156d587d7e12d4c4e9f60d29beb31))

## [1.29.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.28.0...v1.29.0) (2026-12-22)

### Features

* **agents:** build Flow Tools for AI Agents ([#100](https://github.com/Cognigy/cognigy-plugin/issues/100)) [skip ci] ([3e22477](https://github.com/Cognigy/cognigy-plugin/commit/3e224779dbde617cb17f4c2264476d429dce0f8c))
* **agents:** session start hooks, and one closing node in hook Flows ([#101](https://github.com/Cognigy/cognigy-plugin/issues/101)) ([9b1e698](https://github.com/Cognigy/cognigy-plugin/commit/9b1e698941b710e975f4d7d29afdb86c0a34f79f))

## [1.28.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.27.0...v1.28.0) (2026-12-22)

### Features

* **goals:** add manage_goals tool, Track Goal node and goals skill (CGY-54064) ([#99](https://github.com/Cognigy/cognigy-plugin/issues/99)) ([c49aeeb](https://github.com/Cognigy/cognigy-plugin/commit/c49aeeb9f0baccb77ba81af2aa1f471ca3270060))

## [1.27.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.26.2...v1.27.0) (2026-12-03)

### Features

* **simulator:** add manage_simulations tool and simulator skill ([#89](https://github.com/Cognigy/cognigy-plugin/issues/89)) ([4d7d703](https://github.com/Cognigy/cognigy-plugin/commit/4d7d703450c0cd1b59188141962546cdcb137e98))

## [1.26.2](https://github.com/Cognigy/cognigy-plugin/compare/v1.26.1...v1.26.2) (2026-12-01)

### Bug Fixes

* **skills:** correct knowledge tool id and condition examples in tools-setup ([#94](https://github.com/Cognigy/cognigy-plugin/issues/94)) ([e4f4b14](https://github.com/Cognigy/cognigy-plugin/commit/e4f4b147963aebf08931a95c8bb1161dc54cd482))

## [1.26.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.26.0...v1.26.1) (2026-11-30)

### Bug Fixes

* **audit:** attribute plugin writes again on Cognigy 2026.22.0+ ([#87](https://github.com/Cognigy/cognigy-plugin/issues/87)) [skip ci] ([c45a2fe](https://github.com/Cognigy/cognigy-plugin/commit/c45a2fef684b353dbe7e22d121a4eb211daf3d85))
* **flow-nodes:** use the real Go To execution modes and reject others ([#92](https://github.com/Cognigy/cognigy-plugin/issues/92)) ([587e322](https://github.com/Cognigy/cognigy-plugin/commit/587e322d19b82f0ce321ae13cb803fe19697c8df)), closes [#54](https://github.com/Cognigy/cognigy-plugin/issues/54)
* **tools:** bring the tool definitions payload back under budget ([#93](https://github.com/Cognigy/cognigy-plugin/issues/93)) ([044f4db](https://github.com/Cognigy/cognigy-plugin/commit/044f4db86e33a24dd853cf6d0b598a9c058b54df)), closes [#87](https://github.com/Cognigy/cognigy-plugin/issues/87) [#91](https://github.com/Cognigy/cognigy-plugin/issues/91)
* **tools:** reject multi-type tool parameters, allow one type plus null ([#91](https://github.com/Cognigy/cognigy-plugin/issues/91)) [skip ci] ([8f6d136](https://github.com/Cognigy/cognigy-plugin/commit/8f6d1366a6590e46e4645421868c93b7eb1cccf9)), closes [#61](https://github.com/Cognigy/cognigy-plugin/issues/61)

## [1.26.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.25.0...v1.26.0) (2026-11-26)

### Features

* **environments:** make adding environments easy to find and follow ([#83](https://github.com/Cognigy/cognigy-plugin/issues/83)) ([14388b1](https://github.com/Cognigy/cognigy-plugin/commit/14388b157ac61d9e1db44c03c49c25a99cb3cbd6))

## [1.25.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.24.0...v1.25.0) (2026-11-26)

### Features

* **logs:** read a project's Cognigy logs to debug agent test turns ([#85](https://github.com/Cognigy/cognigy-plugin/issues/85)) ([72af8f2](https://github.com/Cognigy/cognigy-plugin/commit/72af8f24e80432f020a7075a47e38127733c2156))

## [1.24.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.23.1...v1.24.0) (2026-11-17)

### Features

* **environments:** work with several Cognigy environments in one conversation ([#78](https://github.com/Cognigy/cognigy-plugin/issues/78)) ([14c75e9](https://github.com/Cognigy/cognigy-plugin/commit/14c75e9a5150bac61c251ecaf70cd4122162d39c))

## [1.23.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.23.0...v1.23.1) (2026-11-13)

### Bug Fixes

* **skills:** steer generated flows and code toward human-readable output ([#63](https://github.com/Cognigy/cognigy-plugin/issues/63)) ([db2a68a](https://github.com/Cognigy/cognigy-plugin/commit/db2a68a4406b7cd8ea190c283e75a6362b1fad13)), closes [#62](https://github.com/Cognigy/cognigy-plugin/issues/62)

## [1.23.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.22.8...v1.23.0) (2026-11-11)

### Features

* **agents:** build AI Agents by default, with skills, tools and settings ([#52](https://github.com/Cognigy/cognigy-plugin/issues/52)) [skip ci] ([bb77894](https://github.com/Cognigy/cognigy-plugin/commit/bb7789401aa0267f14e315c108c8d3cff1877908))
* **voice:** speech settings, speech-to-speech (S2S) first and the go-live audit for AI Agents ([#75](https://github.com/Cognigy/cognigy-plugin/issues/75)) ([8c947af](https://github.com/Cognigy/cognigy-plugin/commit/8c947afed3478b0a4d9bfc9b31b528b99d30bde1)), closes [#52](https://github.com/Cognigy/cognigy-plugin/issues/52)

### Bug Fixes

* **delete:** page endpoints with skip when deactivating a deleted flow's endpoints ([#76](https://github.com/Cognigy/cognigy-plugin/issues/76)) [skip ci] ([c31ffab](https://github.com/Cognigy/cognigy-plugin/commit/c31ffaba2b4815f1d3b53fbfcf2fc2f54da64905))
* **deps:** bump axios to 1.21.1 for follow-redirects advisory (GHSA-mrwp-f3q8-3g9p) ([#73](https://github.com/Cognigy/cognigy-plugin/issues/73)) [skip ci] ([65eda18](https://github.com/Cognigy/cognigy-plugin/commit/65eda1892131b8826036da1c3c6f9ccf1b4bde8f)), closes [#71](https://github.com/Cognigy/cognigy-plugin/issues/71)

## [1.22.8](https://github.com/Cognigy/cognigy-plugin/compare/v1.22.7...v1.22.8) (2026-11-11)

### Bug Fixes

* **skills:** load the voice go-live checklist before audit_voice_agent ([#74](https://github.com/Cognigy/cognigy-plugin/issues/74)) ([243c04a](https://github.com/Cognigy/cognigy-plugin/commit/243c04a4dc95ceb8929526b2d8f75424efef8d62))

## [1.22.7](https://github.com/Cognigy/cognigy-plugin/compare/v1.22.6...v1.22.7) (2026-11-10)

### Bug Fixes

* **llm:** never pick a voice-to-voice model as an agent's default LLM ([#69](https://github.com/Cognigy/cognigy-plugin/issues/69)) ([81efb0f](https://github.com/Cognigy/cognigy-plugin/commit/81efb0f189d70c8e38d88aeb9df9d71d369bf638))

## [1.22.6](https://github.com/Cognigy/cognigy-plugin/compare/v1.22.5...v1.22.6) (2026-11-06)

### Bug Fixes

* **deps:** upgrade zod to v4 (GHSA-mrhx-c7xc-m3w5) and refresh outdated dependencies ([#67](https://github.com/Cognigy/cognigy-plugin/issues/67)) ([47cb678](https://github.com/Cognigy/cognigy-plugin/commit/47cb67849dccb28fc40e868efadf88239167f2cf))
* **flow-nodes:** store question answers and keep trigger intent quick replies ([#58](https://github.com/Cognigy/cognigy-plugin/issues/58)) [skip ci] ([c2e43c6](https://github.com/Cognigy/cognigy-plugin/commit/c2e43c61e65d667fc0bc63370209c879251ed152))

## [1.22.5](https://github.com/Cognigy/cognigy-plugin/compare/v1.22.4...v1.22.5) (2026-10-30)

### Bug Fixes

* **deps:** update vulnerable dependencies ([#64](https://github.com/Cognigy/cognigy-plugin/issues/64)) ([9353ef8](https://github.com/Cognigy/cognigy-plugin/commit/9353ef8fb6e8d0a8b2694134f1164fd87f47459c))

## [1.22.4](https://github.com/Cognigy/cognigy-plugin/compare/v1.22.3...v1.22.4) (2026-10-27)

### Bug Fixes

* **tools:** read stored node config, not the chart index defaults ([#60](https://github.com/Cognigy/cognigy-plugin/issues/60)) ([3cec0db](https://github.com/Cognigy/cognigy-plugin/commit/3cec0dbca5871234dfa8aef8ae9002bf79926e9c))

## [1.22.3](https://github.com/Cognigy/cognigy-plugin/compare/v1.22.2...v1.22.3) (2026-10-23)

### Bug Fixes

* **tools:** slim tool descriptions and server instructions to contracts ([#55](https://github.com/Cognigy/cognigy-plugin/issues/55)) ([f1a82da](https://github.com/Cognigy/cognigy-plugin/commit/f1a82dadf210aa3a0ed3b8b6f438b7451ef337ac)), closes [#43](https://github.com/Cognigy/cognigy-plugin/issues/43)

## [1.22.2](https://github.com/Cognigy/cognigy-plugin/compare/v1.22.1...v1.22.2) (2026-10-19)

### Bug Fixes

* **agents:** preload subagent skills and add plugin eval suite ([#56](https://github.com/Cognigy/cognigy-plugin/issues/56)) ([81109b6](https://github.com/Cognigy/cognigy-plugin/commit/81109b6ecdfd8451e7579275615c308caa6e9817))

## [1.22.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.22.0...v1.22.1) (2026-10-12)

### Bug Fixes

* **flow-nodes:** support Copilot wait/status nodes, wrap adaptive cards, flag duplicate imports ([#57](https://github.com/Cognigy/cognigy-plugin/issues/57)) ([bbf474e](https://github.com/Cognigy/cognigy-plugin/commit/bbf474e093d8cc53b12535986ff7ef2229a9bec8))

## [1.22.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.21.0...v1.22.0) (2026-10-09)

### Features

* **tools:** add A2A agent-to-agent delegation support ([#53](https://github.com/Cognigy/cognigy-plugin/issues/53)) ([16ff421](https://github.com/Cognigy/cognigy-plugin/commit/16ff42186893a2ed1e68df4d27160b23c8ac3522))

## [1.21.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.20.1...v1.21.0) (2026-10-01)

### Features

* **flow-nodes:** show disabled nodes in list and omit them from render ([#51](https://github.com/Cognigy/cognigy-plugin/issues/51)) ([c8179e3](https://github.com/Cognigy/cognigy-plugin/commit/c8179e3c3da8ffbd696dc5e897afe6d74c8635dd))

## [1.20.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.20.0...v1.20.1) (2026-09-22)

### Bug Fixes

* **config:** derive sibling hosts when "api" is a whole DNS label ([#49](https://github.com/Cognigy/cognigy-plugin/issues/49)) ([ce778b5](https://github.com/Cognigy/cognigy-plugin/commit/ce778b576ad909e6f7fcac5d4328615d0d17afa8))

## [1.20.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.19.0...v1.20.0) (2026-09-21)

### Features

* **tools:** send talk_to_agent messages in Cognigy Endpoint Test Mode ([#46](https://github.com/Cognigy/cognigy-plugin/issues/46)) ([96d1b52](https://github.com/Cognigy/cognigy-plugin/commit/96d1b524598d9e9376b17419504cc076fc18fde2))

## [1.19.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.18.0...v1.19.0) (2026-09-15)

### Features

* **tools:** hint when Code Node code uses APIs the runtime does not have ([#45](https://github.com/Cognigy/cognigy-plugin/issues/45)) ([1b03482](https://github.com/Cognigy/cognigy-plugin/commit/1b03482587414e1c4a95f93873171ae2b0489f20)), closes [#41](https://github.com/Cognigy/cognigy-plugin/issues/41)

## [1.18.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.17.0...v1.18.0) (2026-09-15)

### Features

* **tools:** support AWS Bedrock LLM provider in setup_llm ([#22](https://github.com/Cognigy/cognigy-plugin/issues/22)) ([ac1f3d9](https://github.com/Cognigy/cognigy-plugin/commit/ac1f3d916a9d936d3fa12700abcd3a12210c017b))

## [1.17.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.16.0...v1.17.0) (2026-09-15)

### Features

* **installer:** drop Gemini CLI support (superseded by Antigravity) ([#32](https://github.com/Cognigy/cognigy-plugin/issues/32)) ([b622f0b](https://github.com/Cognigy/cognigy-plugin/commit/b622f0b258cc0ca4cac8aa5ca506b3dbe483c5e1))

## [1.16.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.15.1...v1.16.0) (2026-09-15)

### Features

* **tools:** support the LLM Prompt node on explicit user request ([#42](https://github.com/Cognigy/cognigy-plugin/issues/42)) ([7798e9f](https://github.com/Cognigy/cognigy-plugin/commit/7798e9f36798a6ebb141164ccefb0b9cb78cd70f))

## [1.15.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.15.0...v1.15.1) (2026-09-08)

### Bug Fixes

* **api:** tunnel Cognigy requests through corporate proxies ([#47](https://github.com/Cognigy/cognigy-plugin/issues/47)) ([4520406](https://github.com/Cognigy/cognigy-plugin/commit/45204061dd2965e33d21909236b16f870eb87860))

## [1.15.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.14.0...v1.15.0) (2026-09-01)

### Features

* attribute plugin changes in Cognigy audit events ([#38](https://github.com/Cognigy/cognigy-plugin/issues/38)) [skip ci] ([9760d20](https://github.com/Cognigy/cognigy-plugin/commit/9760d201b3581e1dab95e409fc9f441c8750d98f)), closes [Cognigy/cognigy#13652](https://github.com/Cognigy/cognigy/issues/13652)

### Bug Fixes

* **tools:** hold all concurrent first-change calls behind the backup gate ([#40](https://github.com/Cognigy/cognigy-plugin/issues/40)) ([d4dcb05](https://github.com/Cognigy/cognigy-plugin/commit/d4dcb058b36ce9af930dc3c513e6269e11cd46bf))
* **tools:** validate and normalize tool parameter schemas ([#39](https://github.com/Cognigy/cognigy-plugin/issues/39)) [skip ci] ([8c7255a](https://github.com/Cognigy/cognigy-plugin/commit/8c7255a8ed8ef95f7e32864c77d5e7aecbc4b982))

## [1.14.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.13.0...v1.14.0) (2026-08-27)

### Features

* **tools:** support OpenAI-compatible LLM providers in setup_llm ([#20](https://github.com/Cognigy/cognigy-plugin/issues/20)) ([45170a0](https://github.com/Cognigy/cognigy-plugin/commit/45170a050d4884fa76f1115a527cb80c18a6cc1d))

## [1.13.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.12.0...v1.13.0) (2026-08-26)

### Features

* **plugin:** ship Agent Plugins spec 1.0.0 manifests ([#34](https://github.com/Cognigy/cognigy-plugin/issues/34)) [skip ci] ([0440782](https://github.com/Cognigy/cognigy-plugin/commit/04407822fd31a44ba1b6ae150556bc0af78a3c1c)), closes [#35](https://github.com/Cognigy/cognigy-plugin/issues/35)
* **skills:** run red-teaming in the main session and deliver the report ([#33](https://github.com/Cognigy/cognigy-plugin/issues/33)) ([8258c91](https://github.com/Cognigy/cognigy-plugin/commit/8258c91b911199abe133da22c60b6a5c49a61f1c))
* **tools:** rename flows/projects/agents with DELETE_ prefix instead of deleting ([#21](https://github.com/Cognigy/cognigy-plugin/issues/21)) [skip ci] ([044df44](https://github.com/Cognigy/cognigy-plugin/commit/044df44807f6dcbf6d306aa0eacdf4425e6bf0cb))

### Bug Fixes

* **endpoints:** store the locale referenceId in localeId on endpoint creation ([#37](https://github.com/Cognigy/cognigy-plugin/issues/37)) [skip ci] ([132f22b](https://github.com/Cognigy/cognigy-plugin/commit/132f22bef0cc509b2178b18aa9f32c483045f0a8))

## [1.12.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.11.0...v1.12.0) (2026-08-21)

### Features

* **snapshots:** add manage_snapshots for backup and rollback ([#31](https://github.com/Cognigy/cognigy-plugin/issues/31)) ([1892215](https://github.com/Cognigy/cognigy-plugin/commit/1892215bcf6488a3a01def43e9e4194aa7ecc2c9))

## [1.11.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.10.1...v1.11.0) (2026-08-20)

### Features

* **skills:** agent-red-team skill and red-team agent ([#24](https://github.com/Cognigy/cognigy-plugin/issues/24)) ([1c34fb8](https://github.com/Cognigy/cognigy-plugin/commit/1c34fb8f2c42799a9497948fd5537a7a4f9df270))

## [1.10.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.10.0...v1.10.1) (2026-08-19)

### Bug Fixes

* make auto-updates actually reach users on ChatGPT + Codex and Antigravity ([#30](https://github.com/Cognigy/cognigy-plugin/issues/30)) ([aec1634](https://github.com/Cognigy/cognigy-plugin/commit/aec16343daae1d6435df8bf43626973f8833a68a)), closes [openai/codex#17425](https://github.com/openai/codex/issues/17425)

## [1.10.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.9.0...v1.10.0) (2026-08-18)

### Features

* **installer:** native Antigravity plugin support (IDE + agy CLI) ([#27](https://github.com/Cognigy/cognigy-plugin/issues/27)) ([151629f](https://github.com/Cognigy/cognigy-plugin/commit/151629fae397eef6f2ddce4dab69fcf90781e23a))

## [1.9.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.8.3...v1.9.0) (2026-08-18)

### Features

* full plugin-platform support for ChatGPT + Codex and Google Gemini CLI ([#18](https://github.com/Cognigy/cognigy-plugin/issues/18)) ([922efdc](https://github.com/Cognigy/cognigy-plugin/commit/922efdcffcbac3e612d27452683bc876eeb151a0)), closes [#4A0D8F](https://github.com/Cognigy/cognigy-plugin/issues/4A0D8F) [#6001FF](https://github.com/Cognigy/cognigy-plugin/issues/6001FF) [#26](https://github.com/Cognigy/cognigy-plugin/issues/26) [#26](https://github.com/Cognigy/cognigy-plugin/issues/26) [#26](https://github.com/Cognigy/cognigy-plugin/issues/26)

## [1.8.3](https://github.com/Cognigy/cognigy-plugin/compare/v1.8.2...v1.8.3) (2026-08-18)

### Bug Fixes

* **config:** derive endpoint/webchat/static URLs for prefixed tenant … ([#12](https://github.com/Cognigy/cognigy-plugin/issues/12)) [skip ci] ([31ac010](https://github.com/Cognigy/cognigy-plugin/commit/31ac010ad8266922f6762e713bb0f42e3f35cb78))
* make credentials work on hosts without userConfig support (VS Code, Cursor) ([#26](https://github.com/Cognigy/cognigy-plugin/issues/26)) ([ec83a97](https://github.com/Cognigy/cognigy-plugin/commit/ec83a9726c4dc8d76aa5be6ff1ab7274ec047463))

## [1.8.2](https://github.com/Cognigy/cognigy-plugin/compare/v1.8.1...v1.8.2) (2026-08-17)

### Bug Fixes

* **server:** shut down on stdin close, not just SIGINT/SIGTERM ([#28](https://github.com/Cognigy/cognigy-plugin/issues/28)) ([fa8591f](https://github.com/Cognigy/cognigy-plugin/commit/fa8591f8633b8effe212d05074b81ce6a54bb061))

## [1.8.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.8.0...v1.8.1) (2026-07-31)

### Documentation

* **docs-lookup:** filesystem-first lookup + REST API-route recipe ([#17](https://github.com/Cognigy/cognigy-plugin/issues/17)) ([d02bd88](https://github.com/Cognigy/cognigy-plugin/commit/d02bd88daad4414f84d118db5eadf8cdd0952d4b))

## [1.8.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.7.1...v1.8.0) (2026-07-31)

### Features

* **tools:** sort list_resources server-side and resolve the current user ([#16](https://github.com/Cognigy/cognigy-plugin/issues/16)) ([8c3e725](https://github.com/Cognigy/cognigy-plugin/commit/8c3e7252fed53f04933a53e5cf17383fefd44f5a))

## [1.7.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.7.0...v1.7.1) (2026-07-31)

### Bug Fixes

* **plugin:** npm-alias engine pin + one-command local dev testing ([#15](https://github.com/Cognigy/cognigy-plugin/issues/15)) ([68d7aec](https://github.com/Cognigy/cognigy-plugin/commit/68d7aecef10af58016d93e34d23e3f1c0e2f91ba))

## [1.7.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.6.0...v1.7.0) (2026-07-30)

### Features

* **plugin:** bundle Cognigy docs MCP server + docs-lookup steering ([#14](https://github.com/Cognigy/cognigy-plugin/issues/14)) ([bb6adf0](https://github.com/Cognigy/cognigy-plugin/commit/bb6adf02bf07ef4b5a8f03062b09d8518b244e77))

## [1.6.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.5.0...v1.6.0) (2026-07-27)

### Features

* **flow:** render operation — visualize flows (ASCII + mermaid + HTML) ([#13](https://github.com/Cognigy/cognigy-plugin/issues/13)) ([19f50d6](https://github.com/Cognigy/cognigy-plugin/commit/19f50d654362f11d4c6cf46b677251ffaee78c09)), closes [#111827](https://github.com/Cognigy/cognigy-plugin/issues/111827)

## [1.5.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.4.1...v1.5.0) (2026-07-22)

### Features

* **installer:** node-check bootstrap, desktop-only path, lifecycle subcommands ([#11](https://github.com/Cognigy/cognigy-plugin/issues/11)) ([b678243](https://github.com/Cognigy/cognigy-plugin/commit/b6782438e67e4b676d373f08050b29623626492e))

## [1.4.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.4.0...v1.4.1) (2026-07-20)

### Bug Fixes

* **plugin:** launch engine via npx so Desktop marketplace sync works ([#10](https://github.com/Cognigy/cognigy-plugin/issues/10)) ([4ca7fa4](https://github.com/Cognigy/cognigy-plugin/commit/4ca7fa412fa64ca31cd8044b7d6e3cd99cad7bee)), closes [#7](https://github.com/Cognigy/cognigy-plugin/issues/7)

## [1.4.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.3.1...v1.4.0) (2026-07-13)

### Features

* add xApps support (flow nodes + use-case templates) ([#9](https://github.com/Cognigy/cognigy-plugin/issues/9)) ([fdb6fde](https://github.com/Cognigy/cognigy-plugin/commit/fdb6fdee6c4331a9dcdd06eabee57cfc03985785))

## [1.3.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.3.0...v1.3.1) (2026-07-04)

### Bug Fixes

* **installer:** fix npx command, capitalize Desktop connector, add Windows guidance ([#7](https://github.com/Cognigy/cognigy-plugin/issues/7)) ([878ad97](https://github.com/Cognigy/cognigy-plugin/commit/878ad97b9bef6b7f114c61a67c6130c888dee2a9))

## [1.3.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.2.1...v1.3.0) (2026-07-04)

### Features

* one-command installer for Claude Code + Claude Desktop ([#6](https://github.com/Cognigy/cognigy-plugin/issues/6)) ([e90e2dd](https://github.com/Cognigy/cognigy-plugin/commit/e90e2dd658350bb2996448bc69f6017f0c7c2bf1)), closes [#claude-code](https://github.com/Cognigy/cognigy-plugin/issues/claude-code)

## [1.2.1](https://github.com/Cognigy/cognigy-plugin/compare/v1.2.0...v1.2.1) (2026-07-04)

### Bug Fixes

* **launcher:** spawn npm with a shell on Windows to avoid EINVAL ([#5](https://github.com/Cognigy/cognigy-plugin/issues/5)) ([87f9999](https://github.com/Cognigy/cognigy-plugin/commit/87f99994b5f7d58cea19527e238f2bb7a9f8ea4e))

## [1.2.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.1.0...v1.2.0) (2026-07-03)

### Features

* **flow-nodes:** add get operation for reading node config ([#3](https://github.com/Cognigy/cognigy-plugin/issues/3)) ([bf68cae](https://github.com/Cognigy/cognigy-plugin/commit/bf68cae1f5fc15843d31d67eda29f84d2dbc346f))
* **setup:** cognigy-setup CLI for GUI credential config ([#4](https://github.com/Cognigy/cognigy-plugin/issues/4)) [skip ci] ([cc66424](https://github.com/Cognigy/cognigy-plugin/commit/cc66424a0d1d9526a18310dfb3ee815536b08b05))

## [1.1.0](https://github.com/Cognigy/cognigy-plugin/compare/v1.0.2...v1.1.0) (2026-06-26)

### Features

* add Claude Code plugin/marketplace + voice go-live checklist ([#1](https://github.com/Cognigy/cognigy-plugin/issues/1)) ([72ea654](https://github.com/Cognigy/cognigy-plugin/commit/72ea6542e220780dd1ba175b46a72cc905537c64))

### Bug Fixes

* **build:** add repository field for npm provenance ([#2](https://github.com/Cognigy/cognigy-plugin/issues/2)) ([f2a2e0b](https://github.com/Cognigy/cognigy-plugin/commit/f2a2e0bdfdab215e8804dbfed00fca4abdced75f))

## [1.0.3](https://github.com/Cognigy/cognigy-mcp/compare/v1.0.2...v1.0.3) (2026-06-03)

### Miscellaneous

- change MCP name to NiCE Cognigy MCP ([#31](https://github.com/Cognigy/cognigy-mcp/pull/31)) ([265c0a6](https://github.com/Cognigy/cognigy-mcp/commit/265c0a6))

## [1.0.2](https://github.com/Cognigy/cognigy-mcp/compare/v1.0.1...v1.0.2) (2026-04-30)

### Features

- **tools:** provision HTTP tool code nodes on update ([b3aa229](https://github.com/Cognigy/cognigy-mcp/commit/b3aa2295d5634647e56a85c8563a2302db5a5be7))

### Bug Fixes

- disable husky in CI [skip ci] ([b2d219f](https://github.com/Cognigy/cognigy-mcp/commit/b2d219f07c367cbeb57c1cfd563bbb7f62e98a8c))
- **tools:** derive projectId from agent and flow references ([1da91fd](https://github.com/Cognigy/cognigy-mcp/commit/1da91fd86dd4d17b72143369d29df09acb087893))
- **tools:** resolve HTTP tool child nodes for updates ([f6d343d](https://github.com/Cognigy/cognigy-mcp/commit/f6d343d7c58a42af82520cbd484d78c431aee3bc))

## [1.0.1](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.17...v1.0.1) (2026-04-24)

### ⚠ BREAKING CHANGES

- read_guide tool for hard-coup. of resources with tools | fixes in handlers

### Features

- **tool:** create voice gateway to establish webRTC through tool ([2ee961b](https://github.com/Cognigy/cognigy-mcp/commit/2ee961b1bcabff47ac8f8bf9e205da2281be2b31))
- **tool:** manage_settings supports knowledge store models, coupled with manage_knowledge ([044447f](https://github.com/Cognigy/cognigy-mcp/commit/044447fe77e3a2c2c6fec67a5f1a2ea239dd2c52))
- **tool:** manage_settings to manage speech providers ([7cb6427](https://github.com/Cognigy/cognigy-mcp/commit/7cb64272c2edbd3bc75681cdcdff4b1b6703e077))

### Bug Fixes

- **avatar:** re-fixed avatar image blank bug in flow ([c1ef5e5](https://github.com/Cognigy/cognigy-mcp/commit/c1ef5e5b776f4546d8474a7ebb55f58301066a51))
- fixed handling auto child-node creation | resource reuse on new projects with pkgs fixed ([b1b8e46](https://github.com/Cognigy/cognigy-mcp/commit/b1b8e464dd51f1165b8d95ab0778952a789cbd14))
- improve agent avatar preview and knowledge model guidance ([5682e5c](https://github.com/Cognigy/cognigy-mcp/commit/5682e5c49b03a6cf007bc7abdb262c2be48bc410))
- include LLM connection dependencies by referenceId ([ec8f94b](https://github.com/Cognigy/cognigy-mcp/commit/ec8f94b059d457e35a9011e43ea17a5d3e70fea6))
- **llm:** llm and connection coupling | create_ai_agent tune | pkg over setup for llm ([7598537](https://github.com/Cognigy/cognigy-mcp/commit/7598537d2b98b39d3af3d0cf88f524a0e8a16f5e))
- read_guide tool for hard-coup. of resources with tools | fixes in handlers ([eb61841](https://github.com/Cognigy/cognigy-mcp/commit/eb618411602b7a245d91966cd2e43d17fb69ff89))

## [0.2.17](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.16...v0.2.17) (2026-04-09)

### Features

- **tool:** auto-resolve or create REST endpoint by agent ID ([0e4cacc](https://github.com/Cognigy/cognigy-mcp/commit/0e4caccc0d2988eceeaf067ae6f4ddad43a8ddf2))

## [0.2.16](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.15...v0.2.16) (2026-04-08)

### Bug Fixes

- rebranded the official name of the product ([928c941](https://github.com/Cognigy/cognigy-mcp/commit/928c9412da6318f430fc877f7e09049e8c0ff91f))

## [0.2.15](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.14...v0.2.15) (2026-04-07)

### Features

- **packages:** expand manage_packages import and export workflow ([8092cd0](https://github.com/Cognigy/cognigy-mcp/commit/8092cd0913e0821e818ce85f4613ed252943e3f8))

## [0.2.14](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.13...v0.2.14) (2026-03-31)

### Bug Fixes

- **ci:** fetch full git history for changelog generation ([e6e0e88](https://github.com/Cognigy/cognigy-mcp/commit/e6e0e8805d59e864ec1a4746b7fc26a1eba37120))

## [0.2.13](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.12...v0.2.13) (2026-03-31)

### Features

- added claude code rules and add_tool skill ([ef08b21](https://github.com/Cognigy/cognigy-mcp/commit/ef08b2157bd078359825a2a2b2e17de91782b9b1))
- **ci:** add automated semantic changelog and commit message enforcement ([9446147](https://github.com/Cognigy/cognigy-mcp/commit/9446147d7809865b8852cb8861d803e4f4720a55))
- **mcp:** add manage_packages tool for package upload and import ([15a5593](https://github.com/Cognigy/cognigy-mcp/commit/15a5593735a2d721457455fe6ff9568cfda86ee9))
- modified manifest.json for claude marketplace ([a6e2ba4](https://github.com/Cognigy/cognigy-mcp/commit/a6e2ba40ab5b51dcecf95b87433e522fc062d21a))

## [0.2.12](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.11...v0.2.12) (2026-03-24)

### Bug Fixes

- linking to documents in README ([0920cab](https://github.com/Cognigy/cognigy-mcp/commit/0920cab006d121ad62b38405f1dfa94ae7ed0032))

## [0.2.11](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.10...v0.2.11) (2026-03-24)

## [0.2.10](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.9...v0.2.10) (2026-03-23)

## [0.2.9](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.8...v0.2.9) (2026-03-18)

## [0.2.8](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.7...v0.2.8) (2026-03-18)

## [0.2.7](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.6...v0.2.7) (2026-03-17)

## [0.2.6](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.5...v0.2.6) (2026-03-09)

## [0.2.5](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.4...v0.2.5) (2026-03-06)

### Features

- CLI design | pipeline summary Adjustment ([#12](https://github.com/Cognigy/cognigy-mcp/issues/12)) ([48146df](https://github.com/Cognigy/cognigy-mcp/commit/48146df6faafcdbf73bf96a5aaaa2e776f403695))

## [0.2.4](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.3...v0.2.4) (2026-03-05)

## [0.2.3](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.2...v0.2.3) (2026-03-05)

## [0.2.2](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.1...v0.2.2) (2026-03-05)

## [0.2.1](https://github.com/Cognigy/cognigy-mcp/compare/v0.2.0...v0.2.1) (2026-03-05)

## [0.2.0](https://github.com/Cognigy/cognigy-mcp/compare/v0.1.4...v0.2.0) (2026-03-05)

## [0.1.4](https://github.com/Cognigy/cognigy-mcp/compare/v0.1.3...v0.1.4) (2026-03-05)

## [0.1.3](https://github.com/Cognigy/cognigy-mcp/compare/v0.1.2...v0.1.3) (2026-03-04)

## [0.1.2](https://github.com/Cognigy/cognigy-mcp/compare/v0.1.1...v0.1.2) (2026-03-04)

## 0.1.1 (2026-03-04)
