---
name: using-bigal
description: >-
  Type-safe PostgreSQL ORM guidance for BigAl. Use when importing BigAl,
  defining Entity models with decorators, writing WhereQuery filters,
  using Repository patterns, or deciding between BigAl and raw SQL.
  Covers model definition, fluent query building, joins, subqueries,
  pagination, JSONB querying, managed transactions, row locking, and common gotchas.
---

# Using BigAl

BigAl is a PostgreSQL-optimized, type-safe TypeScript ORM. It uses decorator-based models, a fluent builder pattern for queries, and the Repository pattern for CRUD operations.

## Quick Start

```ts
import { column, primaryColumn, table, Entity, initialize, Repository } from 'bigal';
import { Pool } from 'postgres-pool';

@table({ name: 'products' })
class Product extends Entity {
  @primaryColumn({ type: 'integer' })
  public id!: number;

  @column({ type: 'string', required: true })
  public name!: string;

  @column({ type: 'integer', required: true, name: 'price_cents' })
  public priceCents!: number;
}

const pool = new Pool('postgres://localhost/mydb');
const repos = initialize({ models: [Product], pool });
const productRepository = repos.Product as Repository<Product>;

const products = await productRepository
  .find()
  .where({ priceCents: { '>=': 1000 } })
  .sort('name asc')
  .limit(10);
```

## When to Use BigAl vs Raw SQL

**Use BigAl for:**

- Standard CRUD operations
- Simple to moderately complex WHERE clauses
- Joins on defined relationships
- Pagination, sorting, and counting
- Subqueries with aggregates
- DISTINCT ON queries
- Upserts with ON CONFLICT
- Managed multi-repository transactions
- Explicit `FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, and `FOR KEY SHARE` row locks

**Drop to raw SQL for:**

- CTEs (WITH clauses)
- Window functions beyond DISTINCT ON
- Complex recursive queries
- Table-level (`LOCK TABLE`), advisory, or joined-table row locks
- Database-specific features BigAl does not wrap

BigAl wraps your existing connection pool - `postgres-pool`, `pg`, or `@neondatabase/serverless`.
The pool is always accessible for raw queries, so you can eject to SQL at any point:

```ts
const { rows } = await pool.query('SELECT * FROM products WHERE tsv @@ plainto_tsquery(@term)', { term: 'search term' });
```

Use BigAl for the 90% of queries that fit its fluent API, and raw SQL for the rest.

### Raw SQL parameters

- **Named parameters only**: Pass values as `@name` tokens with an object of values - never positional `$1`/`$2` with an array
- **No interpolation**: Never build a query by concatenating or interpolating values into the SQL string
- **Positional-only clients**: `postgres-pool` converts `@name` tokens in `Pool.query` only. When the client lacks named-parameter support
  (a raw `PoolClient` from `pool.connect()`, or a plain `pg` / `@neondatabase/serverless` pool), still write the query with `@name` tokens and convert to positional at the call site

Positional parameters tie a query's meaning to argument order. Reorder a filter or insert one, and the query binds the wrong value
with no type error, and often no test failure until the data is wrong. Named tokens read at the site where they are used.

```ts
// Standard
const results = await pool.query<UserRow>(
  `SELECT id, email
    FROM users
    WHERE organization_id = @organizationId
      AND is_deleted = false
    LIMIT @limit`,
  { organizationId, limit },
);

// Non-Standard - positional parameters
const results = await pool.query<UserRow>('SELECT id, email FROM users WHERE organization_id = $1 AND is_deleted = false LIMIT $2', [organizationId, limit]);

