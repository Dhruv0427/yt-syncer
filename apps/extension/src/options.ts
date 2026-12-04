import { extensionUiStatusSchema } from "@yt-syncer/shared";

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Extension options page is missing ${selector}.`);
  return element;
}

const statusNode = requireElement<HTMLElement>("#connection-status");
const messageNode = requireElement<HTMLElement>("#connection-message");
const extensionIdNode = requireElement<HTMLElement>("#extension-id");
const tabsNode = requireElement<HTMLElement>("#tab-count");
const connectButton = requireElement<HTMLButtonElement>("#connect");
const disconnectButton = requireElement<HTMLButtonElement>("#disconnect");

extensionIdNode.textContent = chrome.runtime.id;

function renderStatus(input: unknown): void {
  const parsed = extensionUiStatusSchema.safeParse(input);
  if (!parsed.success) return;
  const status = parsed.data;
  const labels: Record<typeof status.state, string> = {
    starting: "Starting",
    connecting: "Connecting",
    connected: "Connected",
    offline: "Offline",
    unauthorized: "Host authorization required",
    revoked: "Revoked",
  };
  statusNode.textContent = labels[status.state];
  statusNode.dataset.state = status.state;
  messageNode.textContent = status.message ?? (
    status.state === "connected"
      ? "The extension is authenticated with the local YT Syncer server."
      : status.state === "unauthorized"
        ? "Add this extension ID to EXTENSION_ID in the server .env file, then restart the server."
        : status.state === "revoked"
          ? "Run the host authorization PowerShell command, then reconnect."
          : "The extension connects to the server at 127.0.0.1:3000."
  );
  tabsNode.textContent = String(status.tabCount ?? 0);
  disconnectButton.disabled = status.state !== "connected";
}

async function sendAction(type: "OPTIONS_CONNECT" | "OPTIONS_DISCONNECT"): Promise<void> {
  connectButton.disabled = true;
  disconnectButton.disabled = true;
  messageNode.textContent = type === "OPTIONS_CONNECT" ? "Connecting to the local server…" : "Revoking the extension session…";
  try {
    const response = await chrome.runtime.sendMessage({ type });
    if (response?.ok === false && response.message) messageNode.textContent = response.message;
  } catch {
    messageNode.textContent = "The extension background worker is unavailable. Reload the extension and retry.";
  } finally {
    connectButton.disabled = false;
    renderStatus({
      type: "YT_SYNCER_STATUS",
      state: "starting",
      extensionId: chrome.runtime.id,
      tabCount: 0,
    });
    void chrome.runtime.sendMessage({ type: "OPTIONS_GET_STATUS" }).then(renderStatus).catch(() => undefined);
  }
}

connectButton.addEventListener("click", () => void sendAction("OPTIONS_CONNECT"));
disconnectButton.addEventListener("click", () => void sendAction("OPTIONS_DISCONNECT"));
chrome.runtime.onMessage.addListener((message) => renderStatus(message));
void chrome.runtime.sendMessage({ type: "OPTIONS_GET_STATUS" }).then(renderStatus).catch(() => undefined);
