import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { createHarness } from "../harness.ts";

// #13682: the first compaction can finish its failure hook after the next one starts.
it("keeps a second manual compaction cancellable while the first finishes", async () => {
	const firstStarted = Promise.withResolvers<void>();
	const secondStarted = Promise.withResolvers<AbortSignal>();
	const finishSecond = Promise.withResolvers<void>();
	const harness = await createHarness({
		settings: { compaction: { keepRecentTokens: 1 } },
		extensionFactories: [
			(pi) => {
				pi.on("session_before_compact", async ({ customInstructions, signal }) => {
					if (customInstructions === "first") {
						firstStarted.resolve();
						await new Promise<void>((resolve) =>
							signal.addEventListener("abort", () => resolve(), { once: true }),
						);
					} else {
						secondStarted.resolve(signal);
						await finishSecond.promise;
					}
					return { cancel: true };
				});
				pi.on("session_compact_failed", async () => {
					await secondStarted.promise;
				});
			},
		],
	});
	try {
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		const { session } = harness;
		await session.prompt("first");
		await session.prompt("second");
		const first = expect(session.compact("first")).rejects.toThrow("Compaction cancelled");
		await firstStarted.promise;
		const second = session.compact("second").catch((error: unknown) => error);
		const signal = await secondStarted.promise;
		await first;
		expect(session.isCompacting).toBe(true);
		session.abortCompaction();
		expect(signal.aborted).toBe(true);
		finishSecond.resolve();
		expect(await second).toEqual(new Error("Compaction cancelled"));
		expect(session.isCompacting).toBe(false);
	} finally {
		finishSecond.resolve();
		harness.cleanup();
	}
});
