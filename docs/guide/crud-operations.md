---
description: Create, update, and destroy records with RETURNING support, query projection, and ON CONFLICT upserts.
---

# CRUD Operations

BigAl repositories provide `create()`, `update()`, and `destroy()` methods.
`create()` and `update()` return affected records by default (using `RETURNING *`); `destroy()` does not.
All three accept `returnRecords` and `returnSelect` to shape what comes back.
Return only the columns you need, or skip the returned rows entirely, to reduce bytes over the wire and hydration cost.

## Create

### Single record

```ts
const product = await productRepository.create({
  name: 'Widget',
  priceCents: 999,
});
// product = { id: 42, name: 'Widget', priceCents: 999, createdAt: ... }
```

### Multiple records

```ts
const products = await productRepository.create([
  { name: 'Widget', priceCents: 999 },
  { name: 'Gadget', priceCents: 1499 },
]);
// products = [{ id: 42, ... }, { id: 43, ... }]
```

Passing an array builds a single multi-row `INSERT` statement, one round trip for the whole batch. Prefer this over calling
`create()` in a loop, which issues a separate `INSERT` (and round trip) per record:

```ts
// Correct - one INSERT statement for all rows
const products = await productRepository.create(items);

// Slower - a separate INSERT statement and round trip per item
const products = [];
for (const item of items) {
  products.push(await productRepository.create(item));
}
```

### Skip returning records

```ts
await productRepository.create({ name: 'Widget', priceCents: 999 }, { returnRecords: false });
```

### Query projection (returnSelect)

Return only specific columns. The primary key is always included.

```ts
const product = await productRepository.create({ name: 'Widget', priceCents: 999 }, { returnSelect: ['name'] });
// product = { id: 42, name: 'Widget' }
```

Pass an empty array to return only the primary key:

```ts
const product = await productRepository.create({ name: 'Widget', priceCents: 999 }, { returnSelect: [] });
// product = { id: 42 }
```

## onConflict (Upsert)

Handle constraint violations with PostgreSQL's `ON CONFLICT` clause.

### Ignore

```ts
const product = await productRepository.create(
  { name: 'Widget', sku: 'WDG-001' },
  {
    onConflict: {
      action: 'ignore',
      targets: ['sku'],
    },
  },
);
```

When records are returned (the default, or when `returnSelect` is set), conflicting rows are not overwritten. BigAl
retrieves the existing row with a no-op `DO UPDATE SET column = table.column` so PostgreSQL can return it through
`RETURNING`; if there is no conflict, the inserted row is returned. Pass `returnRecords: false` to keep
`ON CONFLICT ... DO NOTHING` and skip returning records.

The no-op statement does not assign `updateDate` or `version` columns, so BigAl-managed timestamps and versions stay
unchanged. Because it is still an `UPDATE`, PostgreSQL fires `UPDATE` triggers and checks row-level security `UPDATE`
policies for conflicting rows. A single multi-row insert whose rows conflict with each other fails with
`ON CONFLICT DO UPDATE command cannot affect row a second time`; remove duplicate rows from the input or pass
`returnRecords: false` if that can happen.

### Merge (DO UPDATE) - all columns

```ts
const product = await productRepository.create(
  { name: 'Widget', sku: 'WDG-001', priceCents: 999 },
  {
    onConflict: {
      action: 'merge',
      targets: ['sku'],
    },
  },
);
```

### Merge - specific columns

```ts
const product = await productRepository.create(
  { name: 'Widget', sku: 'WDG-001', priceCents: 999 },
  {
    onConflict: {
      action: 'merge',
      targets: ['sku'],
      merge: ['name', 'priceCents'],
    },
  },
);
```

## Update

`update()` takes a where clause object and a values object. Returns an array of affected records.

```ts
// Update a single record
const products = await productRepository.update({ id: 42 }, { name: 'Super Widget' });
// products = [{ id: 42, name: 'Super Widget', ... }]

// Update multiple records
const products = await productRepository.update({ id: [42, 43] }, { priceCents: 1299 });
// products = [{ id: 42, ... }, { id: 43, ... }]
```

> `update()` always returns an array, regardless of how many records were affected.

Without returning records:

```ts
await productRepository.update({ id: 42 }, { name: 'Super Widget' }, { returnRecords: false });
```

With query projection:

```ts
const products = await productRepository.update({ id: [42, 43] }, { priceCents: 1299 }, { returnSelect: ['id'] });
// products = [{ id: 42 }, { id: 43 }]
```

## Destroy

`destroy()` takes a where clause object. Unlike `create()` and `update()`, it does not return records by default.
It emits a plain `DELETE` with no `RETURNING` clause and resolves to `void`, which is the cheapest option.

```ts
// Delete a single record (resolves to void)
await productRepository.destroy({ id: 42 });

// Delete multiple records
await productRepository.destroy({ id: [42, 43] });
```

To get the deleted rows back, opt in with `returnRecords: true`:

```ts
const products = await productRepository.destroy({ id: [42, 43] }, { returnRecords: true });
// products = [{ id: 42, ... }, { id: 43, ... }]
```

With query projection (implies `returnRecords`):

```ts
const products = await productRepository.destroy({ id: [42, 43] }, { returnSelect: ['name'] });
// products = [{ id: 42, name: 'Widget' }, { id: 43, name: 'Gadget' }]
```

> The primary key is always included. Pass an empty array to return only the primary key.

## Pool overrides

Every write method accepts `pool`. This is useful when a helper receives an externally managed transaction connection or a BigAl `TransactionScope`:

```ts
await productRepository.create({ name: 'Widget', store: storeId }, { pool: connection });

const products = await productRepository.update({ id: productIds }, { location: 'A-12' }, { pool: connection });

await productRepository.destroy({ id: obsoleteProductIds }, { pool: connection });
```

Pool-only options preserve each method's default return behavior: single and bulk creates return records, updates return an array, and destroys return `void`.
Combine `pool` with `returnSelect`, `returnRecords`, and `onConflict` as usual.

The override only routes the statement; it does not begin, commit, roll back, or release a transaction. See [Transactions](/guide/transactions).

## Query comments

Every write method accepts `comment`. The comment tags the statement so you can find it in `pg_stat_statements` or AWS Performance Insights:

```ts
await productRepository.update({ id: productIds }, { location: 'A-12' }, { comment: 'restockProducts' });
```

See [Query Comments](/guide/query-comments).
