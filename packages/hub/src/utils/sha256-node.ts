import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { createHash } from "node:crypto";
import type { Hash } from "node:crypto";
import type { Sha256State } from "./sha256";

export async function* sha256Node(
	buffer: ArrayBuffer | Blob,
	opts?: {
		abortSignal?: AbortSignal;
	},
): AsyncGenerator<number, string> {
	const sha256Stream = createHash("sha256");
	const size = buffer instanceof Blob ? buffer.size : buffer.byteLength;
	let done = 0;
	const readable =
		buffer instanceof Blob ? Readable.fromWeb(buffer.stream() as ReadableStream) : Readable.from(Buffer.from(buffer));

	for await (const buffer of readable) {
		sha256Stream.update(buffer);
		done += buffer.length;
		yield done / size;

		opts?.abortSignal?.throwIfAborted();
	}

	return sha256Stream.digest("hex");
}

/**
 * Hash `segments` in order, starting from `resumeFrom` when provided, and return the state
 * after the last byte along with the digest.
 *
 * `resumeFrom` is copied, not modified, so it can be resumed from again (eg when a commit is retried).
 */
export async function* sha256NodeResumable(
	segments: Blob[],
	opts?: { resumeFrom?: Sha256State; abortSignal?: AbortSignal },
): AsyncGenerator<number, { sha256: string; state: Sha256State }> {
	const hash = opts?.resumeFrom ? (opts.resumeFrom.hash as Hash).copy() : createHash("sha256");
	let done = opts?.resumeFrom?.size ?? 0;
	const size = done + segments.reduce((total, segment) => total + segment.size, 0);

	yield size > 0 ? done / size : 0;

	for (const segment of segments) {
		for await (const chunk of Readable.fromWeb(segment.stream() as ReadableStream)) {
			hash.update(chunk);
			done += chunk.length;
			yield done / size;

			opts?.abortSignal?.throwIfAborted();
		}
	}

	return { sha256: hash.copy().digest("hex"), state: { hash, size: done } };
}
