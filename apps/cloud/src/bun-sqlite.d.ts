declare module 'bun:sqlite' {
    export class Database {
        constructor(path: string, options?: { readonly?: boolean });
        exec(sql: string): void;
        run(sql: string, params?: unknown[]): void;
        query(sql: string): {
            all(params?: unknown[]): unknown[];
            get(params?: unknown[]): unknown;
        };
        close(): void;
    }
}
