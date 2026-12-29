import "server-only";

import { cache } from "react";
import { countsFromRows } from "./availability";
import type { IsoDate } from "./dates";
import { OPEN_STATUSES } from "./order-status";
import {
	FEEDBACK_SELECT,
	NO_PRIVATE_SETTINGS,
	ORDER_SELECT,
	PRODUCT_SELECT,
	toCategory,
	toFeedbackOptOut,
	toFeedbackWithOrder,
	toOrder,
	toOrderEvent,
	toOverride,
	toPrivateSettings,
	toProduct,
	toRule,
	toSettings,
} from "./mappers";
import { createClient } from "./supabase/server";
import type {
	AvailabilityOverride,
	AvailabilityRule,
	Category,
	FeedbackOptOut,
	FeedbackWithOrder,
	Order,
	OrderEvent,
	OrderStatus,
	OrderSummary,
	PrivateSettings,
	Product,
	SiteSettings,
} from "./types";

/**
 * Reads for the admin.
 *
 * These use the request's own session, so row level security is still doing the
 * work: if the signed-in user is not in `admins`, every one of these comes back
 * empty rather than leaking. Callers should still have run `requireAdmin()` so
 * the page redirects instead of rendering blank.
 *
 * Almost everything here is wrapped in React's `cache`, so a page that reads the
 * same thing twice, typically once in `generateMetadata` and once in the page
 * itself, costs one round trip rather than two.
 *
 * `adminOrder` is deliberately *not* cached, and must not be. A server action
 * re-renders the page inside the same request, so a read taken before the write
 * would be served again afterwards and the owner would watch a confirmed order
 * still say "new". See the comment on it below.
 */

export const adminProducts = cache(async (): Promise<Product[]> => {
	const supabase = await createClient();
	const { data } = await supabase
		.from("products")
		.select(PRODUCT_SELECT)
		.order("sort_order", { ascending: true })
		.order("name", { ascending: true });
	return (data ?? []).map(toProduct);
});

export const adminProduct = cache(async (id: string): Promise<Product | null> => {
	const supabase = await createClient();
	const { data } = await supabase
		.from("products")
		.select(PRODUCT_SELECT)
		.eq("id", id)
		.maybeSingle();
	return data ? toProduct(data) : null;
});

export const adminCategories = cache(async (): Promise<Category[]> => {
	const supabase = await createClient();
	const { data } = await supabase
		.from("categories")
		.select("*")
		.order("sort_order", { ascending: true });
	return (data ?? []).map(toCategory);
});

/** How many products sit in each category, so deletes can be blocked. */
export const categoryProductCounts = cache(async (): Promise<Record<string, number>> => {
	const supabase = await createClient();
	const { data } = await supabase.from("products").select("category_id");
	const counts: Record<string, number> = {};
	for (const row of data ?? []) {
		if (row.category_id) counts[row.category_id] = (counts[row.category_id] ?? 0) + 1;
	}
	return counts;
});

/**
 * The public half of settings. Separate from the private half because three of
 * the five admin pages want only this, and reading bank details to render a
 * timezone footnote is a query for nothing.
 */
export const adminSettings = cache(async (): Promise<SiteSettings> => {
	const supabase = await createClient();
	const { data } = await supabase.from("site_settings").select("*").eq("id", 1).maybeSingle();

	if (!data) throw new Error("Site settings row is missing. Run supabase/seed.sql.");
	return toSettings(data);
});

/**
 * Bank details and the street address. Only the dashboard and settings need these.
 *
 * A failed read throws rather than coming back blank. The settings form is
 * filled from this and saves all four fields, so a blank answer to a database
 * hiccup, saved, would wipe the real bank details and the order notification
 * address. A missing row is still blank: that is a shop that has not set them.
 */
export const adminPrivateSettings = cache(async (): Promise<PrivateSettings> => {
	const supabase = await createClient();
	const { data, error } = await supabase
		.from("site_settings_private")
		.select("*")
		.eq("id", 1)
		.maybeSingle();

	if (error) throw new Error("[vvbakes] could not read private settings", { cause: error });
	return data ? toPrivateSettings(data) : NO_PRIVATE_SETTINGS;
});

/**
 * Throws on a failed read, as `adminOverrides` does. The calendar's forms are
 * filled from these, so a blank answer, saved, would close every day.
 */
