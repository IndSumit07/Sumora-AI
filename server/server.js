import "dotenv/config";
import { attachVoiceRelay } from "./src/services/voiceRelay.js";
import app, { ALLOWED_ORIGINS } from "./src/app.js";
import connectToMongoDB from "./src/configs/mongodb.config.js";
import { initPdfCluster, closePdfCluster } from "./src/services/pdfPool.service.js";
import { redis, closeRedis } from "./src/services/redis.service.js";

connectToMongoDB();

// Initialise Puppeteer cluster for PDF generation
initPdfCluster().catch((err) => {
  console.error("Failed to initialise PDF cluster:", err.message);
});

// Connect Redis
redis.connect().catch((err) => {
  console.error("Failed to connect Redis:", err.message);
});

const PORT = process.env.PORT || 3000;

const server = app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});

attachVoiceRelay(server, ALLOWED_ORIGINS);

// Graceful shutdown
process.on("SIGTERM", async () => {
  console.log("SIGTERM received, closing resources...");
  await Promise.all([closePdfCluster(), closeRedis()]);
  server.close(() => {
    console.log("Server closed.");
    process.exit(0);
  });
});

process.on("SIGINT", async () => {
  console.log("SIGINT received, closing resources...");
  await Promise.all([closePdfCluster(), closeRedis()]);
  server.close(() => {
    console.log("Server closed.");
    process.exit(0);
  });
});
