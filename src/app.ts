import express from 'express';
import { AppError, errorHandler } from './shared/errors.js';
import { score } from './scoring/score.js';
import { scoringWindow } from './scoring/window.js';
import { sync, type BankingSource } from './sync/sync.js';
import type { Snapshot } from './shared/types.js';
import { isCalendarDate } from './utils/dates.js';

export function createApp(bank: BankingSource) {
  const app = express();
  const snapshots = new Map<string, Snapshot>();

  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.param('userId', (_req, _res, next, userId: string) => {
    if (!/^[A-Za-z0-9_-]+$/.test(userId)) {
      throw new AppError(400, 'INVALID_USER_ID', 'Use letters, digits, underscores or hyphens in user IDs.');
    }
    next();
  });

  app.post('/api/users/:userId/sync', async (req, res) => {
    const { userId } = req.params;
    const { snapshot, summary } = await sync(bank, userId, snapshots.get(userId));
    snapshots.set(userId, snapshot);
    res.json(summary);
  });

  app.get('/api/users/:userId/reliability', (req, res) => {
    const { userId } = req.params;
    const asOf = req.query.as_of;
    if (!isCalendarDate(asOf)) {
      throw new AppError(400, 'INVALID_AS_OF', 'Supply one valid as_of date in YYYY-MM-DD format.');
    }
    const snapshot = snapshots.get(userId);
    if (!snapshot) {
      throw new AppError(409, 'USER_NOT_SYNCED', 'No completed sync exists for this user.');
    }
    const window = scoringWindow(asOf);
    if (window.from < snapshot.coverage.from || window.to > snapshot.coverage.to) {
      throw new AppError(422, 'INSUFFICIENT_COVERAGE', 'The completed sync does not cover the scoring window.');
    }
    res.json({
      user_id: userId,
      ...score(snapshot, window),
    });
  });

  app.use(() => { throw new AppError(404, 'NOT_FOUND', 'Unknown endpoint.'); });
  app.use(errorHandler);
  return app;
}
