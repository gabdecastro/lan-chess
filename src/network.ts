import os from "node:os";
import QRCode from "qrcode";

export interface LanEndpoint {
  interfaceName: string;
  ip: string;
  url: string;
  isPrivateLan: boolean;
}

export interface LanInfoPayload {
  hostname: string;
  port: number;
  primaryUrl: string;
  inviteUrl: string;
  endpoints: LanEndpoint[];
  qrSvg: string;
}

function isPrivateIpv4(ip: string): boolean {
  if (ip.startsWith("192.168.") || ip.startsWith("10.")) {
    return true;
  }
  const match = /^172\.(\d+)\./.exec(ip);
  if (match) {
    const second = Number(match[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function discoverLanEndpoints(port: number): LanEndpoint[] {
  const interfaces = os.networkInterfaces();
  const endpoints: LanEndpoint[] = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      endpoints.push({
        interfaceName: name,
        ip: entry.address,
        url: `http://${entry.address}:${port}`,
        isPrivateLan: isPrivateIpv4(entry.address),
      });
    }
  }

  endpoints.sort((a, b) => {
    if (a.isPrivateLan !== b.isPrivateLan) {
      return a.isPrivateLan ? -1 : 1;
    }
    const preferredA = /^(en|eth|wlan|wi-fi)/i.test(a.interfaceName) ? 0 : 1;
    const preferredB = /^(en|eth|wlan|wi-fi)/i.test(b.interfaceName) ? 0 : 1;
    return preferredA - preferredB;
  });

  return endpoints;
}

export async function buildLanInfo(port: number, roomCode?: string): Promise<LanInfoPayload> {
  const endpoints = discoverLanEndpoints(port);
  const primaryUrl = endpoints[0]?.url ?? `http://localhost:${port}`;
  const cleanRoom = roomCode?.trim().replace(/^#/, "").toUpperCase();
  const inviteUrl =
    cleanRoom && /^[A-Z0-9]{2,12}$/.test(cleanRoom)
      ? `${primaryUrl}/?room=${cleanRoom}`
      : primaryUrl;

  const qrSvg = await QRCode.toString(inviteUrl, {
    type: "svg",
    margin: 1,
    width: 156,
    color: {
      dark: "#111827",
      light: "#ffffff",
    },
  });

  return {
    hostname: os.hostname(),
    port,
    primaryUrl,
    inviteUrl,
    endpoints,
    qrSvg,
  };
}
