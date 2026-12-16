import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws on import outside a React Server Component, and the
// modules under test start with it.
vi.mock("server-only", () => ({}));

/** What the fake database answers to the next `site_settings_private` read. */
let answer: { data: unknown; error: unknown } = { data: null, error: null };

function fakeClient() {
	const chain = {
		from: () => chain,
		select: () => chain,
		eq: () => chain,
		maybeSingle: async () => answer,
	};
	return chain;
}

vi.mock("./supabase/env", () => ({ hasSupabaseConfig: () => true }));
vi.mock("./supabase/admin", () => ({ createAdminClient: () => fakeClient() }));
vi.mock("./supabase/server", () => ({ createClient: async () => fakeClient() }));

const { getPrivateSettings, privateSettingsOrNone } = await import("./orders");
const { adminPrivateSettings } = await import("./admin-queries");
const { NO_PRIVATE_SETTINGS } = await import("./mappers");

const ROW = {
	id: 1,
	bank_account_name: "V Bakes",
	bank_account_number: "12-3456-7890123-00",
	pickup_address: "1 Example Street",
	notification_email: "her@example.com",
};
const FILLED = {
	bankAccountName: "V Bakes",
	bankAccountNumber: "12-3456-7890123-00",
	pickupAddress: "1 Example Street",
	notificationEmail: "her@example.com",
};
const OUTAGE = { data: null, error: { message: "connection refused" } };

let logged: unknown[][] = [];
beforeEach(() => {
	logged = [];
	vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
});
afterEach(() => vi.restoreAllMocks());

// The admin read goes through the request's session and the public one through
// the service role, but they must agree on what a failure means.
describe.each([
	["getPrivateSettings", () => getPrivateSettings()],
	["adminPrivateSettings", () => adminPrivateSettings()],
])("%s", (_name, read) => {
	it("maps a filled-in row", async () => {
		answer = { data: ROW, error: null };
		expect(await read()).toEqual(FILLED);
	});

	it("answers blank for a shop that has no row", async () => {
		answer = { data: null, error: null };
		expect(await read()).toEqual(NO_PRIVATE_SETTINGS);
	});

	// The bug this replaced: an outage read as "nothing filled in", which skipped
	// the owner's new-order email and, on the settings page, would have saved
	// blanks over the real bank details.
	it("throws when the read fails rather than answering blank", async () => {
		answer = OUTAGE;
		await expect(read()).rejects.toThrow("could not read private settings");
	});
});

describe("privateSettingsOrNone", () => {
	it("passes a good read straight through, quietly", async () => {
		answer = { data: ROW, error: null };
		expect(await privateSettingsOrNone()).toEqual(FILLED);
		expect(logged).toEqual([]);
	});

	it("answers blank on a failed read, and says so in the logs", async () => {
		answer = OUTAGE;
		expect(await privateSettingsOrNone()).toEqual(NO_PRIVATE_SETTINGS);
		expect(logged).toHaveLength(1);
		expect(String(logged[0]?.[0])).toContain("could not read private settings");
	});
});
