/**
 * An order that lands and then cannot be read back sends no emails. That has to
 * leave a trace, because otherwise the owner and the customer each wait on the
 * other.
 */
import { expect, it, vi } from "vitest";

const inserted: Array<{ table: string; row: Record<string, unknown> }> = [];

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/supabase/env", () => ({ hasSupabaseConfig: () => true }));
vi.mock("@/lib/rate-limit", () => ({ recordAttempt: async () => true }));
vi.mock("@/lib/queries", () => ({ getSettings: async () => ({ timezone: "Pacific/Auckland" }) }));
vi.mock("@/lib/orders", () => ({
	clientIp: () => "127.0.0.1",
	hashIp: () => "hash",
	privateSettingsOrNone: async () => ({}),
}));
vi.mock("@/lib/supabase/admin", () => ({
	createAdminClient: () => ({
		rpc: async () => ({ data: [{ id: "o1", token: "tok", reference: "VV-1" }], error: null }),
		from: (table: string) => ({
			select: () => ({
				eq: () => ({
					single: async () => ({ data: null, error: { message: "connection refused" } }),
				}),
			}),
			insert: async (row: Record<string, unknown>) => {
				inserted.push({ table, row });
				return { error: null };
			},
		}),
	}),
}));

const { placeOrder } = await import("@/app/(site)/order/actions");

it("still takes the order, and records on it that the email never went", async () => {
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	const form = new FormData();
	form.set(
		"items",
		JSON.stringify([{ productId: "11111111-1111-4111-8111-111111111111", qty: 1 }]),
	);
	form.set("pickupDate", "2099-01-01");
	form.set("fulfilment", "pickup");
	form.set("customerName", "Sam Taylor");
	form.set("customerEmail", "sam@example.com");
	form.set("customerPhone", "021 000 0000");

	const state = await placeOrder({ result: null }, form);

	expect(state.result?.ok).toBe(true);
	expect(logged).toHaveBeenCalled();
	expect(inserted).toEqual([
		{
			table: "order_events",
			row: {
				order_id: "o1",
				type: "email_failed",
				data: {
					template: "order-received",
					to: "sam@example.com",
					error: "could not read the new order back",
				},
			},
		},
	]);
});
