/**
 * The check every cron route makes before doing anything.
 *
 * Vercel calls each job on the schedule in vercel.json with CRON_SECRET as a
 * bearer token. Without that token a route answers 401, so nobody outside can
 * use it to make the shop email its customers, hammer Meta's API or the
 * database. With no secret configured at all it answers 500, because then
 * every call, Vercel's included, would be refused and the job would quietly
 * never run.
 *
 * Compared in constant time. A plain `!==` stops at the first differing
 * character, which in principle lets someone recover the secret one character
 * at a time from response timings. Hashing both sides first makes the two
 * buffers the same length whatever was sent, so the comparison cannot fail
 * early on length either.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

export type CronAuthFailure = { status: 401 | 500; error: string };

/** Why a call to a cron route is refused, or null when it may go ahead. */
export function cronAuthFailure(
	authorization: string | null,
	secret: string | undefined,
): CronAuthFailure | null {
	if (!secret) return { status: 500, error: "CRON_SECRET is not configured" };

	const sent = digest(authorization ?? "");
	const expected = digest(`Bearer ${secret}`);
	return timingSafeEqual(sent, expected) ? null : { status: 401, error: "unauthorized" };
}

/**
 * The response that refuses this request, or null when it is Vercel's own
 * scheduled call. Each route starts with
 * `const refused = refuseUnlessCron(request); if (refused) return refused;`.
 */
export function refuseUnlessCron(request: Request): NextResponse | null {
	const failure = cronAuthFailure(request.headers.get("authorization"), process.env.CRON_SECRET);
	return failure ? NextResponse.json({ error: failure.error }, { status: failure.status }) : null;
}

function digest(value: string): Buffer {
	return createHash("sha256").update(value).digest();
}
