import { describe, expect, it } from "vitest";
import { toRepoId } from "./toRepoId";

describe("toRepoId", () => {
	it("parses all repo prefixes", () => {
		expect(toRepoId("gpt2")).toEqual({ type: "model", name: "gpt2" });
		expect(toRepoId("org/model")).toEqual({ type: "model", name: "org/model" });
		expect(toRepoId("datasets/org/ds")).toEqual({ type: "dataset", name: "org/ds" });
		expect(toRepoId("spaces/org/sp")).toEqual({ type: "space", name: "org/sp" });
		expect(toRepoId("buckets/org/bk")).toEqual({ type: "bucket", name: "org/bk" });
		expect(toRepoId("kernels/org/kn")).toEqual({ type: "kernel", name: "org/kn" });
		expect(toRepoId("containers/org/ct")).toEqual({ type: "container", name: "org/ct" });
	});

	it("rejects singular prefixes and missing namespace", () => {
		expect(() => toRepoId("container/org/ct")).toThrow(TypeError);
		expect(() => toRepoId("containers/ct")).toThrow(TypeError);
		expect(() => toRepoId("kernel/org/kn")).toThrow(TypeError);
		expect(() => toRepoId("kernels/kn")).toThrow(TypeError);
	});
});