// Non-Standard - interpolated values
const results = await pool.query<UserRow>(`SELECT id, email FROM users WHERE organization_id = '${organizationId}'`);
```

## SQL-to-BigAl Translation Table

### Basic queries

| SQL                                                   | BigAl                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------ |
| `SELECT * FROM products WHERE id = 1`                 | `productRepo.findOne().where({ id: 1 })`                     |
| `SELECT name FROM products WHERE id = 1`              | `productRepo.findOne({ select: ['name'] }).where({ id: 1 })` |
| `SELECT * FROM products WHERE name ILIKE '%widget%'`  | `productRepo.find().where({ name: { contains: 'widget' } })` |
| `SELECT * FROM products WHERE price >= 100`           | `productRepo.find().where({ price: { '>=': 100 } })`         |
| `SELECT * FROM products WHERE status IN ('a','b')`    | `productRepo.find().where({ status: ['a', 'b'] })`           |
| `SELECT * FROM products WHERE status <> 'x'`          | `productRepo.find().where({ status: { '!': 'x' } })`         |
| `SELECT * FROM products WHERE deleted_at IS NOT NULL` | `productRepo.find().where({ deletedAt: { '!': null } })`     |
| `SELECT * FROM products ORDER BY name LIMIT 10`       | `productRepo.find().where({}).sort('name asc').limit(10)`    |
| `SELECT COUNT(*) FROM products WHERE active = true`   | `productRepo.count().where({ active: true })`                |

### CRUD

| SQL                                                         | BigAl                                                     |
| ----------------------------------------------------------- | --------------------------------------------------------- |
| `INSERT INTO products (name) VALUES ('Widget') RETURNING *` | `productRepo.create({ name: 'Widget' })`                  |
| `UPDATE products SET name = 'X' WHERE id = 1 RETURNING *`   | `productRepo.update({ id: 1 }, { name: 'X' })`            |
| `DELETE FROM products WHERE id = 1`                         | `productRepo.destroy({ id: 1 })`                          |
| `DELETE FROM products WHERE id = 1 RETURNING *`             | `productRepo.destroy({ id: 1 }, { returnRecords: true })` |

### Subqueries, joins, and advanced

| SQL                                                                             | BigAl                                                                                   |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `WHERE store_id IN (SELECT id FROM stores WHERE active)`                        | `.where({ store: { in: subquery(storeRepo).select(['id']).where({ active: true }) } })` |
| `INNER JOIN stores ON products.store_id = stores.id WHERE stores.name = 'Acme'` | `.join('store').where({ store: { name: 'Acme' } })`                                     |
| `SELECT DISTINCT ON (store_id) * ... ORDER BY store_id, created_at DESC`        | `.distinctOn(['store']).sort('store').sort('createdAt desc')`                           |
| `ON CONFLICT (sku) DO NOTHING`                                                  | `{ onConflict: { action: 'ignore', targets: ['sku'] }, returnRecords: false }`          |
| `ON CONFLICT (sku) DO UPDATE SET name = EXCLUDED.name`                          | `{ onConflict: { action: 'merge', targets: ['sku'], merge: ['name'] } }`                |

## Transactions

Use `transaction()` when BigAl should acquire one connection and manage commit, rollback, and release:

```ts
import { transaction } from 'bigal';

const result = await transaction(
  {
    pool,
    repositories: { Product: productRepo, Store: storeRepo },
    lockTimeoutMs: 2_000,
    statementTimeoutMs: 5_000,
  },
  async ({ repositories }) => {
    const store = await repositories.Store.findOne().where({ id: storeId }).lock('noKeyUpdate');
    if (!store) throw new Error('Store not found');

    const productCount = await repositories.Product.count({ where: { store: store.id } });
    if (productCount >= capacity) throw new Error('Store capacity reached');

    return repositories.Product.create({ name: 'Widget', store: store.id });
  },
);
```

Options:

- `pool`: connect-capable `TransactionPool`.
- `repositories`: instances returned by `initialize()` whose write pool is `pool`.
  Subclasses and wrapper objects are rejected with a `TypeError`; pass the underlying repository, or give the wrapper `{ pool: transactionScope }` per operation.
- `isolationLevel`: `'readCommitted'`, `'repeatableRead'`, or `'serializable'`.
- `lockTimeoutMs`, `statementTimeoutMs`, and `idleInTransactionTimeoutMs`: integers from `0` to `2_147_483_647`, applied as transaction-local settings.
  `0` disables that timeout; an omitted option emits nothing.

The callback scope has typed `repositories` and a parameterized `query()` escape hatch, and any repository on the same write pool accepts it as `{ pool: transactionScope }`.
Reads, writes, population, and raw queries use the same client. Return or await every lazy query.
Related models and junctions must share the transaction's write pool; other-pool repositories are excluded from the scope, so populating them fails before their SQL runs.
Explicit population pool overrides must refer to the same managed scope, including on global repositories queried with `{ pool: transactionScope }`.
A database query failure causes rollback even when callback code catches it.
BigAl handles fatal client errors when the connection provides `on` and `removeListener`, then discards that connection.
Subsequent queries reject with the recorded database error, preserving any driver-provided SQLSTATE.
Keep an application pool-level error handler because drivers such as `postgres-pool` can also forward checked-out client errors to the pool.
Query/release-only adapters remain supported and must reject queries when their connection fails.

Scoped repositories are valid only inside the callback. A query started after the callback returns is rejected, and a callback that finishes with a query still in flight fails instead of committing.
Cleanup waits for in-flight queries before rollback and release, including when the callback throws.
An application timeout does not cancel them; use `lockTimeoutMs` or `statementTimeoutMs` to bound database waits.
`transaction()` cannot be nested on a scope, and BigAl provides no savepoints or automatic retry, so retry the whole call only when the full operation is idempotent.

For an externally managed transaction, initialize local repositories with the checked-out connection or use write/read `{ pool: connection }` overrides.
A pool override routes a query but does not manage the lifecycle.

### Locking reads

```ts
// `connection` is either the transactionScope passed to a transaction() callback
// or a client you checked out with pool.connect() and began yourself.
await productRepo.findOne({ pool: connection }).where({ id: productId }).lock('update', { wait: 'nowait' });

