import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./supabase/database.types";
import { syncRows, type SyncResult } from "./sync-rows";
import { refusedRemoval } from "./variant-guard";

/*
 * The product editor's variant save, moved here from
 * app/admin/(dashboard)/actions.ts unchanged so that a test can run it. It
 * cannot be exported from there: every export of a "use server" file is an
 * endpoint anyone can call, and this one does no admin check of its own.
 * saveProduct checks, then calls it. tests/save-variants.test.ts runs it
 * against the real schema.
 */

type OptionInput = {
	id?: string;
	name: string;
	imagePath: string | null;
	allergens: string[];
	isAvailable: boolean;
};

type OptionGroupInput = { id?: string; name: string; options: OptionInput[] };

type VariantInput = {
	id?: string;
	name: string;
	unitPriceCents: number;
	imagePath: string | null;
	allergens: string[];
	isAvailable: boolean;
	/** Null counts this one towards the product's minimum with the others. */
	minPerOrder: number | null;
	/** One index per group, into that group's options. */
	options: number[];
};

const VARIANTS_FAILED = "The product saved, but its variants didn't. Please try again.";

/** A clash on one of the unique-name indexes, said in words she can act on. */
function nameClash(message: string): string | null {
	if (message.includes("product_variants_product_id_name_key")) {
		return "Two of those combinations came out with the same name. Rename one and save again.";
	}
	if (message.includes("product_option_groups_product_id_name_key")) {
		return "Two of those variants have the same name. Rename one and save again.";
	}
	if (message.includes("product_options_group_id_name_key")) {
		return "Two options in one variant have the same name. Rename one and save again.";
	}
	return null;
}

/** Every write below fails the same way: a name clash she can fix, or a retry. */
const describeError = (message: string) => nameClash(message) ?? VARIANTS_FAILED;

type Client = SupabaseClient<Database>;

/** One option chosen from one group, for one combination. */
type Link = { variant_id: string; group_id: string; option_id: string };

/**
 * Brings the product's option groups, options and priced combinations into line
 * with what the form submitted.
 *
 * None of it is replaced wholesale the way bundle prices are, because all three
 * have an identity that outlives the form. A variant's is the one that matters
 * most — `order_items` points at the row it was ordered from, so deleting and
 * re-inserting would hand every combination a new id on every save and quietly
 * cut every past order loose from what it named. Groups and options are kept by
 * id for a smaller reason: a variant's link row names them, and churning them
 * would rebuild every link on every save for nothing.
 *
 * So rows the form still names are updated in place, rows it dropped are
 * deleted, and only genuinely new ones are inserted. Deletes cascade the way
 * the schema says: dropping a group takes its options and every link to them
 * with it, and dropping a combination takes its links.
 *
 * The steps run in this order because each needs the ids the one before it
 * saved: options are filed under their group, and a link names a combination,
 * a group and an option. Each step stops the save at its first failure.
 *
 * Returns a message on failure, or null when it worked.
 */
export async function saveVariants(
	supabase: Client,
	productId: string,
	groups: OptionGroupInput[],
	variants: VariantInput[],
	removeVariants: boolean,
	removedVariants: string[],
): Promise<string | null> {
	const refused = await refusal(supabase, productId, variants, removeVariants, removedVariants);
	if (refused) return refused;

	const savedGroups = await saveGroups(supabase, productId, groups);
	if (!savedGroups.ok) return savedGroups.error;
	const groupIds = savedGroups.ids;

	const savedOptions = await saveOptions(supabase, groups, groupIds);
	if (!savedOptions.ok) return savedOptions.error;
	const optionIds = savedOptions.ids;

	const savedVariants = await saveCombinations(supabase, productId, variants);
	if (!savedVariants.ok) return savedVariants.error;
	const variantIds = savedVariants.ids;

	const wanted = variants.flatMap((variant, index) =>
		variant.options.map((chosen, group) => ({
			variant_id: variantIds[index]!,
			group_id: groupIds[group]!,
			option_id: optionIds[group]![chosen]!,
		})),
	);
	return saveLinks(supabase, variantIds, wanted);
}

/**
 * Nothing is wiped by accident: which rows this save is allowed to take off the
 * product, and what to say when it is not. The rule lives in lib/ so it can be
 * tested against the case it exists for; see lib/variant-guard.test.ts.
 */
async function refusal(
	supabase: Client,
	productId: string,
	variants: VariantInput[],
	removeVariants: boolean,
	removedVariants: string[],
): Promise<string | null> {
	const { data: held, error: heldError } = await supabase
		.from("product_variants")
		.select("id, name")
		.eq("product_id", productId);
	if (heldError) return VARIANTS_FAILED;

	return refusedRemoval({
		held: held ?? [],
		submittedIds: ids(variants),
		submittedCount: variants.length,
		removeVariants,
		removedVariants,
	});
}

/**
 * The option groups.
 *
 * Deletes come first at every level, so a name freed by a removed row is
 * available to a row that is taking it. PostgREST has no way to spell "not in
 * the empty set", so clearing the lot and filtering down to the survivors have
 * to be separate calls. Both are syncRows's job; see lib/sync-rows.ts.
 */
