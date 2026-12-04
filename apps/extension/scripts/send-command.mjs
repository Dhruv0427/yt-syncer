import { randomUUID } from "node:crypto";
import { io } from "socket.io-client";

const sessionToken = process.env.YT_SYNCER_SESSION_TOKEN;
if (!sessionToken) {
  console.error("Set YT_SYNCER_SESSION_TOKEN to the paired mobile session token.");
  process.exit(1);
}

const [action, ...args] = process.argv.slice(2);
const payload = {};

if (action === "SEEK") {
  const seconds = Number(args[0]);
  if (args.length !== 1 || !Number.isFinite(seconds) || seconds < 0) {
    console.error("Usage: send-command.mjs SEEK <seconds>");
    process.exit(1);
  }
  payload.seconds = seconds;
} else if (action === "VOLUME") {
  const volume = Number(args[0]);
  if (args.length < 1 || args.length > 2 || !Number.isFinite(volume) || volume < 0 || volume > 1
    || (args[1] !== undefined && args[1] !== "true" && args[1] !== "false")) {
    console.error("Usage: send-command.mjs VOLUME <0..1> [muted:true|false]");
    process.exit(1);
  }
  payload.volume = volume;
  if (args[1] !== undefined) payload.muted = args[1] === "true";
} else if (!["PLAY", "PAUSE", "TOGGLE", "NEXT", "PREVIOUS", "GET_STATE"].includes(action) || args.length > 0) {
  console.error("Usage: send-command.mjs <PLAY|PAUSE|TOGGLE|NEXT|PREVIOUS|GET_STATE|SEEK|VOLUME> [value]");
  process.exit(1);
}

const serverUrl = process.env.YT_SYNCER_SERVER_URL ?? "http://127.0.0.1:3000";
const socket = io(serverUrl, {
  auth: { sessionToken },
  autoConnect: false,
  reconnection: false,
  timeout: 5000,
});
const command = {
  requestId: randomUUID(),
  action,
  payload,
  timestamp: Date.now(),
};

try {
  const result = await new Promise((resolve, reject) => {
    socket.once("connect_error", reject);
    socket.once("connect", () => {
      socket.timeout(20_000).emit("extension:send-command", command, (error, acknowledgement) => {
        if (error) reject(new Error("Timed out waiting for the playback command acknowledgement."));
        else resolve(acknowledgement);
      });
    });
    socket.connect();
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result?.success) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not send playback command.");
  process.exitCode = 1;
} finally {
  socket.close();
}
