import type { LaunchedChrome } from "chrome-launcher";
import type { BrowserLogger } from "./types.js";
import { formatElapsed } from "../oracle/format.js";
import { BrowserAutomationError } from "../oracle/errors.js";
import { delay } from "./utils.js";
import {
  cleanupStaleProfileState,
  findRunningChromeDebugTargetForProfile,
  readChromePid,
  readDevToolsPort,
  verifyChromeProfileIdentity,
  verifyDevToolsReachable,
  writeChromePid,
  writeDevToolsActivePort,
} from "./profileState.js";

export async function maybeReuseRunningChrome(
  userDataDir: string,
  logger: BrowserLogger,
  options: {
    waitForPortMs?: number;
    probe?: typeof verifyDevToolsReachable;
    chromePath?: string | null;
    expectedProfileDirectory?: string;
    findRunning?: typeof findRunningChromeDebugTargetForProfile;
  } = {},
): Promise<LaunchedChrome | null> {
  const waitForPortMs = Math.max(0, options.waitForPortMs ?? 0);
  let port = await readDevToolsPort(userDataDir);
  if (!port && waitForPortMs > 0) {
    const deadline = Date.now() + waitForPortMs;
    logger(`Waiting up to ${formatElapsed(waitForPortMs)} for shared Chrome to appear...`);
    while (!port && Date.now() < deadline) {
      await delay(250);
      port = await readDevToolsPort(userDataDir);
    }
  }
  let pid = await readChromePid(userDataDir);
  let discoveredPort = false;
  const discovered = await (options.findRunning ?? findRunningChromeDebugTargetForProfile)(
    userDataDir,
  );
  if (!port) {
    if (!discovered) {
      if (pid) {
        logger(
          `No reachable Chrome DevTools target found for ${userDataDir}; clearing stale profile state before launching new Chrome.`,
        );
        await cleanupStaleProfileState(userDataDir, logger, {
          lockRemovalMode: "if_oracle_pid_dead",
        });
      }
      return null;
    }
    port = discovered.port;
    pid = discovered.pid;
    discoveredPort = true;
  }

  const probe = await (options.probe ?? verifyDevToolsReachable)({ port });
  if (!probe.ok) {
    logger(
      `Chrome for ${userDataDir} on port ${port} is unreachable (${probe.error}); launching new Chrome.`,
    );
    // Safe cleanup: remove stale DevToolsActivePort; only remove lock files if this was an Oracle-owned pid that died.
    await cleanupStaleProfileState(userDataDir, logger, { lockRemovalMode: "if_oracle_pid_dead" });
    return null;
  }

  await assertReusableChromeProfileIdentity({
    userDataDir,
    expectedProfileDirectory: options.expectedProfileDirectory,
    pid,
    discovered,
  });

  if (discoveredPort) {
    await writeDevToolsActivePort(userDataDir, port);
    if (pid) await writeChromePid(userDataDir, pid);
  }

  if (options.chromePath) {
    logger(
      `[browser] Warning: reusing Chrome already running for ${userDataDir}` +
        ` (pid ${pid ?? "unknown"}, port ${port}); configured executable ${options.chromePath}` +
        " applies only to a new launch. The running executable has not been verified against it." +
        " To switch browsers, finish active runs and close this profile’s Chrome, or use a different --browser-manual-login-profile-dir.",
    );
  }
  logger(
    `Found running Chrome for ${userDataDir}; reusing (DevTools port ${port}${pid ? `, pid ${pid}` : ""})`,
  );
  return {
    port,
    pid: pid ?? undefined,
    kill: async () => {},
    process: undefined,
  } as unknown as LaunchedChrome;
}

async function assertReusableChromeProfileIdentity({
  userDataDir,
  expectedProfileDirectory,
  pid,
  discovered,
}: {
  userDataDir: string;
  expectedProfileDirectory?: string;
  pid: number | null;
  discovered: Awaited<ReturnType<typeof findRunningChromeDebugTargetForProfile>>;
}): Promise<void> {
  if (!expectedProfileDirectory) return;
  const identity = await verifyChromeProfileIdentity({
    userDataDir,
    expectedProfileDirectory,
    pid,
    discovered,
  });
  if (identity.ok) return;
  throw new BrowserAutomationError(
    `Running Chrome for ${userDataDir} has unverified profile identity (${identity.reason}); expected ${expectedProfileDirectory}. Close that Oracle Chrome after active reviews finish, then retry.`,
    { stage: "profile-identity" },
  );
}
