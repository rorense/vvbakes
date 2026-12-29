/**
 * The reads whose answers fill a form that saves its whole contents back. If a
 * failed read came back empty here, pressing Save would delete the real rows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

let answer: { data: unknown; error: unknown };

function fakeClient() {
	const chain = {
		from: () => chain,
		select: () => chain,
		gte: () => chain,
		order: async () => answer,
		lte: async () => answer,
	};
	return chain;
}

vi.mock("./supabase/env", () => ({ hasSupabaseConfig: () => true }));
vi.mock("./supabase/public", () => ({ createPublicClient: () => fakeClient() }));
vi.mock("./supabase/server", () => ({ createClient: async () => fakeClient() }));

const { getFaqs, getReviews, readFaqs, readReviews } = await import("./queries");
const { adminOverrides, adminRules } = await import("./admin-queries");

beforeEach(() => {
	answer = { data: null, error: { message: "connection refused" } };
	vi.spyOn(console, "error").mockImplementation(() => {});
	return () => vi.restoreAllMocks();
});

describe.each([
	["readFaqs", () => readFaqs()],
	["readReviews", () => readReviews()],
	["adminRules", () => adminRules()],
	["adminOverrides", () => adminOverrides("2026-10-01", "2026-10-31")],
])("%s", (_name, read) => {
	it("throws when the read fails", async () => {
		await expect(read()).rejects.toThrow("could not read");
	});

	it("answers empty when there are no rows", async () => {
		answer = { data: [], error: null };
		expect(await read()).toEqual([]);
	});
});

it("the home page still carries on without its questions and reviews", async () => {
	expect(await getFaqs()).toEqual([]);
	expect(await getReviews()).toEqual([]);
});
