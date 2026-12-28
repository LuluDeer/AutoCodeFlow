/**
 * Wave 24 / w24-dir-backend · 迁移 361 的静态形状守卫（不连 PG）。
 */
import { getMetadataArgsStorage } from "typeorm";
import { AddEmployeeLocalFileAccessScope1790000000361 } from "../../../migrations/1790000000361-AddEmployeeLocalFileAccessScope";
import { EmployeeLocalFileAccess } from "./employee-local-file-access.entity";

describe("AddEmployeeLocalFileAccessScope1790000000361", () => {
  it("给 employee_local_file_access 幂等加 scope 列（NOT NULL DEFAULT 'file'），down 对称", async () => {
    const queries: string[] = [];
    const queryRunner = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    } as any;

    const migration = new AddEmployeeLocalFileAccessScope1790000000361();
    expect(migration.name).toBe("AddEmployeeLocalFileAccessScope1790000000361");

    await migration.up(queryRunner);
    const upSql = queries.join("\n");
    expect(upSql).toContain(
      'ALTER TABLE "employee_local_file_access" ADD COLUMN IF NOT EXISTS "scope" varchar(16) NOT NULL DEFAULT \'file\'',
    );

    queries.length = 0;
    await migration.down(queryRunner);
    const downSql = queries.join("\n");
    expect(downSql).toContain(
      'ALTER TABLE "employee_local_file_access" DROP COLUMN IF EXISTS "scope"',
    );
  });

  it("实体 scope 列与迁移一致（varchar(16)、非空、缺省 file）", () => {
    const column = getMetadataArgsStorage().columns.find(
      (c) => c.target === EmployeeLocalFileAccess && c.propertyName === "scope",
    );
    expect(column).toBeDefined();
    expect(column?.options.type).toBe("varchar");
    expect(column?.options.length).toBe(16);
    expect(column?.options.default).toBe("file");
    expect(column?.options.nullable).not.toBe(true);
  });
});
