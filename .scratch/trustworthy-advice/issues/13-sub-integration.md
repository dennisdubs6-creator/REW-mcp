# 13: Sub integration and sub reflections

**What to build:** Sub integration finds the real crossover, is honest about delay ambiguity, and a subwoofer's own ringing is not reported as a room reflection.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] An 80 Hz crossover is found at about 80 Hz when the mains have a null at 250 Hz
- [ ] Delay is estimated across the crossover region; a sub 10 ms late is not reported as '+2.5 ms' without an ambiguity flag and the alternatives
- [ ] A sub-only impulse response does not produce a 'significant reflection' from its own ringing
- [ ] Full suite and lint pass
