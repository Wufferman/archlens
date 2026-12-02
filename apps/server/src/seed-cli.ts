// Adds the demo "Webshop" landscape to the configured database: `pnpm seed`
import 'dotenv/config';
import { createServices } from '@archlens/core';
import { connectWithRetry, prepareDatabase, resolveAutoDriver } from '@archlens/storage/node';
import { loadServerConfig } from './config';

const config = loadServerConfig(process.env);
if (config.db.auto) config.db = { ...config.db, ...(await resolveAutoDriver(config.db.auto)) };
const repo = await connectWithRetry(config.db);
await prepareDatabase(repo, { autoMigrate: true, backupDir: config.backupDir, log: console.log });
const { data } = await createServices(repo).landscapes.seedDemo();
console.log(`Seeded "${data.name}" (${data.id}) into ${repo.driver}`);
await repo.close();
