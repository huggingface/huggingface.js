export type KernelDriverFamily = "cuda" | "rocm" | "metal" | "xpu" | "cpu" | "webgpu";

export interface ApiKernelInfo {
	_id: string;
	id: string;
	author: string;
	downloads: number;
	gated: false | "auto" | "manual";
	isLikedByUser: boolean;
	lastModified: string; // date
	likes: number;
	private: boolean;
	repoType: "kernel";
	sha: string;
	supportedDriverFamilies?: KernelDriverFamily[];
	trustedPublisher?: boolean;
}
