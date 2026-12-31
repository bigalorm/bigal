import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'postgres-pool';

import { initialize, type Repository } from '../src/index.js';

import { OnConflictProduct } from './integrationModels/OnConflictProduct.js';
import { getOnConflictProductTable } from './integrationModels/onConflictTableNames.js';

const DATABASE_URL = process.env.BIGAL_TEST_DATABASE_URL;
const PRODUCT_TABLE = getOnConflictProductTable();

describe.skipIf(!DATABASE_URL)('returning rows for ignored conflicts against PostgreSQL', () => {
  let pool: Pool;
  let ProductRepository: Repository<OnConflictProduct>;

  beforeAll(async () => {
    if (!DATABASE_URL) {
      throw new Error('BIGAL_TEST_DATABASE_URL is required for PostgreSQL integration tests');
    }

    pool = new Pool({ connectionString: DATABASE_URL });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS "${PRODUCT_TABLE}" (
        "id" SERIAL PRIMARY KEY,
        "name" TEXT NOT NULL,
        "email" TEXT NOT NULL UNIQUE,
        "updated_at" TIMESTAMPTZ NOT NULL,
        "version" INTEGER NOT NULL
      )
    `);

    const repositories = initialize({ models: [OnConflictProduct], pool });
    ProductRepository = repositories.OnConflictProduct as Repository<OnConflictProduct>;
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE TABLE "${PRODUCT_TABLE}" RESTART IDENTITY`);
  });

  afterAll(async () => {
    await pool.query(`DROP TABLE IF EXISTS "${PRODUCT_TABLE}"`);
    await pool.end();
  });

  it('returns the inserted row when there is no conflict', async () => {
    const created = await ProductRepository.create({ name: 'Widget', email: 'widget@example.com' });

    expect(created).toMatchObject({ name: 'Widget', email: 'widget@example.com', version: 1 });
    expect(created.id).toStrictEqual(expect.any(Number));
    expect(created.updatedAt).toBeInstanceOf(Date);
  });

  it('returns the existing row unchanged when a conflict ignores the incoming values', async () => {
    const existing = await ProductRepository.create({ name: 'Original', email: 'shared@example.com' });

    const returned = await ProductRepository.create({ name: 'Incoming', email: 'shared@example.com' }, { onConflict: { action: 'ignore', targets: ['email'] } });

    expect(returned).toStrictEqual(existing);
    await expect(ProductRepository.findOne({ id: existing.id })).resolves.toStrictEqual(existing);
    await expect(ProductRepository.count()).resolves.toBe(1);
  });

  it('returns selected columns of the existing row when a conflict ignores the incoming values', async () => {
    const existing = await ProductRepository.create({ name: 'Original', email: 'selected@example.com' });

    const returned = await ProductRepository.create(
      { name: 'Incoming', email: 'selected@example.com' },
      {
        returnSelect: ['name', 'version'],
        onConflict: { action: 'ignore', targets: ['email'] },
      },
    );

    expect({ ...returned }).toStrictEqual({ id: existing.id, name: 'Original', version: 1 });
  });

  it('uses DO NOTHING and returns nothing when returnRecords is false', async () => {
    const existing = await ProductRepository.create({ name: 'Original', email: 'silent@example.com' });

    const returned = await ProductRepository.create(
      { name: 'Incoming', email: 'silent@example.com' },
      {
        returnRecords: false,
        onConflict: { action: 'ignore', targets: ['email'] },
      },
    );

    expect(returned).toBeUndefined();
    await expect(ProductRepository.findOne({ id: existing.id })).resolves.toStrictEqual(existing);
    await expect(ProductRepository.count()).resolves.toBe(1);
  });

  it('keeps skipping duplicate rows within one batch when returnRecords is false', async () => {
    const returned = await ProductRepository.create(
      [
        { name: 'First', email: 'duplicate@example.com' },
        { name: 'Second', email: 'duplicate@example.com' },
      ],
      {
        returnRecords: false,
        onConflict: { action: 'ignore', targets: ['email'] },
      },
    );

    expect(returned).toBeUndefined();
    await expect(ProductRepository.findOne({ email: 'duplicate@example.com' })).resolves.toMatchObject({ name: 'First' });
    await expect(ProductRepository.count()).resolves.toBe(1);
  });

  it('returns all inserted and existing rows for a multi-row ignore', async () => {
    const existing = await ProductRepository.create({ name: 'Original', email: 'first@example.com' });

    const returned = await ProductRepository.create(
      [
        { name: 'Incoming', email: 'first@example.com' },
        { name: 'Second', email: 'second@example.com' },
      ],
      { onConflict: { action: 'ignore', targets: ['email'] } },
    );

    expect(returned).toHaveLength(2);
    expect(returned).toContainEqual(existing);
    expect(returned).toContainEqual(expect.objectContaining({ name: 'Second', email: 'second@example.com', version: 1 }));
    await expect(ProductRepository.count()).resolves.toBe(2);
  });

  it('still updates matching rows when merging on conflict', async () => {
    const existing = await ProductRepository.create({ name: 'Original', email: 'merge@example.com' });

    const returned = await ProductRepository.create({ name: 'Merged', email: 'merge@example.com' }, { onConflict: { action: 'merge', targets: ['email'], merge: ['name'] } });

    expect(returned).toMatchObject({ id: existing.id, name: 'Merged', email: 'merge@example.com', version: 1 });
    await expect(ProductRepository.findOne({ id: existing.id })).resolves.toMatchObject({ name: 'Merged', version: 1 });
  });

  it('returns the same existing row to concurrent creates', async () => {
    const results = await Promise.all([
      ProductRepository.create({ name: 'First', email: 'race@example.com' }, { onConflict: { action: 'ignore', targets: ['email'] } }),
      ProductRepository.create({ name: 'Second', email: 'race@example.com' }, { onConflict: { action: 'ignore', targets: ['email'] } }),
    ]);

    expect(results[0]).toStrictEqual(results[1]);
    await expect(ProductRepository.findOne({ id: results[0].id })).resolves.toStrictEqual(results[0]);
    await expect(ProductRepository.count()).resolves.toBe(1);
  });
});
