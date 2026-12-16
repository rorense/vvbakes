/**
 * The admin's variant save, run for real against the real schema.
 *
 * tests/admin-save.test.ts asks the same questions of a SQL transcription of
 * this code, and says so: reorder the calls in `saveVariants` and it goes on
 * passing. This file runs `saveVariants` itself, through tests/pg-supabase.ts,
 * signed in as the owner so the admin row-level policies decide what it may
 * write, exactly as they do on the live site.
 *
 * What it pins down is what the order of those calls is for: ids that survive a
 * save, links left alone when only a price changes, two combinations swapping
 * options without tripping the one-option-per-group key, cascades that take a
 * dropped group's options with it, a past order still pointing at its row, and
 * the two refusals that stop a bad submission wiping a product.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createOwner, createTestDb, type TestDb } from "./pg";
import { pgSupabase } from "./pg-supabase";

// `server-only` throws on import outside a React Server Component, and the
// module under test starts with it.
vi.mock("server-only", () => ({}));

const { saveVariants } = await import("@/lib/save-variants");

let db: TestDb;
let owner: string;

beforeAll(async () => {
	db = await createTestDb();
	owner = await createOwner(db);
	// A real project grants these to every signed-in user and leaves the rest to
	// row-level security; the harness grants only reads, so the admin policies
	// would never be reached without them.
	await db.exec(`
		grant insert, update, delete on product_option_groups, product_options,
			product_variants, product_variant_options to authenticated;
	`);
	await db.query("update availability_rules set is_open = true, capacity = 50");
	await db.query("delete from availability_overrides");
}, 120_000);

afterAll(async () => {
	await db?.close();
});

// --- what the form submits ---------------------------------------------------

interface OptionIn {
	id?: string;
	name: string;
}
interface GroupIn {
	id?: string;
	name: string;
	options: OptionIn[];
}
interface VariantIn {
	id?: string;
	name: string;
	price: number;
	options: number[];
}

/** Runs the real save as the owner. Returns its message, or null, and what it ran. */
async function save(
	productId: string,
	groups: GroupIn[],
	variants: VariantIn[],
	removal: { removeVariants?: boolean; removedVariants?: string[] } = {},
) {
	const { client, statements } = pgSupabase(db);
	const message = await db.as("authenticated", owner, () =>
		saveVariants(
			client,
			productId,
			groups.map((group) => ({
				id: group.id,
				name: group.name,
				options: group.options.map((option) => ({
					id: option.id,
					name: option.name,
					imagePath: null,
					allergens: [],
					isAvailable: true,
				})),
			})),
			variants.map((variant) => ({
				id: variant.id,
				name: variant.name,
				unitPriceCents: variant.price,
				imagePath: null,
				allergens: [],
				isAvailable: true,
				minPerOrder: null,
				options: variant.options,
			})),
			removal.removeVariants ?? false,
			removal.removedVariants ?? [],
		),
	);
	return { message, statements };
}

// --- what the database holds afterwards -------------------------------------

async function aProduct(slug: string): Promise<string> {
	const made = await db.query<{ id: string }>(
		`insert into products (name, slug, unit_price_cents, unit_label, variant_label, sort_order)
		 values ('Cake', $1, 4500, 'cake', 'Flavour', 80) returning id`,
		[slug],
	);
	return made.rows[0]!.id;
}

/** Every combination in order, with its price and its options by group order. */
async function combos(productId: string) {
	const result = await db.query<{ id: string; name: string; price: number; options: string }>(
		`select v.id, v.name, v.unit_price_cents as price,
			coalesce((select string_agg(o.name, ' | ' order by g.sort_order)
			 from product_variant_options vo
			 join product_options o on o.id = vo.option_id
			 join product_option_groups g on g.id = vo.group_id
			 where vo.variant_id = v.id), '') as options
		 from product_variants v where v.product_id = $1 order by v.sort_order`,
		[productId],
	);
	return result.rows;
}

/** The groups and their options as the form would send them back, ids and all. */
async function savedGroups(productId: string): Promise<GroupIn[]> {
	const groups = await db.query<{ id: string; name: string }>(
		"select id, name from product_option_groups where product_id = $1 order by sort_order",
		[productId],
	);
	const out: GroupIn[] = [];
	for (const group of groups.rows) {
		const options = await db.query<{ id: string; name: string }>(
			"select id, name from product_options where group_id = $1 order by sort_order",
			[group.id],
		);
		out.push({ ...group, options: options.rows });
	}
	return out;
}

