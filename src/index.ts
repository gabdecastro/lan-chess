import { buildLanInfo } from "./network.js";
import { createLanChessServer } from "./server.js";

const requestedPort = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";

const app = createLanChessServer();
const boundPort = await app.start(requestedPort, host);
const lanInfo = await buildLanInfo(boundPort);

console.log("\n♟️  LAN Chess Server iniciado!");
console.log(`   Local:      http://localhost:${boundPort}`);
console.log(`   Rede Local: ${lanInfo.primaryUrl}`);
if (lanInfo.endpoints.length > 1) {
  for (const ep of lanInfo.endpoints.slice(1)) {
    console.log(`   Interface (${ep.interfaceName}): ${ep.url}`);
  }
}
console.log("\n   Compartilhe o endereço da Rede Local acima com quem estiver no mesmo Wi-Fi!\n");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await app.stop();
    process.exit(0);
  });
}