await jobRepo.find({
  pool: connection,
  where: { status: 'queued' },
  lock: { mode: 'update', wait: 'skipLocked' },
});
```

Lock modes are `'update'`, `'noKeyUpdate'`, `'share'`, and `'keyShare'`; wait behavior is omitted, `'nowait'`, or `'skipLocked'`.
Use `'share'` or `'keyShare'` when several transactions read a row that must not change or be deleted until they commit; they do not block each other.
For models with a `lock` column, shorthand `{ lock: value }` remains a column filter, including JSON values containing `mode`.
Use `.lock()` or an explicit `{ where: {}, lock: { mode: 'update' } }` options wrapper to request locking on those models. An undefined `lock` option is omitted.
A locking read runs on the write pool, or on the `pool` override you pass.
PostgreSQL releases the lock when the statement ends unless a transaction is open on that connection.
Lock through scoped repositories, repositories initialized with a transaction connection, or an explicit `{ pool: connection }` override.
Locks apply only to base-table rows, do not propagate to population queries, and cannot be combined with `distinctOn()` or `withCount()`.

A query locks only rows it finds, so lock an existing parent row when guarding creation of child rows. Every writer that participates in the invariant must take the same lock.
Keep transactions short and acquire resources in a stable order. Prefer constraints and conditional updates when they can express the invariant.

## Query Comments

Tag queries so you can find them in `pg_stat_statements` and AWS Performance Insights. Use these formats:

- Requests: `route=<METHOD> <route pattern>`, using the router's pattern, never the raw URL.
- Background work: `job=<job name>`.
- `.comment()`: a camelCase call-site name, such as `listStoreProducts`.

```ts
import { AsyncLocalStorage } from 'node:async_hooks';

const queryTag = new AsyncLocalStorage<() => string | undefined>(); // a function, so the route is read after routing
const repos = initialize({ models, pool, queryComment: () => queryTag.getStore()?.() });

// Express: register before routes
app.use((req, res, next) => {
  queryTag.run(() => (req.route ? `route=${req.method} ${req.baseUrl}${req.route.path}` : undefined), next);
});

// Fastify
fastify.addHook('onRequest', (request, reply, done) => {
  queryTag.run(() => (request.routeOptions.url ? `route=${request.method} ${request.routeOptions.url}` : undefined), done);
});

// Jobs and scripts
await queryTag.run(
  () => 'job=nightlyReindex',
  async () => reindexProducts(),
);

