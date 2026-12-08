import express, { Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
interface AccountRow {
  id: number;
  holder: string;
  balance: number;
}

export function createApp(db: DatabaseSync) {
  const app = express();
  app.use(express.json());

  app.post('/transfers', (req: Request, res: Response) => {
    const { fromAccountId, toAccountId, amount } = req.body;

    if (
      typeof fromAccountId !== 'number' ||
      typeof toAccountId !== 'number' ||
      typeof amount !== 'number' ||
      amount <= 0
    ) {
      res.status(400).json({ error: 'Dados da transferência inválidos.' });
      return;
    }

    db.exec('BEGIN');

    try {
      const origin = db
        .prepare('SELECT id, holder, balance FROM accounts WHERE id = ?')
        .get(fromAccountId) as unknown as AccountRow | undefined;

      if (!origin) {
        throw new Error('ORIGIN_NOT_FOUND');
      }

      if (origin.balance < amount) {
        throw new Error('INSUFFICIENT_FUNDS');
      }

      // 1ª escrita no banco: debita a conta de origem
      db.prepare('UPDATE accounts SET balance = balance - ? WHERE id = ?').run(
        amount,
        fromAccountId
      );

      // Verifica destino após o débito para testar atomicidade e rollback caso falhe
      const destination = db
        .prepare('SELECT id, holder, balance FROM accounts WHERE id = ?')
        .get(toAccountId) as unknown as AccountRow | undefined;

      if (!destination) {
        throw new Error('DESTINATION_NOT_FOUND');
      }

      // 2ª escrita no banco: credita a conta de destino
      db.prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?').run(
        amount,
        toAccountId
      );

      // 3ª escrita no banco: registra histórico da transferência
      const info = db
        .prepare(
          'INSERT INTO transfers (from_account_id, to_account_id, amount) VALUES (?, ?, ?)'
        )
        .run(fromAccountId, toAccountId, amount);

      db.exec('COMMIT');

      res.status(201).json({
        transferId: Number(info.lastInsertRowid),
        fromAccountId,
        toAccountId,
        amount,
        status: 'COMPLETED',
      });
    } catch (error) {
      db.exec('ROLLBACK');
      const message = error instanceof Error ? error.message : 'UNKNOWN_ERROR';

      if (message === 'ORIGIN_NOT_FOUND' || message === 'DESTINATION_NOT_FOUND') {
        res.status(404).json({ error: 'Conta de origem ou destino não encontrada.' });
        return;
      }

      if (message === 'INSUFFICIENT_FUNDS') {
        res.status(422).json({ error: 'Saldo insuficiente para realizar a transferência.' });
        return;
      }

      res.status(500).json({ error: 'Falha interna ao processar transação.' });
    }
  });

  return app;
}