/** Each link row's physical address: it changes when a row is rewritten. */
async function linkAddresses(productId: string): Promise<string[]> {
	const result = await db.query<{ at: string }>(
		`select vo.ctid::text || vo.variant_id || vo.group_id as at
		 from product_variant_options vo
		 join product_variants v on v.id = vo.variant_id
		 where v.product_id = $1 order by 1`,
		[productId],
	);
	return result.rows.map((row) => row.at);
}

async function dateIn(days: number): Promise<string> {
	const result = await db.query<{ d: string }>(
		`select to_char(
			((now() at time zone (select timezone from site_settings where id = 1))::date + $1::int),
			'YYYY-MM-DD') as d`,
		[days],
	);
	return result.rows[0]!.d;
}

async function order(productId: string, variantId: string) {
	const result = await db.query<{ id: string }>(
		`select * from place_order($1, $2, 'pickup', 'Test Customer', 'test@example.com',
			'021 555 0100', null, null, null, null, '{}', null)`,
		[JSON.stringify([{ product_id: productId, variant_id: variantId, qty: 1 }]), await dateIn(7)],
	);
	return result.rows[0]!.id;
}

// --- a cake in two sizes and two flavours -------------------------------------

const SIZE_FLAVOUR: GroupIn[] = [
	{ name: "Size", options: [{ name: "6 inch" }, { name: "8 inch" }] },
	{ name: "Flavour", options: [{ name: "Pandan" }, { name: "Chocolate" }] },
];
const FOUR: VariantIn[] = [
	{ name: "6 inch Pandan", price: 4500, options: [0, 0] },
	{ name: "6 inch Chocolate", price: 4800, options: [0, 1] },
	{ name: "8 inch Pandan", price: 6500, options: [1, 0] },
	{ name: "8 inch Chocolate", price: 6800, options: [1, 1] },
];

/** A product saved once with the four combinations, and the ids it got. */
async function aCake(slug: string) {
	const id = await aProduct(slug);
	const first = await save(id, SIZE_FLAVOUR, FOUR);
	expect(first.message).toBeNull();
	const groups = await savedGroups(id);
	const variants = (await combos(id)).map((row, index) => ({
		id: row.id,
		name: row.name,
		price: row.price,
		options: FOUR[index]!.options,
	}));
	return { id, groups, variants };
}

