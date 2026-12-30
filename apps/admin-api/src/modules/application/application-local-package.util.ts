import * as path from "path";

/**
 * R18/R9c: map a stored packageUrl to a local file path under
 * uploads/packages, or return null when the URL is remote, malformed, or
 * escapes the upload root (path-traversal / arbitrary-delete guard).
 * R5a：两种并存形态——旧扁平 `uploads/packages/<name>_<ts>.zip`（单段，
 * 存量数据原地保留）与新内容寻址 `uploads/packages/<appId>/<sha256>/<name>.zip`
 * （三段）。其余段数（含更深层嵌套）一律拒绝，路径穿越守卫逐段生效。
 */
export function resolveLocalPackagePath(
  packageUrl: string,
  uploadRoot: string,
): string | null {
  try {
    const url = new URL(packageUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const decoded = decodeURIComponent(url.pathname);
    const marker = "/uploads/packages/";
    const idx = decoded.indexOf(marker);
    if (idx === -1) return null;
    const segments = decoded.slice(idx + marker.length).split("/");
    // 只认两种合法段数：旧扁平（1 段）与新内容寻址（3 段）。两段或更深
    //（含构造性的半嵌套形态）都不属于任何一版上传写入过的布局，拒绝。
    if (segments.length !== 1 && segments.length !== 3) return null;
    if (
      segments.some(
        (segment) =>
          !segment || segment.includes("..") || segment.includes("\\"),
      )
    ) {
      return null;
    }
    const resolved = path.normalize(path.join(uploadRoot, ...segments));
    // Containment check: the resolved path must stay inside the upload root.
    if (
      resolved !== uploadRoot &&
      !resolved.startsWith(uploadRoot + path.sep)
    ) {
      return null;
    }
    return resolved;
  } catch {
    return null;
  }
}
