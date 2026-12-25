import {
  capText,
  describeNonGitPath,
  diffStatFromUnifiedDiff,
  isBinaryPath,
  NON_GIT_PATH_NOTE,
  normalizeDeliverablePath,
  summarizeWorkspaceChanges,
} from "../deliverables.util";

describe("deliverables.util · normalizeDeliverablePath", () => {
  it("统一斜杠、去掉 . 段并保留绝对路径前导斜杠", () => {
    expect(normalizeDeliverablePath(" .\\src\\..\\src\\a.ts ")).toBe(
      "src/a.ts",
    );
    expect(normalizeDeliverablePath("/home/user/a.ts")).toBe("/home/user/a.ts");
    expect(normalizeDeliverablePath("src//a.ts")).toBe("src/a.ts");
  });

  it("拒绝 .. 逃逸与空路径、NUL、超长路径", () => {
    expect(normalizeDeliverablePath("../secret.txt")).toBeNull();
    expect(normalizeDeliverablePath("src/../../etc/passwd")).toBeNull();
    expect(normalizeDeliverablePath("/../etc/passwd")).toBeNull();
    expect(normalizeDeliverablePath("")).toBeNull();
    expect(normalizeDeliverablePath("a\0b")).toBeNull();
    expect(normalizeDeliverablePath("a".repeat(1025))).toBeNull();
    expect(normalizeDeliverablePath(undefined)).toBeNull();
  });
});

describe("deliverables.util · isBinaryPath", () => {
  it("常见二进制扩展名大小写无关命中，文本路径不命中", () => {
    expect(isBinaryPath("assets/logo.PNG")).toBe(true);
    expect(isBinaryPath("/tmp/a.tar.gz")).toBe(true);
    expect(isBinaryPath("docs/manual.pdf")).toBe(true);
    expect(isBinaryPath("src/index.ts")).toBe(false);
    expect(isBinaryPath("README")).toBe(false);
    expect(isBinaryPath("")).toBe(false);
  });
});

describe("deliverables.util · capText", () => {
  it("超长按码点截断并保留省略号，未超长原样返回", () => {
    expect(capText("abcdef", 3)).toBe("ab…");
    expect(capText("abc", 3)).toBe("abc");
    expect(capText("😀😀😀", 2)).toBe("😀…");
    expect(capText(null)).toBe("");
    expect(capText("", 3)).toBe("");
  });
});

describe("deliverables.util · diffStatFromUnifiedDiff", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,4 @@",
    " context",
    "-old line",
    "+new line",
    "+another line",
    "\\ No newline at end of file",
  ].join("\n");

  it("只数 +/- 正文行，不把 --- / +++ 头当删除/新增", () => {
    expect(diffStatFromUnifiedDiff(diff)).toEqual({ added: 2, deleted: 1 });
  });

  it("空输入与非字符串返回零统计，不抛错", () => {
    expect(diffStatFromUnifiedDiff("")).toEqual({ added: 0, deleted: 0 });
    expect(diffStatFromUnifiedDiff(null)).toEqual({ added: 0, deleted: 0 });
    expect(
      diffStatFromUnifiedDiff("Binary files a.png and b.png differ"),
    ).toEqual({ added: 0, deleted: 0 });
  });
});

describe("deliverables.util · summarizeWorkspaceChanges", () => {
  it("汇总 total/added/deleted 并给出 byFile 明细", () => {
    const summary = summarizeWorkspaceChanges([
      { path: "src/a.ts", added: 3, deleted: 1 },
      { path: "assets/logo.png", binary: true },
      { path: "src/b.ts", added: 2, deleted: 0 },
    ]);
    expect(summary.total).toBe(3);
    expect(summary.added).toBe(5);
    expect(summary.deleted).toBe(1);
    expect(summary.byFile["src/a.ts"]).toEqual({
      added: 3,
      deleted: 1,
      binary: false,
    });
    expect(summary.byFile["assets/logo.png"]).toEqual({
      added: 0,
      deleted: 0,
      binary: true,
    });
  });

  it("负数/非数字行数按 0 处理，不产生负统计", () => {
    const summary = summarizeWorkspaceChanges([
      { path: "x.ts", added: -2, deleted: Number.NaN },
    ]);
    expect(summary.added).toBe(0);
    expect(summary.deleted).toBe(0);
  });

  it("非 Git 路径返回明确说明（notice），不编造行数", () => {
    const summary = summarizeWorkspaceChanges([], { git: false });
    expect(summary.notice).toBe(NON_GIT_PATH_NOTE);
    expect(summary.notice).toContain("非 Git");
    expect(describeNonGitPath("notes/a.txt")).toContain("notes/a.txt");
    expect(describeNonGitPath("notes/a.txt")).toContain("非 Git");
  });
});