await productRepo.find().where({ store: storeId }).comment('listStoreProducts'); // also findOne() and count()
await productRepo.update({ id: 42 }, { name: 'Renamed' }, { comment: 'renameProduct' }); // also create() and destroy()
```

Comments follow the first keyword: `SELECT /* tag */ ...`. Populate queries inherit the per-query comment.

`.comment()` throws when its text contains `/*` or `*/`. BigAl inserts a space inside `/*` or `*/` in `queryComment` text instead, so wildcard routes such as `/files/*` are safe.

Do not pass `comment` inside `find()`/`findOne()`/`count()` arguments. BigAl treats unknown keys there as where criteria.

## Model Definition

### Decorators

Every model extends `Entity` and uses decorators:

```ts
import { column, primaryColumn, createDateColumn, updateDateColumn, versionColumn, table, Entity } from 'bigal';

@table({ name: 'products', schema: 'public' })
class Product extends Entity {
  @primaryColumn({ type: 'integer' })
  public id!: number;

  @column({ type: 'string', required: true })
  public name!: string;

  @column({ type: 'string' })
  public sku?: string;

  @column({ type: 'integer', required: true, name: 'price_cents' })
  public priceCents!: number;

  @column({ type: 'json' })
  public metadata?: Record<string, unknown>;

  @createDateColumn()
  public createdAt!: Date;

  @updateDateColumn()
  public updatedAt!: Date;

  @versionColumn()
  public version!: number;
}
```

### Column types

`'string'`, `'integer'`, `'float'`, `'boolean'`, `'date'`, `'datetime'`, `'json'`, `'string[]'`, `'integer[]'`, `'float[]'`, `'boolean[]'`, `'vector'`

Vector columns (pgvector) are declared with `@column({ type: 'vector', dimensions: n })` on a `number[]` property.
`dimensions` is informational - BigAl does not issue DDL.

### Relationships

**Many-to-one** - current entity holds the foreign key:

```ts
@column({ model: () => 'Store', name: 'store_id' })
public store!: number | Store;
```

**One-to-many** - inverse side (must be optional):

```ts
@column({ collection: () => 'Product', via: 'store' })
public products?: Product[];
```

**Many-to-many** - requires a join table Entity:

```ts
@column({
  collection: () => 'Category',
  through: () => 'ProductCategory',
  via: 'product',
})
public categories?: Category[];
```

Reference model names by string (`'Store'`, not `Store`) to avoid circular imports. Model names are case-insensitive.

### Readonly models (views)

```ts
@table({ name: 'product_summaries', readonly: true })
class ProductSummary extends Entity {
  /* ... */
}
```

`initialize()` returns a `ReadonlyRepository` which omits `create`, `update`, and `destroy`.

## Query Patterns

### Fluent builder

Chained methods build up one query object. Queries are `PromiseLike` - just `await` the chain.

```ts
// Find multiple
const products = await productRepo.find().where({ store: storeId }).sort('name asc').limit(10);

// Find one
const product = await productRepo.findOne().where({ id: 42 });

// Count
const count = await productRepo.count().where({ sku: { '!': null } });
```

### Where operators

```ts
// Comparison: <, <=, >, >=
.where({ price: { '>=': 100 } })

// Negation
.where({ status: { '!': 'discontinued' } })    // <> value
.where({ status: { '!': ['a', 'b'] } })        // NOT IN
.where({ deletedAt: { '!': null } })            // IS NOT NULL

// String matching (case-insensitive via ILIKE)
.where({ name: { contains: 'widget' } })        // %widget%
.where({ name: { startsWith: 'Pro' } })         // Pro%
.where({ name: { endsWith: 'ket' } })           // %ket
.where({ name: { like: 'W_dget%' } })           // raw ILIKE

// Array values (IN)
.where({ age: [22, 23, 24] })

// OR conditions
.where({ or: [{ firstName: 'Walter' }, { lastName: 'White' }] })

// Range (multiple operators on same field = AND)
.where({ createdAt: { '>=': startDate, '<': endDate } })
```

### JSONB querying

```ts
// Property equality
.where({ metadata: { theme: 'dark' } })

// Numeric comparison (auto-casts)
.where({ metadata: { retryCount: { '>=': 3 } } })

// Nested paths
.where({ metadata: { failure: { stage: 'transcription' } } })

// Containment
.where({ metadata: { contains: { type: 'recovery' } } })
```

### Pagination

```ts
// Manual
.skip(20).limit(10)

// Shorthand - page starts at 1
.paginate({ page: 2, limit: 25 })

// With total count (single query using COUNT(*) OVER())
const { results, totalCount } = await productRepo
  .find().where({}).sort('name').limit(10).skip(20).withCount();
```

### Populate (eager loading)

```ts
const product = await productRepo
  .findOne()
  .where({ id: 42 })
  .populate('store', { select: ['name'] });
