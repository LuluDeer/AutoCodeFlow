/**
 * W43-C 切片：知识库导出纯函数单测。
 *
 * 覆盖：文件名时间戳、md / json 两种格式渲染、JSON 信封与计数、敏感级归一。
 */
import type { KbDoc } from "../entities/kb-doc.entity";
import {
  buildExportFilename,
  formatKbDocsJson,
  formatKbDocsMarkdown,
  serializeKbDoc,
} from "../kb-doc.export";

const OWNER = 11;

function makeDoc(over: Partial<KbDoc> = {}): KbDoc {
  return {
    id: "doc-11111111-1111-4111-8111-111111111111",
    title: "考勤口径",
    content: "正文内容",
    folder: "人事/考勤",
    tags: ["考勤", "制度"],
    visibility: "project",
    sensitivity: "internal",
    projectId: "proj-22222222-2222-4222-8222-222222222222",
    aclUserIds: [],
    ownerUserId: OWNER,
    version: 3,
    updatedByUserId: OWNER,
    createdAt: new Date("2026-12-24T08:00:00.000Z"),
    updatedAt: new Date("2026-12-25T09:30:00.000Z"),
    reviewedAt: null,
    archivedAt: null,
    ...over,
  };
}

const meta = {
  exportedAt: new Date("2026-12-26T10:20:30.000Z"),
  projectId: null,
};

describe("buildExportFilename", () => {
  it("文件名带 UTC 时间戳与格式后缀（md）", () => {
    expect(
      buildExportFilename("md", new Date("2026-12-26T10:20:30.000Z")),
    ).toBe("kb-docs-20261226-102030.md");
  });

  it("文件名带 UTC 时间戳与格式后缀（json）", () => {
    expect(
      buildExportFilename("json", new Date("2026-12-26T10:20:30.000Z")),
    ).toBe("kb-docs-20261226-102030.json");
  });
});

describe("serializeKbDoc", () => {
  it("扁平视图不含 archivedAt / aclUserIds，时间归一 ISO", () => {
    const row = serializeKbDoc(makeDoc());
    expect(row).toEqual({
      id: "doc-11111111-1111-4111-8111-111111111111",
      title: "考勤口径",
      content: "正文内容",
      folder: "人事/考勤",
      tags: ["考勤", "制度"],
      visibility: "project",
      sensitivity: "internal",
      projectId: "proj-22222222-2222-4222-8222-222222222222",
      ownerUserId: OWNER,
      version: 3,
      createdAt: "2026-12-24T08:00:00.000Z",
      updatedAt: "2026-12-25T09:30:00.000Z",
    });
    expect(row).not.toHaveProperty("archivedAt");
    expect(row).not.toHaveProperty("aclUserIds");
  });
});

describe("formatKbDocsJson", () => {
  it("信封含导出时间 / 项目 / 计数，docs 为序列化数组", () => {
    const body = formatKbDocsJson([makeDoc()], {
      ...meta,
      projectId: "proj-x",
    });
    const parsed = JSON.parse(body) as {
      exportedAt: string;
      projectId: string;
      count: number;
      docs: ReturnType<typeof serializeKbDoc>[];
    };
    expect(parsed.exportedAt).toBe("2026-12-26T10:20:30.000Z");
    expect(parsed.projectId).toBe("proj-x");
    expect(parsed.count).toBe(1);
    expect(parsed.docs).toHaveLength(1);
    expect(parsed.docs[0].title).toBe("考勤口径");
  });

  it("空列表导出 count=0 且 docs=[]", () => {
    const parsed = JSON.parse(formatKbDocsJson([], meta)) as {
      count: number;
      docs: unknown[];
    };
    expect(parsed.count).toBe(0);
    expect(parsed.docs).toEqual([]);
  });

  it("敏感级 NULL 在视图中保留 null（读面口径由 service 归一）", () => {
    const body = formatKbDocsJson([makeDoc({ sensitivity: null })], meta);
    const parsed = JSON.parse(body) as {
      docs: { sensitivity: string | null }[];
    };
    expect(parsed.docs[0].sensitivity).toBeNull();
  });
});

describe("formatKbDocsMarkdown", () => {
  it("标题、元信息与正文都进入 Markdown", () => {
    const body = formatKbDocsMarkdown([makeDoc()], meta);
    expect(body).toContain("# 知识库导出");
    expect(body).toContain("文档数：1");
    expect(body).toContain("## 考勤口径");
    expect(body).toContain("目录：人事/考勤");
    expect(body).toContain("标签：考勤、制度");
    expect(body).toContain("可见范围：project");
    expect(body).toContain("敏感级：internal");
    expect(body).toContain("正文内容");
  });

  it("空标签 / 空目录占位显示为 —", () => {
    const body = formatKbDocsMarkdown(
      [makeDoc({ tags: [], folder: "" })],
      meta,
    );
    expect(body).toContain("目录：—");
    expect(body).toContain("标签：—");
  });
});
