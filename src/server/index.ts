import { WasaSecretStore } from '../bridges/whatsapp/wasa.js';
import { BridgeOrchestrator } from '../orchestrator/bridge.js';
import { WhatsAppContactStore } from '../store/contacts.js';
import { initDatabase } from '../store/db.js';
import { ActivityLogStore } from '../store/logs.js';
import { MemoryStore } from '../store/memory.js';
import { ScheduleStore } from '../store/schedules.js';
import { SettingsStore } from '../store/settings.js';
import { CredentialVaultStore } from '../store/vault.js';
import { VoiceProfileStore } from '../store/voice-profiles.js';
import { buildServer } from './app.js';
import { loadEnv } from './env.js';

async function main() {
  const env = loadEnv();
  const db = await initDatabase(env.dataDir);
  const settings = new SettingsStore(db, env.appSecret);
  const logs = new ActivityLogStore(db);
  const contacts = new WhatsAppContactStore(db);
  const wasaSecrets = new WasaSecretStore(db);
  const vault = new CredentialVaultStore(db, env.appSecret);
  const memory = new MemoryStore(db);
  const voiceProfiles = new VoiceProfileStore(db, env.dataDir);
  const schedules = new ScheduleStore(db);
  const orchestrator = new BridgeOrchestrator(
    settings,
    logs,
    env.dataDir,
    contacts,
    wasaSecrets,
    memory,
    vault,
    voiceProfiles,
    undefined,
    schedules
  );
  const server = await buildServer({
    env,
    settings,
    logs,
    contacts,
    vault,
    memory,
    voiceProfiles,
    schedules,
    orchestrator
  });

  if (settings.autoSyncSandboxBridgeFromEnv()) {
    console.log(
      `[antigravity-zello-agent] Auto-paired sandbox bridge at ${settings.getAntigravity().endpoint}`
    );
  }

  orchestrator.start();

  await server.listen({ port: env.port, host: env.host });
  console.log(`[antigravity-zello-agent] Server listening on http://${env.host}:${env.port}`);
  console.log(`[antigravity-zello-agent] Data directory: ${env.dataDir}`);

  const shutdown = async () => {
    console.log('[antigravity-zello-agent] Shutting down...');
    orchestrator.stop();
    await server.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[antigravity-zello-agent] Fatal startup error:', err);
  process.exit(1);
});
