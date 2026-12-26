// Type declaration for the built-in node:sqlite module used in the project.
// The @types/node version pinned here predates stable node:sqlite types,
// so we declare the small surface the migration script actually uses.
declare module "node:sqlite" {
  export interface DatabaseSyncOptions {
    readOnly?: boolean;
    enableForeignKeyConstraints?: boolean;
    enableDoubleQuotedStringLiterals?: boolean;
  }

  export interface StatementSync {
    all(...params: unknown[]): Record<string, unknown>[];
    get(...params: unknown[]): Record<string, unknown> | undefined;
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    columns(): unknown[];
    setReturnArrays(value: boolean): this;
    setReadBigInts(value: boolean): this;
  }

  export class DatabaseSync {
    constructor(path: string, options?: DatabaseSyncOptions);
    prepare(sql: string): StatementSync;
    exec(sql: string): void;
    close(): void;
    isTransaction(): boolean;
    isOpen: boolean;
  }
}
