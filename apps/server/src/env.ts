/** Settings from a `.env` file in the current folder, when there is one. What is set already goes first. */
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
