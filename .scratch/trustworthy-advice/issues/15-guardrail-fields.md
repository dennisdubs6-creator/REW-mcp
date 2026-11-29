# 15: Guardrail fields on every advice output

**What to build:** Every advice-producing tool output carries the human-judgment flag and its confidence limitations, as the guardrails doc requires.

**Blocked by:** 01

**Status:** done

- [x] Each advice-producing tool's output includes human_judgment_required: true
- [x] Each includes a confidence-limitations list that reflects the inputs that were missing or weak
- [x] A test covers every advice-producing tool
- [x] Full suite and lint pass
