import { describe, expect, it } from "vite-plus/test";

import metadata from "../../t3bot.json" with { type: "json" };
import { latestNightlyTag, syncReport, updateMetadata } from "./sync-upstream.ts";

describe("upstream sync", () => {
  it("selects the latest nightly numerically, ignoring previews and peeled tag refs", () => {
    expect(
      latestNightlyTag([
        "v0.1.18-nightly.20261218.10",
        "v0.1.18-nightly.20261218.9",
        "v0.1.17-nightly.20261217.100",
        "v0.1.19-preview.20261219.1",
        "v0.1.19-nightly.20261219.1^{}",
        "v0.1.20",
      ]),
    ).toBe("v0.1.18-nightly.20261218.10");
    expect(latestNightlyTag(["v0.1.20"])).toBeUndefined();
  });

  it("preserves fork configuration, advances fork.version with upstream, and writes a final newline", () => {
    const next = {
      tag: "v0.1.18-nightly.20261219.1",
      commit: "a".repeat(40),
      syncedAt: "2026-12-19",
    };
    expect(updateMetadata(metadata, next.tag, next.commit, next.syncedAt)).toBe(
      JSON.stringify(
        {
          ...metadata,
          upstream: { ...metadata.upstream, ...next },
          fork: { ...metadata.fork, version: "0.1.18" },
        },
        null,
        2,
      ) + "\n",
    );
  });

  it("separates conflicted paths from all upstream changes and escapes embedded newlines", () => {
    const report = syncReport({
      tag: metadata.upstream.tag,
      commit: metadata.upstream.commit,
      branch: "sync/test",
      status: "Conflicts",
      files: ["clean.ts", "two words.ts", "one\ntwo.ts"],
      conflicts: ["two words.ts", "one\ntwo.ts"],
    });
    expect(report).toContain(
      "## Conflicts (2)\n\n- `two words.ts`\n- `one\\ntwo.ts`\n\n## Changed upstream files (3)",
    );
    expect(report).toContain("- `clean.ts`");
  });
});
