/**
 * Just enough of the supabase-js client to run the admin's own write code
 * against the real schema in PGlite.
 *
 * PostgREST is not something this harness has, so the query builder is
 * translated to SQL here, one call shape at a time: `select`, `insert` (with an
 * optional `select` for what comes back), `upsert` on the primary key, `delete`,
 * and the `eq`, `in` and `not ... in` filters. That is everything
 * lib/save-variants.ts and lib/sync-rows.ts call. Anything else throws, so code
 * that grows a new kind of call fails here loudly rather than being quietly
 * misread.
 *
 * Errors come back the way supabase-js returns them, as `{ data: null, error }`
 * with Postgres's own message, so a caller that looks for a constraint's name in
 * the message sees the name the database used.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { TestDb } from "./pg";

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { message: string } | null };

/** Only plain column names, so nothing a test passes can turn into SQL. */
function ident(name: string): string {
	if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`pg-supabase: unexpected column ${name}`);
	return `"${name}"`;
}

function columnList(columns: string): string {
	return columns
		.split(",")
		.map((column) => ident(column.trim()))
		.join(", ");
}

class Query implements PromiseLike<Result> {
	private op: "select" | "insert" | "upsert" | "delete" | null = null;
	private columns = "*";
	private returning: string | null = null;
	private rows: Row[] = [];
	private readonly filters: Array<(param: (value: unknown) => string) => string> = [];

	constructor(
		private readonly db: TestDb,
		private readonly table: string,
		private readonly statements: string[],
	) {
		ident(table);
	}

	select(columns: string): this {
		// After an insert, `select` asks for the new rows back.
		if (this.op === "insert") this.returning = columns;
		else if (this.op === null) {
			this.op = "select";
			this.columns = columns;
		} else throw new Error(`pg-supabase: select after ${this.op}`);
		return this;
	}

	insert(rows: Row | Row[]): this {
		this.op = "insert";
		this.rows = Array.isArray(rows) ? rows : [rows];
		return this;
	}

	upsert(rows: Row | Row[]): this {
		this.op = "upsert";
		this.rows = Array.isArray(rows) ? rows : [rows];
		return this;
	}

	delete(): this {
		this.op = "delete";
		return this;
	}

	eq(column: string, value: unknown): this {
		this.filters.push((param) => `${ident(column)} = ${param(value)}`);
		return this;
	}

	in(column: string, values: unknown[]): this {
		this.filters.push((param) => `${ident(column)} = any(${param(values)})`);
		return this;
	}

	/** Only the `not("id", "in", "(a,b)")` spelling sync-rows uses. */
	not(column: string, operator: string, list: string): this {
		if (operator !== "in" || !/^\(.*\)$/.test(list)) {
			throw new Error(`pg-supabase: unsupported not(${operator}, ${list})`);
		}
		const values = list.slice(1, -1).split(",");
		this.filters.push((param) => `${ident(column)} <> all(${param(values)})`);
		return this;
	}

	then<A = Result, B = never>(
		resolve?: ((value: Result) => A | PromiseLike<A>) | null,
		reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): PromiseLike<A | B> {
		return this.run().then(resolve, reject);
	}

	private async run(): Promise<Result> {
		const params: unknown[] = [];
		const param = (value: unknown) => {
			params.push(value);
			return `$${params.length}`;
		};
		const where = this.filters.length
			? ` where ${this.filters.map((filter) => filter(param)).join(" and ")}`
			: "";
		const table = ident(this.table);
		let sql: string;

		switch (this.op) {
			case "select":
				sql = `select ${this.columns === "*" ? "*" : columnList(this.columns)} from ${table}${where}`;
				break;
			case "delete":
				sql = `delete from ${table}${where}`;
				break;
			case "insert":
			case "upsert": {
				if (this.filters.length) throw new Error(`pg-supabase: filter on ${this.op}`);
				const columns = [...new Set(this.rows.flatMap((row) => Object.keys(row)))];
				const values = this.rows
					.map(
						(row) =>
							`(${columns.map((column) => (column in row ? param(row[column]) : "default")).join(", ")})`,
					)
					.join(", ");
				sql = `insert into ${table} (${columns.map(ident).join(", ")}) values ${values}`;
				if (this.op === "upsert") {
					const updates = columns
						.filter((column) => column !== "id")
						.map((column) => `${ident(column)} = excluded.${ident(column)}`);
					sql += ` on conflict ("id") do update set ${updates.join(", ")}`;
				}
				if (this.returning) sql += ` returning ${columnList(this.returning)}`;
				break;
			}
			default:
				throw new Error("pg-supabase: query with no operation");
		}

		this.statements.push(`${this.op} ${this.table}`);
		try {
			const result = await this.db.query(sql, params);
			const returnsRows = this.op === "select" || this.returning !== null;
			return { data: returnsRows ? result.rows : null, error: null };
		} catch (error) {
			return { data: null, error: { message: (error as Error).message } };
		}
	}
}

export interface PgSupabase {
	client: SupabaseClient<Database>;
	/** "insert product_variants", "delete product_options" and so on, in order. */
	statements: string[];
}

export function pgSupabase(db: TestDb): PgSupabase {
	const statements: string[] = [];
	const client = { from: (table: string) => new Query(db, table, statements) };
	return { client: client as unknown as SupabaseClient<Database>, statements };
}
