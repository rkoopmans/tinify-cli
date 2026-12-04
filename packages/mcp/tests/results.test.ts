import { expect, test } from "bun:test";

import type { JobReport, Totals } from "../src/jobs";
import { summaryText, toolResult } from "../src/results";

const totals: Totals = {
  images: 0,
  compressed: 0,
  unchanged: 0,
  skipped: 0,
  failed: 0,
  bytes_before: 0,
  bytes_after: 0,
  bytes_saved: 0,
  estimated_compressions: 0,
  compressions_this_month: null,
};

function report(extra: Partial<JobReport> = {}): JobReport {
  return {
    job_id: "ab12cd34",
    status: "done",
    results: [],
    skipped: [],
    failures: [],
    warnings: [],
    totals,
    next_after: 0,
    omitted: 0,
    ...extra,
  };
}

test("a running job's text says how to continue", () => {
  const text = summaryText(report({ status: "running", next_after: 7 }));
  expect(text).toContain("Still working: call tinify_status with job_id ab12cd34 and after 7.");
  expect(summaryText(report())).not.toContain("Still working");
});

test("the text of a 5,000-failure report stays under 4,000 characters", () => {
  const long = "x".repeat(600);
  const failures = Array.from({ length: 5000 }, (_, i) => ({
    n: i + 1,
    path: `/photos/${long}/${i}.png`,
    message: long,
  }));
  const big = report({
    failures,
    warnings: Array.from({ length: 21 }, () => long),
    skipped: [
      { n: 1, path: "/a", outputPath: "/a", reason: "would-replace-input" },
      { n: 2, path: "/b", outputPath: "/b", reason: "outside-named-paths" },
      { n: 3, path: "/c", outputPath: "/c", reason: "already-compressed" },
      { n: 4, path: "/d", outputPath: "/d", reason: "result-exists" },
    ],
    error: { code: "internal", message: long },
    totals: { ...totals, images: 5000, failed: 5000 },
  });
  const text = summaryText(big);
  expect(text.length).toBeLessThan(4000);
  expect(text).toContain("…and 4980 more");
});

test("isError only with an error", () => {
  expect(toolResult(report()).isError).toBeUndefined();
  const failed = toolResult(
    report({ status: "failed", error: { code: "no-images", message: "m" } }),
  );
  expect(failed.isError).toBe(true);
  expect(failed.structuredContent).toMatchObject({ job_id: "ab12cd34" });
  expect(summaryText(report({ error: { code: "no-images", message: "m" } }))).toContain(
    "no-images",
  );
});

test("the warning count adds the warnings the job dropped", () => {
  const warnings = [...Array.from({ length: 20 }, (_, i) => `w${i}`), "…and 5 more warnings"];
  expect(summaryText(report({ warnings }))).toContain("…and 22 more");
  expect(summaryText(report({ warnings: ["a", "b"] }))).not.toContain("more");
});

test("the would-replace-input text covers both causes", () => {
  const text = summaryText(
    report({ skipped: [{ n: 1, path: "/a", outputPath: "/a", reason: "would-replace-input" }] }),
  );
  expect(text).toContain("same name and format");
  expect(text).toContain("output_dir that leads back to it");
});
