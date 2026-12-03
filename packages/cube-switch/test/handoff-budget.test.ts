/*
 * From pingdotgg/t3code@caadd9d34fae185693823b1ae7ad28737b9a855c
 * apps/server/src/orchestration-v2/ContextHandoffBudget.test.ts
 *
 * MIT License
 *
 * Copyright (c) 2026 T3 Tools Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handoffBudget,
  historyCost,
  selectHistory,
  type HistoricalMessage,
} from "../src/handoff-budget.ts";

const threadId = "thread:handoff";
const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
): HistoricalMessage => ({
  itemId: id,
  role,
  text,
  threadId,
  runId: "run:source",
  providerThreadId: "provider-thread:source",
  status: "interrupted",
  kind: role === "user" ? "user_message" : "assistant_message",
});
const messages = [
  message("item:one", "user", "Preserve every line.\n\n  And this indentation.\n"),
  message("item:two", "assistant", "Partial work: 日本語 🧪 مرحبا\n" + "x".repeat(600)),
];

describe("handoff budget", () => {
  it("omits oversized multilingual items whole, preserves original constraints and recent work", () => {
    const candidates = [
      messages[0]!,
      message("huge", "assistant", "界🧪".repeat(20_000)),
      message("old", "assistant", "a".repeat(4_000)),
      messages[1]!,
    ];
    const selected = selectHistory({
      messages: candidates,
      coverage: "thread:handoff runs 1-4",
      budget: 3_000,
    });
    assert.deepEqual(selected.messages, messages);
    assert.equal(selected.omittedItems, 2);
    assert.ok(historyCost(selected.messages, selected.context) <= 3_000);
  });

  it("names omitted items in the context", () => {
    const omitted = message("item:omitted", "assistant", "o".repeat(4_000));
    const selected = selectHistory({
      messages: [
        messages[0]!,
        omitted,
        ...Array.from({ length: 3 }, (_, i) => message(`item:recent-${i}`, "assistant", "recent")),
      ],
      coverage: "Provider context handoff. Thread: thread:handoff. Covered segments: 1-46.",
      budget: 3_000,
    });
    assert.deepEqual(selected.omittedItemIds, [omitted.itemId]);
    assert.ok(selected.context.includes(omitted.itemId));
  });

  it("uses singular wording for one selected, omitted or unlisted item", () => {
    const hello = message("item", "user", "Hello");
    const selected = selectHistory({
      messages: [hello],
      coverage: "Provider context handoff",
      omittedItems: 1,
      omittedItemIds: ["prior"],
      budget: 8_192,
    });
    assert.ok(selected.context.includes(
      "Selected 1 intact item; omitted 1 item. Omitted item IDs, newest last: prior.",
    ));
    const unlisted = selectHistory({
      messages: [hello],
      coverage: "Provider context handoff",
      omittedItems: 21,
      omittedItemIds: Array.from({ length: 21 }, (_, index) => `prior-${index}`),
      budget: 8_192,
    });
    assert.ok(unlisted.context.includes(" 1 older omitted item is not listed."));
  });

  it("reserves plural wording so a lone selected item still fits the budget", () => {
    const coverage = "Provider context handoff. Thread: thread. Covered segments: 1-1.";
    for (let idLength = 100; idLength <= 130; idLength++) {
      const lone = message(`turn-item:message:${"i".repeat(idLength)}`, "user", "Hello");
      for (let budget = 1_250; budget <= 1_400; budget++) {
        const selected = selectHistory({ messages: [lone], coverage, budget });
        if (selected.messages.length > 0)
          assert.ok(historyCost(selected.messages, selected.context) <= budget);
      }
    }
  });

  it("counts JSON escaping and UTF-8 bytes across many messages", () => {
    const candidates = Array.from({ length: 500 }, (_, i) =>
      message(`item:${i}`, i % 2 ? "assistant" : "user", '\u0000\\"🧪界'.repeat(15)),
    );
    for (const budget of [1_024, 4_000, 16_000]) {
      const selected = selectHistory({
        messages: candidates,
        coverage: "Retrieve omitted history",
        budget,
      });
      assert.ok(historyCost(selected.messages, selected.context) <= budget);
      assert.ok(selected.omittedItems > 0);
    }
  });

  it("fits the final envelope at intermediate selected/omitted digit boundaries", () => {
    const candidates = Array.from({ length: 20 }, (_, index) =>
      message(`boundary:${index}`, "user", "Short request"),
    );
    for (let budget = 4_000; budget <= 9_000; budget++) {
      const selected = selectHistory({
        messages: candidates,
        coverage: "Recover history",
        omittedItems: 90,
        budget,
      });
      assert.ok(historyCost(selected.messages, selected.context) <= budget);
    }
  });

  it("subtracts native usage, input, attachments, instructions and space for work", () => {
    const base = {
      tokenCap: 16_000,
      userText: "Continue",
      attachments: [],
      providerThread: {},
      nativeContextEstimate: 0,
      modelContextWindow: 32_000,
    };
    assert.ok(handoffBudget(base) < 16_000);
    assert.ok(handoffBudget({ ...base, nativeContextEstimate: 8_000 }) < handoffBudget(base));
    assert.equal(handoffBudget({ ...base, userText: "界".repeat(30_000) }), 0);
    assert.equal(
      handoffBudget({
        ...base,
        providerThread: {
          contextUsage: { usedTokens: 23_000, maxTokens: 24_000 },
        },
      }),
      0,
    );
    for (const sizeBytes of [100_000, 10 * 1024 * 1024]) {
      const attachments = [
        {
          type: "image",
          id: "attachment",
          name: "image.png",
          mimeType: "image/png",
          sizeBytes,
        },
      ];
      const withImage = handoffBudget({ ...base, attachments });
      assert.ok(withImage > 4_000);
      assert.ok(withImage < handoffBudget(base));
      assert.equal(handoffBudget({ ...base, attachments: [...attachments, ...attachments] }), 0);
      assert.equal(
        handoffBudget({
          ...base,
          tokenCap: 64_000,
          modelContextWindow: 1_000_000,
          userText: "x".repeat(70_000),
          attachments,
          providerThread: {
            contextUsage: { usedTokens: 0, maxTokens: 1_000_000 },
          },
        }),
        64_000,
      );
    }
    assert.equal(handoffBudget({ ...base, tokenCap: 2_000 }), 8_000);
    // The work reserve never takes more than half of a small local window.
    for (const [modelContextWindow, nativeContextEstimate, expected] of [
      [8_192, 0, 4_086],
      [32_768, 0, 16_758],
      [131_072, 50_000, 48_294],
    ] as const) {
      assert.equal(
        handoffBudget({ ...base, tokenCap: 64_000, modelContextWindow, nativeContextEstimate }),
        expected,
      );
    }
  });
});
