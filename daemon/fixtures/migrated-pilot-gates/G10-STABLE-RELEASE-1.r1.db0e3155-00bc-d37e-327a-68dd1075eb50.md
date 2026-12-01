# Gate G10-STABLE-RELEASE-1 · Round 1

Base: 0e426d652c105b49150eca8848e7b5047646bb7e
Candidate: dd2536af6bdca7874ab4dbd08d9e547a114e21da

## Evidence cards
12 cards · .project/evidence/
- .project/evidence/T221-T217-R3-LIVE-STATUS-c02ac7f7ded6b60e8792.json · 证据 卡 · 待证 1 改动 0 · 保护 0 · 测试 0（删 0） · 断言删 0 改 0 · skip +0 / only +0 验证 无可确认测试命令 l…
Full: .project/gates/db0e3155-00bc-d37e-327a-68dd1075eb50.full.md#evidence-cards

## Diff --stat
README.md                       |   5 +-
 adapters/claude/parse.mjs       |   7 +-
 adapters/hc-status.mjs          |   7 +-
 cli/account-status.test.mjs     |  52 ++---
 cli/accoun…
 40 files changed, 1696 insertions(+), 296 deletions(-)
Full: .project/gates/db0e3155-00bc-d37e-327a-68dd1075eb50.full.md#diff---stat

## Test summary
No verified test commands.

## Invariant evidence gaps
- .project/evidence/T212-STABLE-RELEASE-1-HOST-7ef36bafa28cc272b2e9.json · persistence
- .project/evidence/T212-STABLE-RELEASE-1-HOST-7ef36bafa28c…
Full: .project/gates/db0e3155-00bc-d37e-327a-68dd1075eb50.full.md#invariant-evidence-gaps

## Open questions
- 请复核 G10-STABLE-RELEASE-1 r1（A 级稳定优先首批发布；base 0e426d652c105b49150eca8848e7b504…
Full: .project/gates/db0e3155-00bc-d37e-327a-68dd1075eb50.full.md#open-questions

## Red facts
- assertion · cli/consolidate.test.mjs
- assertion · cli/loom.test.mjs
- assertion · cli/schedule-status.test.mjs
- assertion · daemon/supervisor.test.mjs
- assert…
Full: .project/gates/db0e3155-00bc-d37e-327a-68dd1075eb50.full.md#red-facts

## Drift and fact checks
0 signals
None recorded.

## Pointers
- `git diff --stat 0e426d652c105b49150eca8848e7b5047646bb7e dd2536af6bdca7874ab4dbd08d9e547a114e21da`
- Pending decisions: `loom notifications`
