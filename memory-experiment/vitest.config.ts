import { fileURLToPath } from "node:url";
import {
	defineConfig,
	mergeConfig,
} from "../pi/node_modules/vitest/dist/config.js";
import base from "../pi/vitest.base.ts";

export default mergeConfig(
	base,
	defineConfig({
		resolve: {
			alias: [
				{
					find: /^@earendil-works\/pi-agent-core$/,
					replacement:
						process.env.PI_EXPERIMENT_CORE_INDEX ??
						fileURLToPath(
							new URL("../pi/packages/agent/src/index.ts", import.meta.url),
						),
				},
				{
					find: /^@earendil-works\/pi-schema$/,
					replacement: fileURLToPath(
						new URL("../pi/packages/schema/src/index.ts", import.meta.url),
					),
				},
				{
					find: /^@earendil-works\/pi-schema\/formats$/,
					replacement: fileURLToPath(
						new URL(
							"../pi/packages/schema/src/formats/index.ts",
							import.meta.url,
						),
					),
				},
			],
		},
		test: { testTimeout: 180000, reporters: ["verbose"] },
	}),
);