// product.store is the full Store entity
```

`populate()` does not use a SQL `JOIN`.
After the main query resolves, it runs a separate query per relation (batched by id, in parallel) and nests the results, so `.join()` is not needed to populate.
Every primary row is returned whether or not the relation exists (an absent to-one is `undefined`, an empty to-many is `[]`).
`populate`'s `where`/`limit` constrain only the related rows, not the primary results.
Add `.join()` only when you need to filter or sort the primary results by a related table's columns.

Options: `select` (columns on related entities; primary key always included), `where` (filter related rows),
`sort` (order related rows), `skip`/`limit` (collections only), `pool` (pool override), and `through`
(`{ where?, sort? }` on the junction table, many-to-many only; item order follows the junction query, so use
`through.sort` to order many-to-many results).

```ts
const store = await storeRepo
  .findOne()
  .where({ id: storeId })
  .populate('products', {
    select: ['name', 'sku'],
    where: { status: 'available' },
    sort: 'name asc',
    limit: 10,
  });
```

Caveats when populating collections on `find()` (multiple primary rows): `limit`/`skip` apply to the combined
related-row query, not per primary row, and a populate `select` must include the relation's `via` property or
BigAl throws.

### Joins

Use `.join()`/`.leftJoin()` to constrain or sort the primary results by columns on a related table (or to join subquery aggregates), not to load related records.
To load related records, use `.populate()` (above), which does not require a join.

```ts
// Model join (INNER)
await productRepo
  .find()
  .join('store')
  .where({ store: { name: 'Acme' } });

// Left join
await productRepo
  .find()
  .leftJoin('store')
  .where({ store: { name: 'Acme' } });

// A joined filter takes the same operators as a base-table filter
await productRepo
  .find()
  .join('store')
  .where({ store: { name: { '!': ['Acme', 'Globex'] }, '!': { isActive: false } } });

// Subquery join with aggregates
const productCounts = subquery(productRepo)
  .select(['store', (sb) => sb.count().as('productCount')])
  .groupBy(['store']);

await storeRepo
  .find()
  .join(productCounts, 'stats', { on: { id: 'store' } })
  .sort('stats.productCount desc');
```

### DISTINCT ON

```ts
// Most recently created product per store
await productRepo.find().distinctOn(['store']).sort('store').sort('createdAt desc');
```

ORDER BY must start with the DISTINCT ON columns. Cannot combine with `withCount()`.

### Create

```ts
// Single record - returns the created record
const product = await productRepo.create({ name: 'Widget', priceCents: 999 });

// Multiple records
const products = await productRepo.create([
  { name: 'Widget', priceCents: 999 },
  { name: 'Gadget', priceCents: 1499 },
]);

// Upsert: ignore conflicts and return the existing row
await productRepo.create({ name: 'Widget', sku: 'WDG-001' }, { onConflict: { action: 'ignore', targets: ['sku'] } });

// Upsert: ignore conflicts without returning records (ON CONFLICT DO NOTHING)
await productRepo.create({ name: 'Widget', sku: 'WDG-001' }, { onConflict: { action: 'ignore', targets: ['sku'] }, returnRecords: false });

// Upsert: ON CONFLICT DO UPDATE specific columns
await productRepo.create({ name: 'Widget', sku: 'WDG-001', priceCents: 999 }, { onConflict: { action: 'merge', targets: ['sku'], merge: ['priceCents'] } });

// Skip returning records
await productRepo.create({ name: 'Widget', priceCents: 999 }, { returnRecords: false });

// Return only specific columns (primary key always included)
await productRepo.create({ name: 'Widget', priceCents: 999 }, { returnSelect: ['name'] });
```

### Update

By default `update()` runs `RETURNING *` and hydrates the full updated rows.
Shape what comes back to only what you need, or skip it entirely, to reduce bytes over the wire and hydration cost:

```ts
// Returns array of updated records (RETURNING *)
const products = await productRepo.update({ id: 42 }, { name: 'Super Widget' });

// Update multiple
const products = await productRepo.update({ id: [42, 43] }, { priceCents: 1299 });

// Return only specific columns (primary key always included) - smaller RETURNING clause, less to hydrate
const products = await productRepo.update({ id: 42 }, { name: 'Super Widget' }, { returnSelect: ['name'] });

