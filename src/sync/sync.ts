import { AppError, invalidResponse } from '../shared/errors.js';
import type { Categories, DateRange, Snapshot, Transaction } from '../shared/types.js';

type Account = { id: string; type: 'checking' | 'savings' };

export interface BankingSource {
  range(): Promise<DateRange>;
  accounts(userId: string): Promise<readonly Account[]>;
  categories(): Promise<Categories>;
  transactions(accountId: string, range: DateRange): AsyncIterable<{ id: string; transaction: Transaction }>;
}

export async function sync(bank: BankingSource, userId: string, previous?: Snapshot) {
  const coverage = await bank.range();
  const accounts = await bank.accounts(userId);
  if (accounts.length === 0) {
    throw new AppError(422, 'NO_ACCOUNTS', 'No accounts are available to establish coverage.');
  }

  const categories = await bank.categories();
  // Use one side of transfers for savings, while retaining every leg for daily balances.
  const savingsSource = accounts.some(a => a.type === 'savings') ? 'savings' : 'checking';
  const transactions = new Map<string, Transaction>();
  let received = 0;
  let added = 0;
  for (const account of accounts) {
    for await (const { id, transaction } of bank.transactions(account.id, coverage)) {
      const group = categories.get(transaction.code);
      if (!group) throw invalidResponse();
      received++;
      if (transactions.has(id)) continue;

      // A replayed ID still belongs in the replacement snapshot.
      if (!previous?.transactions.has(id)) added++;
      if (group === 'savings' && account.type === savingsSource) {
        const savingsCents = account.type === 'checking' ? -transaction.cents : transaction.cents;
        transactions.set(id, { ...transaction, savingsCents });
      } else {
        transactions.set(id, transaction);
      }
    }
  }

  return {
    snapshot: { coverage, categories, transactions },
    summary: {
      user_id: userId, synced_accounts: accounts.length,
      new_transactions: added, duplicate_transactions: received - added,
      synced_from: coverage.from, synced_to: coverage.to,
    },
  };
}
