/**
 * Prints a password hash for AUTH_USERS. Reads the password from stdin so it never ends up in
 * shell history or the process list:
 *
 *   docker compose exec -T server node dist/hash-password.js <<< 'correct horse battery staple'
 *   AUTH_USERS="alice@example.com:<printed hash>"
 */
import { hashPassword } from './auth/crypto';

const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
const password = Buffer.concat(chunks)
  .toString('utf8')
  .replace(/\r?\n$/, '');
if (password.length < 10) {
  console.error('Use a password of at least 10 characters.');
  process.exit(1);
}
console.log(await hashPassword(password));
