import { afterEach, describe, expect, it } from "vitest";
import { cronAuthFailure, refuseUnlessCron } from "./cron-auth";

const SECRET = "s3cret-value";

describe("cronAuthFailure", () => {
	it("lets Vercel's own bearer token through", () => {
		expect(cronAuthFailure(`Bearer ${SECRET}`, SECRET)).toBeNull();
	});

	it("refuses a missing header", () => {
		expect(cronAuthFailure(null, SECRET)).toEqual({ status: 401, error: "unauthorized" });
	});

	it("refuses a wrong token, a bare token and a near miss", () => {
		for (const header of [
			"Bearer nope",
			SECRET,
			`Bearer ${SECRET} `,
			`bearer ${SECRET}`,
			`Bearer ${SECRET.slice(0, -1)}`,
			"",
		]) {
			expect(cronAuthFailure(header, SECRET)).toEqual({ status: 401, error: "unauthorized" });
		}
	});

	// Otherwise every call, Vercel's included, would be refused as a 401 and the
	// job would look like an attack rather than a missing setting.
	it("answers 500 when no secret is configured, whatever was sent", () => {
		for (const secret of [undefined, ""]) {
			expect(cronAuthFailure("Bearer ", secret)).toEqual({
				status: 500,
				error: "CRON_SECRET is not configured",
			});
		}
	});
});

describe("refuseUnlessCron", () => {
	const original = process.env.CRON_SECRET;
	afterEach(() => {
		if (original === undefined) delete process.env.CRON_SECRET;
		else process.env.CRON_SECRET = original;
	});

	const call = (authorization?: string) =>
		new Request("https://example.test/api/cron/keepalive", {
			headers: authorization ? { authorization } : {},
		});

	it("reads the secret from the environment and the token from the request", async () => {
		process.env.CRON_SECRET = SECRET;
		expect(refuseUnlessCron(call(`Bearer ${SECRET}`))).toBeNull();

		const refused = refuseUnlessCron(call("Bearer nope"));
		expect(refused?.status).toBe(401);
		expect(await refused?.json()).toEqual({ error: "unauthorized" });
	});

	it("answers 500 with no secret in the environment", async () => {
		delete process.env.CRON_SECRET;
		const refused = refuseUnlessCron(call(`Bearer ${SECRET}`));
		expect(refused?.status).toBe(500);
		expect(await refused?.json()).toEqual({ error: "CRON_SECRET is not configured" });
	});
});
