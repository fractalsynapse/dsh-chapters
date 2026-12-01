import test, { expect } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("clone completes without blocking the event loop", async ({}, testInfo) => {
  // Unique destination per run/worker: a fixed shared path races between the
  // three browser projects and breaks re-runs on leftovers (git exit 128).
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), `pip-clone-probe-${testInfo.workerIndex}-`));
  fs.rmSync(dest, { recursive: true, force: true });

  let intervalBlockedMs = 0;
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    intervalBlockedMs = Math.max(intervalBlockedMs, now - last - 25);
    last = now;
  }, 25);

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("git", ["clone", "--depth", "1", "https://github.com/pypa/pip.git", dest]);
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0 ? resolve() : reject(new Error(`git clone exited with ${code}`)),
      );
    });
  } finally {
    // Clean up this test's own mkdtemp directory only (resolved absolute path).
    fs.rmSync(dest, { recursive: true, force: true });
  }

  clearInterval(timer);
  expect(intervalBlockedMs, `event loop blocked ${intervalBlockedMs}ms`).toBeLessThan(100);
});
