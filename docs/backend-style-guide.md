# Backend Style Guide

This guide defines the conventions for the TypeScript code in `backend/`. Existing
code may differ in places; new code should follow this guide, and refactors should
move touched code toward it.

## 1. Toolchain and structure

- Write strict TypeScript for Node.js and Express.
- Keep backend modules in `backend/`, not in a nested `src/` directory unless the
  layout is migrated intentionally.
- Use ES2022 features supported by the configured TypeScript target.
- Use NodeNext imports. Relative imports include the `.ts` extension:

  ```ts
  import type { Pool } from 'pg';
  import { authenticated, routeParam } from './routes.ts';
  ```

- Use `npm run build` for type-checking and compilation.
- Use `npm run dev` for local development with `tsx watch`.
- Use two-space indentation and keep semicolons.
- Use single quotes for TypeScript strings.
- Prefer trailing commas in multi-line arrays, objects, parameters, and calls.
- Let TypeScript infer a local variable when the initializer determines its type.
  Add explicit types at public boundaries, generic database queries, request
  shapes, and values whose types are otherwise unclear.

## 2. File organization

Keep responsibilities small and use the existing module names:

- `server.ts`: Express setup, middleware, route registration, and global error
  handling.
- `routes.ts`: authentication, shared route helpers, and core account/session
  routes.
- Feature modules such as `chores.ts`, `expenses.ts`, `notifications.ts`,
  `uploads.ts`, and `households.ts`: feature-specific exports and route
  registration.
- `db.ts`: PostgreSQL pool setup and database health checks.
- `firebaseAuth.ts`: Firebase token verification.
- `storage.ts`: S3/R2-compatible object storage and signed URLs.

At the top of a module:

1. imports;
2. module constants;
3. exported types and interfaces;
4. private types and helpers;
5. exported functions.

Put route registration near the bottom of a feature module, with `registerXRoutes`
as the exported entry point.

## 3. Naming

- Use `camelCase` for variables, parameters, functions, and object properties.
- Use `PascalCase` for interfaces, types, classes, and component-like abstractions.
- Use `UPPER_SNAKE_CASE` for module-level constants.
- Use descriptive names that include units where useful:
  `sizeBytes`, `retryAfterMs`, `SESSION_LIFETIME_DAYS`.
- Use route-oriented names for handlers and helpers:
  `registerChoreRoutes`, `listAccess`, `normalizeExpenseName`.
- Use the suffix `Error` for custom error types, and return or throw errors only
  through the established HTTP error pattern.
- Keep database response fields in camelCase using SQL column aliases, for
  example `"householdId"` and `"createdAt"`.

## 4. Imports

- Separate Node built-ins from third-party packages and local modules.
- Use `import type` for types that are erased at runtime.
- Prefer named exports for route helpers and utilities.
- Import from modules rather than duplicating helpers. Shared request and auth
  helpers belong in `routes.ts`; feature behavior belongs in the corresponding
  feature module.

Example:

```ts
import type { Express, Response } from 'express';
import type { Pool } from 'pg';

import { authenticated, routeParam, UUID_PATTERN } from './routes.ts';
```

## 5. Types and validation

The project enables `strict` mode. Do not weaken it or use `any`.

- Type public function parameters and return values.
- Use `unknown` at untrusted boundaries, then narrow values before use.
- Use `isRecord` or an equivalent type guard before reading request JSON fields.
- Check arrays before indexing. SQL row counts and route parameters must be
  guarded, as route parameters can be missing or arrays.
- Use a route parameter through `routeParam(request, 'name')`.
- Validate IDs before SQL lookups when the database or route contract has a
  known format.
- Trim required text values and reject empty or overlong strings.
- Return `null` for an explicitly absent optional value. Use `undefined` only
  for a field that was not supplied and where that distinction matters.
- Use discriminated unions or narrow custom exceptions for expected validation
  failures.

Avoid assertions that hide unvalidated data:

```ts
// Prefer:
if (!isRecord(body) || typeof body.title !== 'string') {
  response.status(400).json({ error: 'title is required.' });
  return;
}

// Avoid:
const body = request.body as { title: string };
```

## 6. Express routes

- Register feature routes in `registerXRoutes(app, pool)`.
- Wrap asynchronous route handlers with `authenticated(pool, ...)` for routes that
  require a bearer session.
- Read route parameters through `routeParam`.
- Return after sending a response; do not continue through an alternate branch.
- Authenticate and authorize before reading or mutating protected resources.
- Check household/conversation membership in the database for each protected
  operation rather than trusting only the request body.
- Preserve the established status code conventions:
  - `200`: successful read or update;
  - `201`: successful creation;
  - `204`: successful deletion or operation with no response body;
  - `400`: invalid or malformed input;
  - `401`: missing or invalid session;
  - `403`: authenticated but forbidden;
  - `404`: resource or conversation not found;
  - `409`: conflict with current resource state;
  - `500`: unexpected server failure.

Use a single JSON error envelope:

```ts
response.status(400).json({ error: 'Expense name is required.' });
```

Do not expose internal SQL, pool, file-storage, or stack details to clients.

## 7. Authentication and authorization

- Bearer tokens are accepted by `authenticated`, hashed by `tokenHash`, and never
  written to the database in plain text.
