"use client";

import { ErrorBody } from "@/components/site/ErrorBody";

/**
 * A page in the public site threw while rendering, almost always because the
 * database did not answer.
 *
 * What reaches it: the pages rendered per request, such as the order form and
 * the order status pages. The shop, category and product pages throw on a
 * failed read too, but they are cached, and there Next does something else: a
 * page with a good copy keeps serving it while the outage lasts, and one
 * without answers a plain-text 500 that never comes here.
 * See `readCatalogue` in lib/queries.ts.
 *
 * The group's layout has already rendered by the time this runs, header and
 * footer included, so it adds no chrome and no `<main>` of its own. A failure
 * in that layout itself is caught one level up, by app/error.tsx.
 */
export default function SiteError(props: {
	error: Error & { digest?: string };
	retry: () => void;
}) {
	return <ErrorBody {...props} />;
}
