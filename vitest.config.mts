import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	// The same "@/" root as tsconfig.json, so a test can import a component,
	// and a component's own imports, exactly as the app does.
	resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
	test: {
		environment: "node",
		include: ["lib/**/*.test.ts", "tests/**/*.test.ts"],
		testTimeout: 30_000,
		hookTimeout: 180_000,
	},
});
