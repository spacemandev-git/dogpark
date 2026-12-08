/**
 * `@dogpark/stdb`: the index contracts (types), `connectRealtime`, and the SQL and row-selection
 * helpers. Browser- and NativeScript-safe; Bun-only code lives in `./service` and `./testing`.
 */

export type * from './rows.ts';
export type * from './contract.ts';
export type * from './service-index.ts';
export type * from './client.ts';
export { connectRealtime } from './realtime.ts';
export { VIEW_LIMIT_MAX, rowByKeySql, sqlString, sqlU32, usersSql, viewQuery, viewSql } from './sql.ts';
export { accessorName, selectRows, viewSelectors } from './view-filters.ts';
