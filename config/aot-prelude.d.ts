// AOT 构建期类型垫片（不改 Pi 源码）：补齐 Bun AOT 类型环境缺失的成员。
interface ProcessLike {
	execPath: string;
	cwd(): string;
}
declare var Buffer: any;
