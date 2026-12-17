import { z } from 'zod';
import { createApp } from './app.js';
import { createBankingClient } from './sync/bankingClient.js';

const env = z.object({
  BANKING_API_BASE_URL: z.httpUrl(),
  BANKING_API_KEY: z.string().trim().min(1),
  BANKING_TIMEOUT_MS: z.coerce.number().int().positive().max(2147483647).default(5000),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
}).parse(process.env);

const bank = createBankingClient({
  baseUrl: env.BANKING_API_BASE_URL,
  apiKey: env.BANKING_API_KEY,
  timeoutMs: env.BANKING_TIMEOUT_MS,
});

createApp(bank).listen(env.PORT, '127.0.0.1', () => {
  console.log(`Listening on http://127.0.0.1:${env.PORT}`);
});
