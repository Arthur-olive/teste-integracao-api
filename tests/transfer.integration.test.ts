import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/database';
import { createApp } from '../src/app';

const TEST_DB_PATH = path.resolve(process.cwd(), 'integration_test.db');

describe('Teste de Integração: API de Transferências + Banco SQLite Real', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    if (fs.existsSync(TEST_DB_PATH)) {
      fs.unlinkSync(TEST_DB_PATH);
    }
    db = createDatabase(TEST_DB_PATH);

    // Massa de dados inicial persistida no banco real
    const insertAccount = db.prepare('INSERT INTO accounts (id, holder, balance) VALUES (?, ?, ?)');
    insertAccount.run(1, 'Conta Origem - João', 1000.0);
    insertAccount.run(2, 'Conta Destino - Maria', 200.0);
  });

  afterEach(() => {
    db.close();
    if (fs.existsSync(TEST_DB_PATH)) {
      fs.unlinkSync(TEST_DB_PATH);
    }
  });

  it('Cenário Positivo: deve realizar transferência válida, retornar HTTP 201 e persistir saldos no banco', async () => {
    const app = createApp(db);

    const response = await request(app)
      .post('/transfers')
      .send({ fromAccountId: 1, toAccountId: 2, amount: 350.0 })
      .expect('Content-Type', /json/)
      .expect(201);

    expect(response.body).toMatchObject({
      fromAccountId: 1,
      toAccountId: 2,
      amount: 350.0,
      status: 'COMPLETED',
    });

    // Verificação direta no banco de dados real (Oráculo de persistência)
    const origin = db.prepare('SELECT balance FROM accounts WHERE id = 1').get() as unknown as { balance: number };
    const destination = db.prepare('SELECT balance FROM accounts WHERE id = 2').get() as unknown as { balance: number };
    const transfersCount = db.prepare('SELECT COUNT(*) as total FROM transfers').get() as unknown as { total: number };

    expect(origin.balance).toBe(650.0);
    expect(destination.balance).toBe(550.0);
    expect(transfersCount.total).toBe(1);
  });

  it('Cenário de Limite (Saldo Insuficiente): deve rejeitar com HTTP 422 e manter integridade dos saldos', async () => {
    const app = createApp(db);

    const response = await request(app)
      .post('/transfers')
      .send({ fromAccountId: 1, toAccountId: 2, amount: 1500.0 })
      .expect(422);

    expect(response.body.error).toBe('Saldo insuficiente para realizar a transferência.');

    // Garante que nenhuma alteração parcial foi gravada
    const origin = db.prepare('SELECT balance FROM accounts WHERE id = 1').get() as unknown as { balance: number };
    const destination = db.prepare('SELECT balance FROM accounts WHERE id = 2').get() as unknown as { balance: number };
    const transfersCount = db.prepare('SELECT COUNT(*) as total FROM transfers').get() as unknown as { total: number };

    expect(origin.balance).toBe(1000.0);
    expect(destination.balance).toBe(200.0);
    expect(transfersCount.total).toBe(0);
  });

  it('Cenário de Falha Transacional (Rollback): deve reverter débito se conta de destino não existir', async () => {
    const app = createApp(db);

    const response = await request(app)
      .post('/transfers')
      .send({ fromAccountId: 1, toAccountId: 999, amount: 400.0 })
      .expect(404);

    expect(response.body.error).toBe('Conta de origem ou destino não encontrada.');

    // Prova que o ROLLBACK desfez o débito executado antes da verificação do destino
    const origin = db.prepare('SELECT balance FROM accounts WHERE id = 1').get() as unknown as { balance: number };
    const transfersCount = db.prepare('SELECT COUNT(*) as total FROM transfers').get() as unknown as { total: number };

    expect(origin.balance).toBe(1000.0);
    expect(transfersCount.total).toBe(0);
  });
});