export const adminRules = cache(async (): Promise<AvailabilityRule[]> => {
	const supabase = await createClient();
	const { data, error } = await supabase
		.from("availability_rules")
		.select("*")
		.order("weekday", { ascending: true });

	if (error) throw new Error("[vvbakes] could not read the usual week", { cause: error });
	return (data ?? []).map(toRule);
});

export const adminOverrides = cache(
	async (from: IsoDate, to: IsoDate): Promise<AvailabilityOverride[]> => {
		const supabase = await createClient();
		const { data, error } = await supabase
			.from("availability_overrides")
			.select("*")
			.gte("date", from)
			.lte("date", to);

		if (error) throw new Error("[vvbakes] could not read the calendar", { cause: error });
		return (data ?? []).map(toOverride);
	},
);

export const adminOrderCounts = cache(
	async (from: IsoDate, to: IsoDate): Promise<Record<IsoDate, number>> => {
		const supabase = await createClient();
		const { data } = await supabase.rpc("order_counts_between", { p_from: from, p_to: to });
		return countsFromRows(data ?? []);
	},
);

/**
 * One row of a list of orders: everything about the order except its lines,
 * plus how many of them there are.
 *
 * Both listings select `order_items (id)` rather than the whole line, because a
 * list says "3 items" and never what they are, so the rows exist only to be
 * counted. That narrower select is what the cast is paying for: the generated
 * row type describes the full join and this deliberately is not it.
 */
function toOrderSummary(row: { order_items?: Array<{ id: string }> | null }): OrderSummary {
	const { order_items, ...rest } = row;
	const { items: _items, ...summary } = toOrder(rest as never);
	return { ...summary, itemCount: order_items?.length ?? 0 };
}

export interface OrderFilters {
	status?: OrderStatus | "all" | "open";
	date?: IsoDate;
	search?: string;
	/** "newest" (the default) by when it was placed; "pickup" soonest collection first. */
	sort?: "newest" | "pickup";
	/** Zero-based. Out-of-range pages come back empty rather than throwing. */
	page?: number;
}

/** How many orders one page of the list holds. */
export const ORDERS_PER_PAGE = 50;

export interface OrderPage {
	orders: OrderSummary[];
	/** Whether another page exists after this one. */
	hasMore: boolean;
}

/**
 * Not cached: the filters arrive as a fresh object literal every render, which
 * `cache` compares by identity, so it would never hit anyway.
 *
 * Paged rather than capped. The old fixed limit of 100 was invisible from the
 * page: a year in, "Everything" would quietly stop at the hundredth order and
 * the ones before it could not be reached at all. Asking for one row more than
 * a page holds is how `hasMore` is known without a second `count` query, which
 * on a filtered `or` search is not free.
 */
export async function adminOrders(filters: OrderFilters): Promise<OrderPage> {
	const supabase = await createClient();

	const page = Math.max(0, filters.page ?? 0);
	const from = page * ORDERS_PER_PAGE;

	let query = supabase.from("orders").select("*, order_items (id)");

	// A time is optional, so the orders without one go after the day's timed ones.
	query =
		filters.sort === "pickup"
			? query
					.order("pickup_date", { ascending: true })
					.order("pickup_time", { ascending: true, nullsFirst: false })
					.order("created_at", { ascending: true })
			: query.order("created_at", { ascending: false });

	// The id breaks any tie left, so a row cannot slip between two pages.
	query = query.order("id").range(from, from + ORDERS_PER_PAGE); // One extra row, to see if there is a next page.

	if (filters.status && filters.status !== "all") {
		if (filters.status === "open") {
			query = query.in("status", OPEN_STATUSES);
		} else {
			query = query.eq("status", filters.status);
		}
	}

	if (filters.date) query = query.eq("pickup_date", filters.date);

	if (filters.search) {
		// Escape the PostgREST `or` separator so a comma in a search box cannot
		// inject extra filter clauses.
		const term = filters.search.replace(/[,()]/g, " ").trim();
		if (term) {
			query = query.or(
				`customer_name.ilike.%${term}%,customer_email.ilike.%${term}%,reference.ilike.%${term}%`,
			);
		}
	}

	const { data } = await query;

	const rows = data ?? [];
	const hasMore = rows.length > ORDERS_PER_PAGE;

	return {
		hasMore,
		orders: rows.slice(0, ORDERS_PER_PAGE).map(toOrderSummary),
	};
}

/**
 * One order, with its items.
 *
 * **Deliberately not wrapped in `cache`.** Server actions read an order, write
 * to it, and then Next re-renders the page inside the same request. A cached
 * read taken before the write would be handed straight back to that re-render,
 * so confirming an order would leave the page insisting it was still new.
 */