describe("saveVariants against the real schema", () => {
	it("writes the groups, their options and every combination's links on a first save", async () => {
		const { id } = await aCake("first-save");

		expect(await combos(id)).toMatchObject([
			{ name: "6 inch Pandan", price: 4500, options: "6 inch | Pandan" },
			{ name: "6 inch Chocolate", price: 4800, options: "6 inch | Chocolate" },
			{ name: "8 inch Pandan", price: 6500, options: "8 inch | Pandan" },
			{ name: "8 inch Chocolate", price: 6800, options: "8 inch | Chocolate" },
		]);
	});

	it("keeps every id on a second save, and a price change rewrites no link", async () => {
		const { id, groups, variants } = await aCake("reprice");
		const linksBefore = await linkAddresses(id);

		const repriced = variants.map((variant) => ({ ...variant, price: variant.price + 500 }));
		const { message, statements } = await save(id, groups, repriced);

		expect(message).toBeNull();
		expect(await savedGroups(id)).toEqual(groups);
		expect((await combos(id)).map((row) => [row.id, row.price])).toEqual(
			variants.map((variant) => [variant.id, variant.price + 500]),
		);
		expect(await linkAddresses(id)).toEqual(linksBefore);
		expect(statements.filter((s) => s.endsWith("product_variant_options"))).toEqual([
			"select product_variant_options",
		]);
	});

	// The one-option-per-group key would refuse the second half of a swap made
	// in place. Clearing a combination's links before writing them is what lets
	// this through, so it is also what fails if that order is ever turned round.
	it("lets two combinations swap options in one save", async () => {
		const { id, groups, variants } = await aCake("swap");

		const swapped = variants.map((variant, index) =>
			index === 0
				? { ...variant, options: [0, 1] }
				: index === 1
					? { ...variant, options: [0, 0] }
					: variant,
		);
		const { message } = await save(id, groups, swapped);

		expect(message).toBeNull();
		expect((await combos(id)).slice(0, 2)).toMatchObject([
			{ id: variants[0]!.id, options: "6 inch | Chocolate" },
			{ id: variants[1]!.id, options: "6 inch | Pandan" },
		]);
	});

	it("takes a dropped group's options and links with it, and keeps the combinations", async () => {
		const { id, groups, variants } = await aCake("drop-group");
		const sizeOptionIds = groups[0]!.options.map((option) => option.id!);

		const flavourOnly = [groups[1]!];
		const two = [
			{ ...variants[0]!, name: "Pandan", options: [0] },
			{ ...variants[1]!, name: "Chocolate", options: [1] },
		];
		const { message } = await save(id, flavourOnly, two, {
			removedVariants: [variants[2]!.id!, variants[3]!.id!],
		});

		expect(message).toBeNull();
		expect(await combos(id)).toMatchObject([
			{ id: variants[0]!.id, name: "Pandan", options: "Pandan" },
			{ id: variants[1]!.id, name: "Chocolate", options: "Chocolate" },
		]);
		const left = await db.query("select 1 from product_options where id = any($1)", [
			sizeOptionIds,
		]);
		expect(left.rows).toHaveLength(0);
	});

	// The form cannot send this: productSchema refuses a combination that skips
	// a group (lib/validation.test.ts). And dropping a whole group never needs
	// it either, because the cascade has already taken that group's links. So
	// this is the only way to reach the check in staleCombinations for a link
	// the submission no longer names. It keeps the links exactly what was sent,
	// whoever calls saveVariants.
	it("drops a link the submission no longer names, even from a group that stays", async () => {
		const { id, groups, variants } = await aCake("short");
		const linksBefore = await linkAddresses(id);

		const short = variants.map((variant, index) =>
			index === 0 ? { ...variant, options: [0] } : variant,
		);
		const { message } = await save(id, groups, short);

		expect(message).toBeNull();
		expect(await combos(id)).toMatchObject([
			{ id: variants[0]!.id, options: "6 inch" },
			{ id: variants[1]!.id, options: "6 inch | Chocolate" },
			{ id: variants[2]!.id, options: "8 inch | Pandan" },
			{ id: variants[3]!.id, options: "8 inch | Chocolate" },
		]);
		// Only the short one was rewritten.
		expect((await linkAddresses(id)).filter((at) => linksBefore.includes(at))).toHaveLength(6);
	});

	it("leaves a past order pointing at its combination, which can still be ordered", async () => {
		const { id, groups, variants } = await aCake("ordered");
		const orderId = await order(id, variants[2]!.id!);

		const { message } = await save(
			id,
			groups,
			variants.map((variant) => ({ ...variant, name: `${variant.name} cake` })),
		);
		expect(message).toBeNull();

		const item = await db.query<{ product_variant_id: string }>(
			"select product_variant_id from order_items where order_id = $1",
			[orderId],
		);
		expect(item.rows[0]!.product_variant_id).toBe(variants[2]!.id);
		await expect(order(id, variants[2]!.id!)).resolves.toBeTruthy();
	});

	it("says in her words when two options in one group share a name", async () => {
		const id = await aProduct("clash");
		const { message } = await save(
			id,
			[{ name: "Flavour", options: [{ name: "Pandan" }, { name: "Pandan" }] }],
			[{ name: "Pandan", price: 4500, options: [0] }],
		);

		expect(message).toBe(
			"Two options in one variant have the same name. Rename one and save again.",
		);
	});

	it("refuses an empty submission nobody asked for, and changes nothing", async () => {
		const { id } = await aCake("empty-unasked");
		const before = await combos(id);

		const { message, statements } = await save(id, [], []);

		// The guard names what would have gone before it says "every combination".
		expect(message).toMatch(/^Saving would have removed 6 inch Pandan, .* Nothing was changed\./);
		expect(await combos(id)).toEqual(before);
		expect(statements).toEqual(["select product_variants"]);
	});

	it("removes everything when the variants switch was turned off on purpose", async () => {
		const { id } = await aCake("empty-asked");

		const { message } = await save(id, [], [], { removeVariants: true });

		expect(message).toBeNull();
		expect(await combos(id)).toEqual([]);
		expect(await savedGroups(id)).toEqual([]);
	});
});
