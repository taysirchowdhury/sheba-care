import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { createAccountStore } from './auth.ts';
import { connectDatabase } from './database.ts';

async function askPassword() {
  if (!process.stdin.isTTY) throw new Error('Use an interactive terminal.');
  const quiet = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const input = createInterface({ input: process.stdin, output: quiet, terminal: true });
  process.stdout.write('Administrator password (at least 12 characters, hidden): ');
  try {
    return await input.question('');
  } finally {
    input.close();
    process.stdout.write('\n');
  }
}

async function run() {
  const email = process.argv[2];
  if (!email) throw new Error('Supply the administrator email.');
  const password = process.env.SHEBA_ADMIN_PASSWORD ?? await askPassword();
  const db = await connectDatabase();
  try {
    const accounts = await createAccountStore(db);
    await accounts.addAccount({ name: 'Administrator', email, password }, 'admin');
    console.log('Administrator account created.');
  } finally {
    await db.close();
  }
}

run().catch(() => {
  console.error('Could not create the administrator. Check the email, password length, database connection, and whether the email is already in use.');
  process.exitCode = 1;
});