export async function adminOrder(id: string): Promise<Order | null> {
	const supabase = await createClient();
	const { data } = await supabase.from("orders").select(ORDER_SELECT).eq("id", id).maybeSingle();
	return data ? toOrder(data) : null;
}

/**
 * Just an order's reference, for a page title. Cached, and far cheaper than
 * pulling the order and its items in to read one column off it.
 */
export const adminOrderReference = cache(async (id: string): Promise<string | null> => {
	const supabase = await createClient();
	const { data } = await supabase.from("orders").select("reference").eq("id", id).maybeSingle();
	return data?.reference ?? null;
});

export const adminOrderEvents = cache(async (orderId: string): Promise<OrderEvent[]> => {
	const supabase = await createClient();
	const { data } = await supabase
		.from("order_events")
		.select("*")
		.eq("order_id", orderId)
		.order("created_at", { ascending: false })
		.limit(50);
	return (data ?? []).map(toOrderEvent);
});

/**
 * Everything customers have said, newest first.
 *
 * Not paged. A one-person bakery that takes a few orders a week and hears back
 * from some of them will not reach a page's worth for years, and a cap with no
 * way past it would quietly hide the oldest ones. Revisit if it ever does.
 */
export const adminFeedback = cache(async (): Promise<FeedbackWithOrder[]> => {
	const supabase = await createClient();
	const { data } = await supabase
		.from("feedback")
		.select(FEEDBACK_SELECT)
		.order("created_at", { ascending: false });
	return (data ?? []).map(toFeedbackWithOrder);
});

/**
 * The stars against each piece of feedback, keyed by feedback id.
 *
 * A separate read rather than a join on `FEEDBACK_SELECT`, because the select
 * and its mapper are shared with the order page and widening them would make
 * every caller carry ratings to show one list. Unpaged for the same reason
 * `adminFeedback` is.
 *
 * The product name is resolved here rather than stored: a rating points at a
 * live product, so the name it shows is whatever that product is called today,
 * which is the right answer for a list she reads to decide what to bake more
 * of.
 */
export const adminFeedbackRatings = cache(
	async (): Promise<Map<string, Array<{ name: string; rating: number }>>> => {
		const supabase = await createClient();
		const { data, error } = await supabase
			.from("feedback_ratings")
			.select("feedback_id, rating, products (name)")
			.order("rating", { ascending: false });

		const byFeedback = new Map<string, Array<{ name: string; rating: number }>>();
		if (error) {
			console.error("[vvbakes] could not read the feedback ratings", error);
			return byFeedback;
		}

		for (const row of data ?? []) {
			const name = row.products?.name;
			if (!name) continue;

			const list = byFeedback.get(row.feedback_id) ?? [];
			list.push({ name, rating: row.rating });
			byFeedback.set(row.feedback_id, list);
		}

		return byFeedback;
	},
);

/**
 * Who has asked not to be sent feedback requests.
 *
 * Shown so that a customer who writes saying "I asked you to stop" can be
 * answered from the admin rather than taken on trust. Unpaged, for the same
 * reason the feedback list is: a shop this size will not fill a page of these
 * in years, and the ones worth finding are the oldest.
 */
export const adminFeedbackOptOuts = cache(async (): Promise<FeedbackOptOut[]> => {
	const supabase = await createClient();
	const { data } = await supabase
		.from("feedback_optouts")
		.select("*")
		.order("created_at", { ascending: false });
	return (data ?? []).map(toFeedbackOptOut);
});

/** Counts for the dashboard tiles. */
export const adminDashboard = cache(async (today: IsoDate, weekAhead: IsoDate) => {
	const supabase = await createClient();

	const [newOrders, upcoming, needingAttention] = await Promise.all([
		supabase.from("orders").select("id", { count: "exact", head: true }).eq("status", "new"),
		supabase
			.from("orders")
			.select("*, order_items (id)")
			.gte("pickup_date", today)
			.lte("pickup_date", weekAhead)
			.neq("status", "cancelled")
			.order("pickup_date", { ascending: true }),
		supabase
			.from("orders")
			.select("id", { count: "exact", head: true })
			.lt("pickup_date", today)
			.in("status", OPEN_STATUSES),
	]);

	return {
		newCount: newOrders.count ?? 0,
		overdueCount: needingAttention.count ?? 0,
		upcoming: (upcoming.data ?? []).map(toOrderSummary),
	};
});