- Use `request.authUser.id` and `request.authUser.username` for identity-sensitive
  operations.
- Never accept an authenticated user's ID or username as the author/owner from
  the request body.
- Use `getConversationAccess` or a feature-specific access helper to distinguish
  `member`, `not_member`, and `not_found`.
- Keep Firebase verification in `firebaseAuth.ts`; do not decode identity tokens
  with ad hoc logic.
- Apply authorization consistently to both reads and writes.

## 8. PostgreSQL queries

- Use `Pool.query` with a typed result shape:

  ```ts
  const result = await pool.query<{ id: string; title: string }>(
    'SELECT id, title FROM chore_lists WHERE id = $1',
    [listId]
  );
  ```

- Always pass dynamic values through numbered PostgreSQL parameters (`$1`,
  `$2`, and so on). Never interpolate request or database values into SQL.
- Use SQL aliases to match API names: `household_id AS "householdId"`.
- Convert database types at the API boundary. PostgreSQL timestamps may arrive as
  `Date` objects or strings depending on the driver and query; normalize to the
  format documented by the endpoint.
- Use ISO strings for timestamps in JSON responses when consistency is important.
- Use transactions for multi-step writes that must succeed or fail together.
- In a transaction:
  - begin explicitly;
  - perform writes on the `PoolClient`;
  - `COMMIT` after all writes succeed;
  - `ROLLBACK` in `catch`;
  - `release()` in `finally`;
  - return or throw only after cleanup has completed.
- Retry only expected, narrowly identified conflicts such as unique violations.
  Preserve the original error for unexpected database failures.
- Put migration changes in `database/migrations/` and update database tests or
  seed data when the schema contract changes.

## 9. Error handling

- Use custom exceptions for expected HTTP/input errors.
- Use `unknown` in catches and inspect error fields through type guards.
- Use one global Express error handler for unexpected errors that escape route
  handlers.
- Return clear client-facing errors and log server diagnostics with context:

  ```ts
  console.error('Unable to create household expense.', error);
  response.status(500).json({ error: 'Unable to create household expense.' });
  ```

- Log external-service failures even when the operation intentionally continues
  in a degraded mode.
- For non-critical notifications or signed URLs, catch and isolate the failure.
  Do not let one optional failure prevent an unrelated primary response unless
  the API contract requires atomic behavior.
- `Promise.all` is appropriate when every task must succeed.
  `Promise.allSettled` is appropriate when independent tasks may fail separately
  and the remaining results should be returned.

Do not use empty catch blocks or intentionally turn unexpected errors into a
successful response.

## 10. Environment and external services

- Read environment variables through `process.env` in their owning module.
- Validate required configuration before use and throw a startup/configuration
  error with a useful name:

  ```ts
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be set.');
  }
  ```

- Keep secrets, credentials, and tokens out of source code and logs.
- Reuse external clients at module scope when they are safe and expensive to
  create, as with the S3 client.
- Sign or hash sensitive identifiers where required by the feature.
- Keep AWS/S3-specific behavior in `storage.ts` and push-notification behavior
  in `notifications.ts`.

## 11. Data and API shapes

- Use interfaces for stable public API response and database row shapes.
- Keep internal and external shapes separate when one contains storage keys,
  password hashes, session tokens, or other private fields.
- Convert `StoredAttachment` to its public shape before sending it to a client.
- Use booleans for true/false values and ISO strings or Unix milliseconds only
  by documented convention.
- Centralize constants for limits and durations:
  title lengths, item lengths, cooldowns, token lifetimes, and URL TTLs.
- Keep a limit in SQL and application validation aligned when both enforce it.

## 12. Comments and documentation

- Prefer clear names and straightforward code over comments.
- Comment only when context is not obvious, such as a database constraint,
  external-service checksum requirement, or retry behavior.
- Use JSDoc for exported public helpers and functions with non-obvious parameters
  or return values.
- Keep route comments short and synchronized with the implemented behavior.
- Update the README or relevant document when routes, environment variables,
  setup steps, or response contracts change.

## 13. Testing

- Add focused behavior tests under `tests/` for new API and database behavior.
- Test success, expected rejection, authorization, and invalid input for every
  new mutation.
- Test limits and normalization at their boundaries.
- Use existing test helpers rather than duplicating database setup or HTTP
  request logic.
- Run the smallest relevant test first, then the broader check:

  ```sh
  cd backend
  npm run build
  npm run db:check

  cd ..
  node --test tests/<focused-test>.test.mjs
  ```

- Database migrations should be covered by migration or SQL tests when they
  change constraints or returned data.

## 14. Review checklist

Before changing or reviewing backend code, confirm:

- [ ] Types are strict and all request input is validated.
- [ ] Dynamic SQL values are parameterized.
- [ ] Protected operations enforce authentication and membership.
- [ ] Status codes and `{ error: string }` responses are consistent.
- [ ] Transactions are balanced and released.
- [ ] Private IDs, hashes, tokens, and storage keys are not returned.
- [ ] Unexpected failures are logged and hidden from clients.
- [ ] Environment variables are documented and validated.
- [ ] Route changes update the README or API documentation.
- [ ] A focused test and the backend build cover the behavior.