// Skip returning records entirely (no RETURNING clause) - fastest when you do not need the rows back
await productRepo.update({ id: 42 }, { name: 'Super Widget' }, { returnRecords: false });
```

### Destroy

Unlike `create()`/`update()`, `destroy()` does not return records by default.
It emits a plain `DELETE` with no `RETURNING` clause, which is the cheapest option.
Opt in to the deleted rows only when you need them, and prefer `returnSelect` to bring back just the columns you use:

```ts
// Default: deletes and resolves to void (no RETURNING clause)
await productRepo.destroy({ id: 42 });

// Opt in to the deleted rows (RETURNING *)
const products = await productRepo.destroy({ id: 42 }, { returnRecords: true });

// Return only specific columns (primary key always included) - returnSelect implies returnRecords
const products = await productRepo.destroy({ id: 42 }, { returnSelect: ['name'] });
```

### Subqueries

```ts
import { subquery } from 'bigal';

// WHERE IN
const activeStores = subquery(storeRepo).select(['id']).where({ isActive: true });
await productRepo.find().where({ store: { in: activeStores } });

// WHERE EXISTS
const hasProducts = subquery(productRepo).where({ name: { like: 'Widget%' } });
await storeRepo.find().where({ exists: hasProducts });

// Scalar comparison
const avgPrice = subquery(productRepo).avg('price');
await productRepo.find().where({ price: { '>': avgPrice } });
```

### Vector distance queries

```ts
// In the model: @column({ type: 'vector', dimensions: 1536 }) public embedding?: number[];

// Sort by similarity - metric: 'cosine' (default, <=>), 'l2' (<->), 'l1' (<+>), 'innerProduct' (<#>)
const similar = await documentRepo
  .find()
  .sort({ embedding: { nearestTo: queryVector, metric: 'cosine' } })
  .limit(10);

// Filter by distance threshold
const nearby = await documentRepo
  .find()
  .where({ embedding: { nearestTo: queryVector, metric: 'cosine', distance: { '<': 0.5 } } })
  .sort({ embedding: { nearestTo: queryVector, metric: 'cosine' } })
  .limit(10);

// Writes serialize number[] to pgvector text format; reads parse it back to number[]
await documentRepo.create({ title: 'foo', embedding: [0.1, 0.2, 0.3] });
```

## Gotchas

### Collections must be optional

Collection properties (one-to-many, many-to-many) must use `?`, not `!`. They are only present after `.populate()`:

```ts
// Correct
@column({ collection: () => 'Product', via: 'store' })
public products?: Product[];

// Wrong - causes QueryResult type errors
@column({ collection: () => 'Product', via: 'store' })
public products!: Product[];
```

### NotEntity for JSON objects with id fields

If a JSON column contains objects with an `id` property, wrap the type with `NotEntity<T>` to prevent BigAl's type system from treating them as entities:

```ts
import type { NotEntity } from 'bigal';

interface IMyJsonType {
  id: string;
  foo: string;
}

@column({ type: 'json' })
public metadata?: NotEntity<IMyJsonType>;
```

### Query builders share state

Chained methods mutate the query's internal state and return the same instance. Build one chain per query
and use the return value - type-narrowing methods like `.select()` and `.populate()` change the result type
only through their return value:

```ts
// Correct - one chain per query
const results = await productRepo.find().where({ store: storeId }).sort('name asc').limit(10);

// Wrong - both "branches" are the same object; sorts accumulate and the
// second .where() replaces the first
const base = productRepo.find().where({ store: storeId });
const byName = base.sort('name asc');
const byDate = base.sort('createdAt desc').where({ status: 'active' });
```

### QueryResult narrows relationship types

`QueryResult<T>` automatically narrows `number | Store` to `number`. Use `QueryResult<T>` (not `T`) for derived types:

```ts
import type { QueryResult } from 'bigal';

// Correct: store is `number`
type ProductSummary = Pick<QueryResult<Product>, 'id' | 'name' | 'store'>;

// Wrong: store is `number | Store`
type ProductSummaryWrong = Pick<Product, 'id' | 'name' | 'store'>;
```

### Select only the columns you need

`find()`/`findOne()` select every column by default. Pass `select` to return only the columns you actually use.
This shrinks the SELECT list, reduces bytes transferred, and lowers hydration cost.
For wide rows, large JSON blobs, or vector/embedding columns it can be a large win, since the database only reads and ships those columns when you ask for them.
`populate()` and joined models accept the same `select` option:

```ts
// Selects every column
const product = await productRepo.findOne().where({ id: 42 });

