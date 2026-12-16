import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws on import outside a React Server Component, and the
// module under test starts with it.
vi.mock("server-only", () => ({}));

/** What the fake database answers, per table, for the next read. */
type Answer = { data: unknown; error: unknown };
const OK = (data: unknown): Answer => ({ data, error: null });
const DOWN: Answer = { data: null, error: { message: "connection refused" } };
let answers: { categories: Answer; products: Answer; product: Answer };

function fakeClient() {
	return {
		from(table: "categories" | "products") {
			const chain = {
				select: () => chain,
				eq: () => chain,
				order: async () => answers[table],
				maybeSingle: async () => answers.product,
			};
			return chain;
		},
	};
}

vi.mock("./supabase/env", () => ({ hasSupabaseConfig: () => true }));
vi.mock("./supabase/public", () => ({ createPublicClient: () => fakeClient() }));
// Rows go in already shaped, so the test is about what each read does with a
// failure and not about the mappers, which have their own coverage.
vi.mock("./mappers", async (original) => ({
	...(await original<typeof import("./mappers")>()),
	toCategory: (row: unknown) => row,
	toProduct: (row: unknown) => row,
}));

const { getCatalogue, getCategoryBySlug, getProductBySlug, readCatalogue, readCategories } =
	await import("./queries");

const CAKES = { id: "c1", name: "Cakes", slug: "cakes", sortOrder: 1 };
const LAPIS = { id: "p1", slug: "lapis", name: "Lapis", categoryId: "c1" };

let logged: unknown[][];
beforeEach(() => {
	answers = { categories: OK([CAKES]), products: OK([LAPIS]), product: OK(LAPIS) };
	logged = [];
	vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
});
afterEach(() => vi.restoreAllMocks());

// A null here sends the product page to notFound(), and an ISR page caches its
// 404 for the hour. So null has to mean "no such product" and nothing else.
describe("getProductBySlug", () => {
	it("returns the product", async () => {
		expect(await getProductBySlug("lapis")).toEqual(LAPIS);
	});

	it("returns null when there is no such product", async () => {
		answers.product = OK(null);
		expect(await getProductBySlug("nope")).toBeNull();
	});

	it("throws when the read fails rather than calling it missing", async () => {
		answers.product = DOWN;
		await expect(getProductBySlug("lapis")).rejects.toThrow("could not read a product");
	});
});

describe("the shop pages' reads", () => {
	it("groups products under their category", async () => {
		const catalogue = await readCatalogue();
		expect(catalogue.map((c) => [c.slug, c.products.map((p) => p.slug)])).toEqual([
			["cakes", ["lapis"]],
		]);
	});

	it.each(["categories", "products"] as const)(
		"readCatalogue throws when the %s read fails",
		async (table) => {
			answers[table] = DOWN;
			await expect(readCatalogue()).rejects.toThrow(`could not read ${table}`);
		},
	);

	it("readCategories throws when the read fails", async () => {
		answers.categories = DOWN;
		await expect(readCategories()).rejects.toThrow("could not read categories");
	});

	it("getCategoryBySlug finds a category, and null only when there is none", async () => {
		expect((await getCategoryBySlug("cakes"))?.name).toBe("Cakes");
		expect(await getCategoryBySlug("nope")).toBeNull();
	});

	it("getCategoryBySlug throws when the read fails rather than calling it missing", async () => {
		answers.products = DOWN;
		await expect(getCategoryBySlug("cakes")).rejects.toThrow("could not read products");
	});
});

// Kept for the callers that are better off carrying on: the admin's purge list
// and the build's list of pages to prerender.
describe("getCatalogue", () => {
	it("still answers an empty shop on a failed read, and logs it", async () => {
		answers.products = DOWN;
		expect(await getCatalogue()).toEqual([]);
		expect(String(logged[0]?.[0])).toContain("could not read products");
	});
});