function saveGroups(
	supabase: Client,
	productId: string,
	groups: OptionGroupInput[],
): Promise<SyncResult> {
	return syncRows({
		supabase,
		table: "product_option_groups",
		parentColumn: "product_id",
		parentId: productId,
		rows: groups.map((group, index) => ({
			id: group.id,
			product_id: productId,
			name: group.name,
			sort_order: index,
		})),
		// The options are filed under these ids, so they have to come back.
		trackIds: true,
		describeError,
	});
}

/** Each group's options, one group at a time. Returns their ids group by group. */
async function saveOptions(
	supabase: Client,
	groups: OptionGroupInput[],
	groupIds: string[],
): Promise<{ ok: false; error: string } | { ok: true; ids: string[][] }> {
	const optionIds: string[][] = [];

	for (const [index, group] of groups.entries()) {
		const groupId = groupIds[index]!;

		const saved = await syncRows({
			supabase,
			table: "product_options",
			// The only one of the four filed under a group rather than a product.
			parentColumn: "group_id",
			parentId: groupId,
			rows: group.options.map((option, at) => ({
				id: option.id,
				group_id: groupId,
				name: option.name,
				image_path: option.imagePath,
				allergens: option.allergens,
				is_available: option.isAvailable,
				sort_order: at,
			})),
			// The link rows name these, so they have to come back.
			trackIds: true,
			describeError,
		});
		if (!saved.ok) return saved;
		optionIds.push(saved.ids);
	}

	return { ok: true, ids: optionIds };
}

/** The priced combinations. */
function saveCombinations(
	supabase: Client,
	productId: string,
	variants: VariantInput[],
): Promise<SyncResult> {
	return syncRows({
		supabase,
		table: "product_variants",
		parentColumn: "product_id",
		parentId: productId,
		rows: variants.map((variant, index) => ({
			id: variant.id,
			product_id: productId,
			name: variant.name,
			unit_price_cents: variant.unitPriceCents,
			image_path: variant.imagePath,
			allergens: variant.allergens,
			is_available: variant.isAvailable,
			min_per_order: variant.minPerOrder,
			sort_order: index,
		})),
		// `order_items` points at these, which is the id that matters most.
		trackIds: true,
		describeError,
	});
}

/**
 * What each combination is made of: cleared and rewritten, but only for the
 * combinations whose options have actually moved.
 *
 * Clearing first is what lets two combinations swap options without a halfway
 * state that breaks the one-option-per-group key, so within a combination it
 * has to stay. Doing it to *every* combination is what had to go: between the
 * delete and the insert those rows draw on no group at all, and `place_order`
 * refuses a combination that does not take one option from every group — the
 * same guard that stops a deleted flavour being bought. A customer ordering in
 * that window was told the flavour was unavailable when nothing of the sort was
 * true.
 *
 * Repricing, renaming and selling out all leave the options alone, which is
 * nearly every save she will ever make, and those touch no link at all.
 */
async function saveLinks(
	supabase: Client,
	variantIds: string[],
	wanted: Link[],
): Promise<string | null> {
	const current = new Map<string, string>();
	if (variantIds.length > 0) {
		const { data, error } = await supabase
			.from("product_variant_options")
			.select("variant_id, group_id, option_id")
			.in("variant_id", variantIds);
		if (error) return VARIANTS_FAILED;
		for (const row of data ?? []) current.set(linkKey(row), row.option_id);
	}

	const stale = staleCombinations(wanted, current);
	if (stale.size === 0) return null;

	const { error } = await supabase
		.from("product_variant_options")
		.delete()
		.in("variant_id", [...stale]);
	if (error) return VARIANTS_FAILED;

	const rewritten = wanted.filter((link) => stale.has(link.variant_id));
	if (rewritten.length > 0) {
		const { error: insertError } = await supabase.from("product_variant_options").insert(rewritten);
		if (insertError) return VARIANTS_FAILED;
	}

	return null;
}

/** A link's place: one per combination and group, whatever option fills it. */
function linkKey(link: { variant_id: string; group_id: string }): string {
	return `${link.variant_id}:${link.group_id}`;
}

/**
 * The combinations whose links have to be rewritten. A combination is stale if
 * any option it should have differs from what it has, or if it still holds an
 * option from a group it no longer belongs to — which is what a group being
 * removed looks like from here.
 *
 * `current` maps each held link's place (see linkKey) to its option.
 */
function staleCombinations(wanted: Link[], current: Map<string, string>): Set<string> {
	const stale = new Set<string>();
	for (const link of wanted) {
		if (current.get(linkKey(link)) !== link.option_id) stale.add(link.variant_id);
	}
	const keep = new Set(wanted.map(linkKey));
	for (const held of current.keys()) {
		if (!keep.has(held)) stale.add(held.split(":")[0]!);
	}
	return stale;
}

/** The database ids among a list of form rows, skipping the ones not saved yet. */
function ids(rows: Array<{ id?: string }>): string[] {
	return rows.map((row) => row.id).filter((id): id is string => Boolean(id));
}
