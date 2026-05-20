// read_and_edit — compound tool that reads, validates, and edits in one call.
//
// Replaces the typical two-turn sequence:
//   Turn 1: Read({file_path})  → model receives 4-8k chars of file context
//   Turn 2: Edit({file_path, old_string, new_string})  → may fail with
//           "old_string not found" or "matches N times", forcing another Read
//
// With one round-trip:
//   ReadAndEdit({file_path, old_string, new_string, expect_match_count?})
//   → either succeeds and returns ±3 lines of context around the edit,
//     or fails with the full file content (or surrounding 30-line window)
//     so the model can recover in the SAME turn's tool result.
//
// Why this is leverage on small models: each turn carries ~500-1000 tokens
// of overhead (system prompt + tool schemas + previous turns). Collapsing
// read→edit from 2 turns to 1 saves a full forward pass — empirically ~5s
// of wall clock on Qwen3.6-A3B local — AND reduces the chance of the model
// losing context between the read and the edit.

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

function contextWindow(content: string, oldString: string, lines = 3): string {
  const idx = content.indexOf(oldString);
  if (idx === -1) return "";
  // Find line numbers spanning the match
  const before = content.slice(0, idx);
  const startLine = before.split("\n").length;
  const matchLineCount = oldString.split("\n").length;
  const endLine = startLine + matchLineCount - 1;
  const allLines = content.split("\n");
  const winStart = Math.max(0, startLine - 1 - lines);
  const winEnd = Math.min(allLines.length, endLine + lines);
  return allLines
    .slice(winStart, winEnd)
    .map((l, i) => {
      const ln = winStart + i + 1;
      const isMatch = ln >= startLine && ln <= endLine;
      return `${isMatch ? ">" : " "} ${String(ln).padStart(4)} | ${l}`;
    })
    .join("\n");
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "read_and_edit",
    label: "ReadAndEdit",
    description:
      "Compound tool: reads a file, replaces old_string with new_string, writes back. " +
      "old_string must match exactly once unless expect_match_count is set. " +
      "On success returns ±3 lines of context around the edit. " +
      "On failure returns a window of surrounding content so you can retry without a separate Read.",
    parameters: Type.Object({
      file_path: Type.String({ description: "Absolute file path" }),
      old_string: Type.String({
        description:
          "Exact text to replace. Include 2-3 lines of surrounding context to make it unique.",
      }),
      new_string: Type.String({
        description: "Replacement text. Use empty string to delete the matched section.",
      }),
      expect_match_count: Type.Optional(
        Type.Integer({
          minimum: 1,
          description:
            "Expected occurrences of old_string. Default 1. Set N to apply to N copies (rare).",
        }),
      ),
    }),
    async execute(_id, { file_path, old_string, new_string, expect_match_count }) {
      if (!existsSync(file_path)) {
        return {
          content: [
            {
              type: "text",
              text:
                `Error: file does not exist: ${file_path}\n` +
                `Use the write tool to create it.`,
            },
          ],
          details: {},
          isError: true,
        };
      }

      let content: string;
      try {
        content = readFileSync(file_path, "utf-8");
      } catch (e) {
        return {
          content: [
            { type: "text", text: `Error reading ${file_path}: ${(e as Error).message}` },
          ],
          details: {},
          isError: true,
        };
      }

      const expected = expect_match_count ?? 1;
      const occurrences = content.split(old_string).length - 1;

      if (occurrences === 0) {
        // Help the model recover without a separate Read.
        // Show file head if small, else first 60 lines.
        const lines = content.split("\n");
        const headLineCount = lines.length <= 120 ? lines.length : 60;
        const tailLineCount = lines.length > 120 ? 30 : 0;
        const head = lines
          .slice(0, headLineCount)
          .map((l, i) => `  ${String(i + 1).padStart(4)} | ${l}`)
          .join("\n");
        const tail = tailLineCount
          ? "\n  ...\n" +
            lines
              .slice(lines.length - tailLineCount)
              .map((l, i) => `  ${String(lines.length - tailLineCount + i + 1).padStart(4)} | ${l}`)
              .join("\n")
          : "";
        return {
          content: [
            {
              type: "text",
              text:
                `Error: old_string not found in ${file_path}.\n\n` +
                `File contents (${lines.length} lines):\n` +
                head +
                tail +
                `\n\nRetry with old_string copied verbatim from above, including indentation.`,
            },
          ],
          details: { occurrences },
          isError: true,
        };
      }

      if (occurrences !== expected) {
        return {
          content: [
            {
              type: "text",
              text:
                `Error: old_string matches ${occurrences} times in ${file_path}; expected ${expected}.\n` +
                `Make old_string unique by including more surrounding context, OR set expect_match_count=${occurrences} ` +
                `to replace all copies.`,
            },
          ],
          details: { occurrences, expected },
          isError: true,
        };
      }

      // Apply replacement (all occurrences if expect_match_count == occurrences).
      const updated = content.split(old_string).join(new_string);
      try {
        writeFileSync(file_path, updated, { encoding: "utf-8" });
      } catch (e) {
        return {
          content: [
            { type: "text", text: `Error writing ${file_path}: ${(e as Error).message}` },
          ],
          details: {},
          isError: true,
        };
      }

      // Success: return context window around the (first) edited region.
      const window_ = contextWindow(updated, new_string || "", 3);
      const summary =
        `Edited ${file_path} (${occurrences} replacement${occurrences === 1 ? "" : "s"}).\n` +
        (window_ ? `\nContext after edit:\n${window_}` : "");
      return {
        content: [{ type: "text", text: summary }],
        details: { occurrences, bytes_written: updated.length },
      };
    },
  });
}
