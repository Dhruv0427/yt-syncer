import os from "node:os";
import net from "node:net";

function isPrivateIpv4(address: string): boolean {
  if (!net.isIPv4(address)) return false;
  const octets = address.split(".").map(Number);
  const [first, second] = octets;
  return first === 10
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168);
}

function interfacePriority(name: string): number {
  if (/wi-?fi|wlan|wireless/i.test(name)) return 0;
  if (/ethernet|eth/i.test(name)) return 1;
  return 2;
}

export function detectLanIpv4(): string | undefined {
  const interfaces = Object.entries(os.networkInterfaces())
    .sort(([nameA], [nameB]) => interfacePriority(nameA) - interfacePriority(nameB));

  for (const [, addresses] of interfaces) {
    for (const address of addresses ?? []) {
      if (!address.internal && address.family === "IPv4" && isPrivateIpv4(address.address)) {
        return address.address;
      }
    }
  }
  return undefined;
}
