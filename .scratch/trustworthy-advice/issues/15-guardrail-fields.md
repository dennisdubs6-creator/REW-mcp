# 15: Guardrail fields on every advice output

**What to build:** Every advice-producing tool output carries the human-judgment flag and its confidence limitations, as the guardrails doc requires.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Each advice-producing tool's output includes human_judgment_required: true
- [ ] Each includes a confidence-limitations list that reflects the inputs that were missing or weak
- [ ] A test covers every advice-producing tool
- [ ] Full suite and lint pass
