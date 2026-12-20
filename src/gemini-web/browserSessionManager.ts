import path from "node:path";
import os from "node:os";
import { mkdir } from "node:fs/promises";
import type { BrowserRunOptions, BrowserLogger, ChromeClient } from "../browser/types.js";
import {
  launchChrome,
  connectWithNewTab,
  connectToRemoteChrome,
  closeTab,
} from "../browser/chromeLifecycle.js";
import { resolveAttachRunningConnection } from "../browser/attachRunning.js";
import { resolveBrowserConfig } from "../browser/config.js";
import {
  readDevToolsPort,
  writeDevToolsActivePort,
  writeChromePid,
  cleanupStaleProfileState,
  verifyDevToolsReachable,
} from "../browser/profileState.js";

export interface GeminiBrowserSession {
  profileDir: string;
  port: number;
  host: string;
  client: ChromeClient;
  targetId?: string;
  close: (options?: { closeTarget?: boolean }) => Promise<void>;
}

export interface OpenGeminiBrowserSessionInput {
  browserConfig: BrowserRunOptions["config"];
  keepBrowserDefault: boolean;
  strictTab?: boolean;
  purpose: string;
  log?: BrowserLogger;
}

export async function openGeminiBrowserSession(
  input: OpenGeminiBrowserSessionInput,
): Promise<GeminiBrowserSession> {
  const { browserConfig, keepBrowserDefault, strictTab, purpose, log } = input;
  const resolvedConfig = resolveBrowserConfig({
    ...browserConfig,
    manualLogin: true,
    keepBrowser: browserConfig?.keepBrowser ?? keepBrowserDefault,
  });
  const profileDir =
    resolvedConfig.manualLoginProfileDir ?? path.join(os.homedir(), ".oracle", "browser-profile");
  const keepBrowser = Boolean(resolvedConfig.keepBrowser);

  if (resolvedConfig.attachRunning || resolvedConfig.remoteChrome) {
    const logger = log ?? (() => {});
    const endpoint = await resolveAttachRunningConnection(resolvedConfig, logger);
    const connection = await connectToRemoteChrome(
      endpoint.host,
      endpoint.port,
      logger,
      "about:blank",
      endpoint.browserWSEndpoint,
      {
        approvalWaitMs: resolvedConfig.approvalWaitMs,
        fallbackToDefault: false,
        background:
          (resolvedConfig.hideWindow || resolvedConfig.noFocus) && !resolvedConfig.headless,
      },
    );
    return {
      profileDir: endpoint.profileRoot ?? profileDir,
      port: endpoint.port,
      host: endpoint.host,
      client: connection.client,
      targetId: connection.targetId,
      close: (options) =>
        connection.close({ preserveTarget: !(options?.closeTarget ?? !keepBrowser) }),
    };
  }

  await mkdir(profileDir, { recursive: true });

  let port = await readDevToolsPort(profileDir);
  let launchedChrome: Awaited<ReturnType<typeof launchChrome>> | null = null;
  const stopLaunchedChrome = async () => {
    if (!launchedChrome) return;
    try {
      launchedChrome.kill();
    } catch {
      /* Chrome may already be closed. */
    }
    await cleanupStaleProfileState(profileDir, log, { lockRemovalMode: "never" }).catch(
      () => undefined,
    );
  };

  if (port) {
    const probe = await verifyDevToolsReachable({ port });
    if (!probe.ok) {
      log?.(`[gemini-web] Stale DevTools port ${port}; launching fresh Chrome for ${purpose}.`);
      await cleanupStaleProfileState(profileDir, log, { lockRemovalMode: "if_oracle_pid_dead" });
      port = null;
    }
  }

  if (!port) {
    log?.(`[gemini-web] Launching Chrome for ${purpose}.`);
    // Gemini still opens its tab through /json/new, which brings Chrome forward anyway; keep the
    // startup window so a failed tab open can still fall back to Chrome's default page.
    launchedChrome = await launchChrome(
      { ...resolvedConfig, noFocus: false },
      profileDir,
      log ?? (() => {}),
    );
    port = launchedChrome.port;
    await writeDevToolsActivePort(profileDir, port);
    if (launchedChrome.pid) {
      await writeChromePid(profileDir, launchedChrome.pid);
    }
  } else {
    log?.(`[gemini-web] Reusing Chrome on port ${port} for ${purpose}.`);
  }

  const connection = await connectWithNewTab(port, log ?? (() => {}), undefined, undefined, {
    background: (resolvedConfig.hideWindow || resolvedConfig.noFocus) && !resolvedConfig.headless,
    ...(strictTab && { fallbackToDefault: false }),
  }).catch(async (error) => {
    await stopLaunchedChrome();
    throw error;
  });
  const client = connection.client;
  const targetId = connection.targetId;

  const close: GeminiBrowserSession["close"] = async (options) => {
    const closeTarget = options?.closeTarget ?? !keepBrowser;
    const stopChrome = !keepBrowser && (closeTarget || !targetId);
    // A retained tab needs its Chrome process, but the CLI should still exit.
    if (!stopChrome) launchedChrome?.process?.unref();
    if (targetId && closeTarget) {
      await closeTab(port, targetId, log ?? (() => {})).catch(() => undefined);
    }
    try {
      await client.close();
    } catch {
      /* The tab may already be gone. */
    } finally {
      if (stopChrome) await stopLaunchedChrome();
    }
  };

  return {
    profileDir,
    port,
    host: "127.0.0.1",
    client,
    targetId: targetId ?? undefined,
    close,
  };
}