// Selects only the primary key (always included) + name + priceCents
const product = await productRepo.findOne({ select: ['name', 'priceCents'] }).where({ id: 42 });

// Applies to lists, populated relations, and joins too
const products = await productRepo
  .find({ select: ['name'] })
  .where({ store: storeId })
  .populate('store', { select: ['name'] });
```

### Prefer count() over findOne() for existence checks

If you only need to know whether a match exists, use `count()` instead of `findOne()` - it performs better since it doesn't select or hydrate a row:

```ts
// Correct
const exists = (await productRepo.count().where({ sku: 'ABC123' })) > 0;

// Wasteful - findOne() selects and hydrates a full row just to check for existence
const exists = (await productRepo.findOne().where({ sku: 'ABC123' })) != null;
```

### Prefer an array to create() over looping

Passing an array to `create()` builds a single multi-row `INSERT` statement - one round trip for the whole batch. Calling `create()` in a loop issues a separate `INSERT` (and round trip) per record:

```ts
// Correct - one INSERT statement for all rows
const products = await productRepo.create(items);

// Slower - a separate INSERT statement and round trip per item
const products = [];
for (const item of items) {
  products.push(await productRepo.create(item));
}
```

### Debugging SQL

Set `DEBUG_BIGAL=true` to log all generated SQL and parameter values:

```sh
DEBUG_BIGAL=true node app.js
```

## Success Criteria

After applying this skill, verify:

- [ ] Models extend `Entity` and use `@table()`, `@primaryColumn()`, `@column()` decorators
- [ ] Queries use the fluent builder pattern (not raw SQL strings)
- [ ] Raw SQL binds values as `@name` tokens with an object of values (no `$1` arrays, no interpolated values)
- [ ] CRUD uses Repository methods: `create()`, `update()`, `destroy()`
- [ ] Query chains are awaited (not fire-and-forget)
- [ ] Each query is built as a single chain (builders are not branched into multiple queries)
- [ ] Collection properties are optional (`?`)
- [ ] JSON column types with `id` fields use `NotEntity<T>`
- [ ] Model names in decorators are strings (`'Store'`) to avoid circular imports
- [ ] `QueryResult<T>` is used for derived types involving relationships
- [ ] Queries return only needed data: `select` on `find()`/`findOne()`/`populate()`, and `returnSelect` / `returnRecords: false` on `create()`/`update()`/`destroy()` when the full row is not needed
- [ ] Locking reads (`.lock()` / `lock:`) run on a scoped repository, a connection-initialized repository, or a `pool` override inside an open transaction, and never with `distinctOn()` or `withCount()`
- [ ] Inside `transaction()` every query is awaited or returned, and no scoped repository or builder is used after the callback resolves

## Further Reading

- [Getting Started](https://bigalorm.dev/getting-started) - install, first model, first query
- [Models](https://bigalorm.dev/guide/models) - decorators, column options, relationships
- [Querying](https://bigalorm.dev/guide/querying) - operators, pagination, JSONB, DISTINCT ON
- [CRUD Operations](https://bigalorm.dev/guide/crud-operations) - create, update, destroy, upserts
- [Relationships](https://bigalorm.dev/guide/relationships) - many-to-one, one-to-many, many-to-many, QueryResult
- [Subqueries and Joins](https://bigalorm.dev/guide/subqueries-and-joins) - subquery builder, aggregates, GROUP BY
- [Views](https://bigalorm.dev/guide/views) - readonly models and ReadonlyRepository
- [Transactions](https://bigalorm.dev/guide/transactions) - managed transactions, row locks, isolation levels, timeouts
- [API Reference](https://bigalorm.dev/reference/api) - all exports and method signatures
- [Configuration](https://bigalorm.dev/reference/configuration) - pools, read replicas, multi-database
- [BigAl vs Raw SQL](https://bigalorm.dev/advanced/bigal-vs-raw-sql) - decision framework
- [Known Issues](https://bigalorm.dev/advanced/known-issues) - workarounds and debugging
