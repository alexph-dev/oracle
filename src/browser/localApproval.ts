import { spawn, type ChildProcess } from "node:child_process";
import type { BrowserLogger } from "./types.js";

/** Borrow BH's scoped native approval only for the lifetime of a pending handshake. */
export function startLocalBrowserApproval(endpoint: string, logger: BrowserLogger): () => void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return () => {};
  }
  if (
    process.platform !== "darwin" ||
    url.protocol !== "ws:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/devtools\/browser(?:\/[a-zA-Z0-9-]+)?$/.test(url.pathname)
  ) {
    return () => {};
  }

  let stopped = false;
  let child: ChildProcess | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let probeTimeout: ReturnType<typeof setTimeout> | undefined;
  const terminate = (owned: ChildProcess | undefined) => {
    if (!owned?.pid) return;
    try {
      // The helper starts osascript; cancelling only Python leaves a late click alive.
      process.kill(-owned.pid, "SIGTERM");
    } catch {
      // Already-exited groups need no cleanup.
    }
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(probeTimeout);
    terminate(child);
    child = undefined;
  };
  const unavailable = () => {
    if (!stopped) {
      logger(
        "[browser] Local approval helper unavailable; manual browser approval remains available.",
      );
    }
    stop();
  };
  const probe = () => {
    if (stopped) return;
    let output = "";
    let owned: ChildProcess;
    try {
      // Explicit WS routing is required: BH must never choose its preferred browser here.
      owned = spawn("browser-harness", ["mac-approve"], {
        env: { ...process.env, BU_CDP_WS: endpoint, BU_CDP_URL: "" },
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      child = owned;
    } catch {
      unavailable();
      return;
    }
    owned.stdout?.on("data", (chunk) => {
      output = (output + String(chunk)).slice(-2_048);
    });
    owned.once("error", unavailable);
    probeTimeout = setTimeout(unavailable, 6_000);
    owned.once("close", (code) => {
      if (stopped || child !== owned) return;
      clearTimeout(probeTimeout);
      terminate(owned);
      child = undefined;
      const status = output.trim().split(":", 1)[0];
      if (code === 0 && status === "ready") {
        logger("[browser] Local remote-debugging sheet accepted by Browser Harness.");
      } else if (status !== "not-found") {
        unavailable();
        return;
      }
      timer = setTimeout(probe, 300);
    });
  };
  // Immediate successes/failures never need a native UI probe.
  timer = setTimeout(probe, 300);
  return stop;
}
