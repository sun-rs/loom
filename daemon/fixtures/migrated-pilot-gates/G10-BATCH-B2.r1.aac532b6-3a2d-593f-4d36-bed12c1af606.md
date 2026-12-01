# Gate G10-BATCH-B2 · Round 1

Base: 85857ae296547bc262b0f8e11e979bbd34b87316
Candidate: 0e426d652c105b49150eca8848e7b5047646bb7e

## Evidence cards
2 cards · .project/evidence/
- .project/evidence/T207-G10-BATCH-B2-HOST-0bc9e2e6c23ddfa1873b.json · 证据 卡 · 待证 2 改动 0 · 保护 0 · 测试 0（删 0） · 断言删 0 改 0 · skip +0 / only +0 验证 1/1 通过 · 沙箱 0 / 外…
Full: .project/gates/aac532b6-3a2d-593f-4d36-bed12c1af606.full.md#evidence-cards

## Diff --stat
adapters/tui-version.mjs         | 15 +++--
 cli/loom.mjs                     | 11 ++--
 cli/prompt-doctor.mjs            | 17 +++---
 daemon/lifecycle-resume.test.mjs | 35 ++++++++++…
 10 files changed, 150 insertions(+), 74 deletions(-)
Full: .project/gates/aac532b6-3a2d-593f-4d36-bed12c1af606.full.md#diff---stat

## Test summary
No verified test commands.

## Open questions
- 请复核 G10-BATCH-B2 r1（B 级三项小修合批 + C 级状态清单同步；base 85857ae296547bc262b0…
Full: .project/gates/aac532b6-3a2d-593f-4d36-bed12c1af606.full.md#open-questions

## Red facts
None recorded.

## Drift and fact checks
3 signals
stuck oar-44e6716b-870a-4271-9911-8f8a8d204728 · reason=busy-without-output logOnly=true
stuck oar-44e6716b-870a-4271-9911-8f8a8d204728 · reason=busy-…
Full: .project/gates/aac532b6-3a2d-593f-4d36-bed12c1af606.full.md#drift-and-fact-checks

## Pointers
- `git diff --stat 85857ae296547bc262b0f8e11e979bbd34b87316 0e426d652c105b49150eca8848e7b5047646bb7e`
- Pending decisions: `loom notifications`
