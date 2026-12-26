/**
 * W43-C 切片：知识库导出控制器路由单测（第 2 级：内存替身）。
 *
 * 覆盖面：md / json 两种格式的响应头（Content-Type、带时间戳的文件名附件）、
 * 流式写出与结束；可见性过滤在 service 侧，本层只断言把可见行交回 service。
 */
import type { Response } from "express";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { KbDoc } from "../entities/kb-doc.entity";
import { KbDocController } from "../kb-doc.controller";

interface MockKbDocService {
  exportDocs: jest.Mock;
}

function makeDoc(over: Partial<KbDoc> = {}): KbDoc {
  return {
    id: "doc-11111111-1111-4111-8111-111111111111",
    title: "考勤口径",
    content: "正文内容",
    folder: "人事/考勤",
    tags: ["考勤"],
    visibility: "authenticated",
    sensitivity: null,
    projectId: null,
    aclUserIds: [],
    ownerUserId: 11,
    version: 1,
    updatedByUserId: 11,
    createdAt: new Date("2026-12-24T08:00:00.000Z"),
    updatedAt: new Date("2026-12-25T09:30:00.000Z"),
    reviewedAt: null,
    archivedAt: null,
    ...over,
  };
}

function makeRes() {
  return {
    writableEnded: false,
    setHeader: jest.fn(),
    write: jest.fn((_chunk: unknown) => true),
    end: jest.fn(),
  };
}

const user: AuthUser = {
  id: 22,
  role: UserRole.USER,
  username: "u2",
  email: "u2@example.com",
  isActive: true,
};

describe("KbDocController · GET /kb-docs/export", () => {
  it("md 格式：Markdown 附件头 + 写出 Markdown 正文 + end", async () => {
    const service: MockKbDocService = {
      exportDocs: jest.fn(async () => [makeDoc()]),
    };
    const controller = new KbDocController(
      service as unknown as ConstructorParameters<typeof KbDocController>[0],
    );
    const res = makeRes();

    await controller.exportDocs(
      { format: "md" },
      user,
      res as unknown as Response,
    );

    expect(service.exportDocs).toHaveBeenCalledWith(user, undefined);
    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Type",
      "text/markdown; charset=utf-8",
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Disposition",
      expect.stringContaining('attachment; filename="kb-docs-'),
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Disposition",
      expect.stringContaining('.md"'),
    );
    expect(res.setHeader).toHaveBeenCalledWith("X-Accel-Buffering", "no");
    const written = res.write.mock.calls.map((c) => String(c[0])).join("");
    expect(written).toContain("# 知识库导出");
    expect(written).toContain("## 考勤口径");
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  it("json 格式：JSON 附件头 + 写出可解析 JSON", async () => {
    const service: MockKbDocService = {
      exportDocs: jest.fn(async () => [makeDoc()]),
    };
    const controller = new KbDocController(
      service as unknown as ConstructorParameters<typeof KbDocController>[0],
    );
    const res = makeRes();

    await controller.exportDocs(
      { format: "json" },
      user,
      res as unknown as Response,
    );

    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Type",
      "application/json; charset=utf-8",
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Disposition",
      expect.stringContaining('.json"'),
    );
    const written = res.write.mock.calls.map((c) => String(c[0])).join("");
    const parsed = JSON.parse(written) as {
      count: number;
      docs: { title: string }[];
    };
    expect(parsed.count).toBe(1);
    expect(parsed.docs[0].title).toBe("考勤口径");
  });

  it("projectId 透传给 service 用于收窄", async () => {
    const service: MockKbDocService = {
      exportDocs: jest.fn(async () => []),
    };
    const controller = new KbDocController(
      service as unknown as ConstructorParameters<typeof KbDocController>[0],
    );
    const res = makeRes();

    await controller.exportDocs(
      { format: "md", projectId: "proj-1" },
      user,
      res as unknown as Response,
    );

    expect(service.exportDocs).toHaveBeenCalledWith(user, "proj-1");
    expect(res.end).toHaveBeenCalledTimes(1);
  });
});
