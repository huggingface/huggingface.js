import { eventToGenerator } from "./eventToGenerator";
import { hexFromBytes } from "./hexFromBytes";
import { isFrontend } from "./isFrontend";

async function getWebWorkerCode() {
	const sha256Module = await import("../vendor/hash-wasm/sha256-wrapper");
	return URL.createObjectURL(new Blob([sha256Module.createSHA256WorkerCode()]));
}

const pendingWorkers: Worker[] = [];
const runningWorkers: Set<Worker> = new Set();

let resolve: () => void;
let waitPromise: Promise<void> = new Promise((r) => {
	resolve = r;
});

async function getWorker(poolSize?: number): Promise<Worker> {
	{
		const worker = pendingWorkers.pop();
		if (worker) {
			runningWorkers.add(worker);
			return worker;
		}
	}
	if (!poolSize) {
		const worker = new Worker(await getWebWorkerCode());
		runningWorkers.add(worker);
		return worker;
	}

	if (poolSize <= 0) {
		throw new TypeError("Invalid webworker pool size: " + poolSize);
	}

	while (runningWorkers.size >= poolSize) {
		await waitPromise;
	}

	const worker = new Worker(await getWebWorkerCode());
	runningWorkers.add(worker);
	return worker;
}

async function freeWorker(worker: Worker, poolSize: number | undefined): Promise<void> {
	if (!poolSize) {
		return destroyWorker(worker);
	}
	runningWorkers.delete(worker);
	pendingWorkers.push(worker);
	const r = resolve;
	waitPromise = new Promise((r) => {
		resolve = r;
	});
	r();
}

function destroyWorker(worker: Worker): void {
	runningWorkers.delete(worker);
	worker.terminate();
	const r = resolve;
	waitPromise = new Promise((r) => {
		resolve = r;
	});
	r();
}

/**
 * @returns hex-encoded sha
 * @yields progress (0-1)
 */
export async function* sha256(
	buffer: Blob,
	opts?: { useWebWorker?: boolean | { minSize?: number; poolSize?: number }; abortSignal?: AbortSignal },
): AsyncGenerator<number, string> {
	yield 0;

	const maxCryptoSize =
		typeof opts?.useWebWorker === "object" && opts?.useWebWorker.minSize !== undefined
			? opts.useWebWorker.minSize
			: 10_000_000;
	if (buffer.size < maxCryptoSize && globalThis.crypto?.subtle) {
		const res = hexFromBytes(
			new Uint8Array(
				await globalThis.crypto.subtle.digest("SHA-256", buffer instanceof Blob ? await buffer.arrayBuffer() : buffer),
			),
		);

		yield 1;

		return res;
	}

	if (isFrontend) {
		if (opts?.useWebWorker) {
			try {
				const poolSize = typeof opts?.useWebWorker === "object" ? opts.useWebWorker.poolSize : undefined;
				const worker = await getWorker(poolSize);

				// Define handlers to allow removal
				let messageHandler: (event: MessageEvent) => void;
				let errorHandler: (event: ErrorEvent) => void;
				let abortListener: (() => void) | undefined;

				const cleanup = () => {
					worker.removeEventListener("message", messageHandler);
					worker.removeEventListener("error", errorHandler);
					if (abortListener) {
						opts?.abortSignal?.removeEventListener("abort", abortListener);
					}
				};

				return yield* eventToGenerator<number, string>((yieldCallback, returnCallback, rejectCallback) => {
					messageHandler = (event: MessageEvent) => {
						if (event.data.sha256) {
							cleanup();
							freeWorker(worker, poolSize);
							returnCallback(event.data.sha256);
						} else if (event.data.progress) {
							yieldCallback(event.data.progress);

							try {
								opts.abortSignal?.throwIfAborted();
							} catch (err) {
								cleanup();
								destroyWorker(worker);
								rejectCallback(err);
							}
						} else {
							cleanup();
							destroyWorker(worker);
							rejectCallback(event);
						}
					};

					errorHandler = (event: ErrorEvent) => {
						cleanup();
						destroyWorker(worker);
						rejectCallback(event.error);
					};

					// Handle external abort signal if it aborts before any worker message
					if (opts?.abortSignal) {
						try {
							opts.abortSignal?.throwIfAborted();
						} catch (err) {
							cleanup();
							destroyWorker(worker);
							rejectCallback(opts.abortSignal.reason ?? new DOMException("Aborted", "AbortError"));
							return;
						}

						abortListener = () => {
							cleanup();
							destroyWorker(worker);

							rejectCallback(opts.abortSignal?.reason ?? new DOMException("Aborted", "AbortError"));
						};

						opts.abortSignal.addEventListener("abort", abortListener);
					}

					worker.addEventListener("message", messageHandler);
					worker.addEventListener("error", errorHandler);
					worker.postMessage({ file: buffer });
				});
			} catch (err) {
				console.warn("Failed to use web worker for sha256", err);
			}
		}
		if (!wasmModule) {
			wasmModule = await import("../vendor/hash-wasm/sha256-wrapper");
		}

		const sha256 = await wasmModule.createSHA256();
		sha256.init();

		const reader = buffer.stream().getReader();
		const total = buffer.size;
		let bytesDone = 0;

		while (true) {
			const { done, value } = await reader.read();

			if (done) {
				break;
			}

			sha256.update(value);
			bytesDone += value.length;
			yield bytesDone / total;

			opts?.abortSignal?.throwIfAborted();
		}

		return sha256.digest("hex");
	}

	if (!cryptoModule) {
		cryptoModule = await import("./sha256-node");
	}

	return yield* cryptoModule.sha256Node(buffer, { abortSignal: opts?.abortSignal });
}

/**
 * Sha256 state of some content, from which hashing can continue when more data is appended to it.
 */
export interface Sha256State {
	/** `Hash` from `node:crypto`, not finalized. Typed as unknown to keep node types out of the public API. */
	hash: unknown;
	/** Number of bytes hashed so far */
	size: number;
}

/**
 * Same as {@link sha256}, but also returns the sha256 state, so the content can be appended to
 * later without being read again. With `resumeFrom`, only the `appended` blobs are read.
 *
 * In browsers no state is returned, and the content is always hashed in full.
 *
 * @yields progress (0-1)
 */
export async function* sha256Resumable(
	content: Blob,
	opts?: Parameters<typeof sha256>[1] & { append?: { resumeFrom: Sha256State; appended: Blob[] } },
): AsyncGenerator<number, { sha256: string; state?: Sha256State }> {
	if (isFrontend) {
		return { sha256: yield* sha256(content, opts) };
	}

	if (!cryptoModule) {
		cryptoModule = await import("./sha256-node");
	}

	return yield* cryptoModule.sha256NodeResumable(opts?.append?.appended ?? [content], {
		resumeFrom: opts?.append?.resumeFrom,
		abortSignal: opts?.abortSignal,
	});
}

// eslint-disable-next-line @typescript-eslint/consistent-type-imports
let cryptoModule: typeof import("./sha256-node");
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
let wasmModule: typeof import("../vendor/hash-wasm/sha256-wrapper");
