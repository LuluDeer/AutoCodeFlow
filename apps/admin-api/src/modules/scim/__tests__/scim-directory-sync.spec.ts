import type { DataSource, Repository } from "typeorm";

import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type { ScimGroup } from "../entities/scim-group.entity";
import type { ScimToken } from "../entities/scim-token.entity";
import { SCIM_USER_SCHEMA, type ScimDbUser } from "../scim-format";
import { ScimService } from "../scim.service";

jest.mock("bcrypt", () => ({ hash: async () => "synthetic" }));

const time = new Date("2026-01-01T00:00:00Z");
const groupId = "11111111-2222-4333-8444-555555555555";
const user: ScimDbUser = {
  id: 7,
  username: "sample",
  email: "sample@scim.local",
  displayName: null,
  externalId: null,
  isActive: true,
  sessionVersion: 1,
  createdAt: time,
  updatedAt: time,
};
const invalid = { errorCode: "SCIM_INVALID_PATCH" };
const missing = { errorCode: "SCIM_NOT_FOUND" };
const conflict = { errorCode: "SCIM_CONFLICT" };
const replace = (value: unknown, path?: string) => ({
  op: "Replace",
  path,
  value,
});
const patch = (value: unknown) => ({ Operations: [replace(value)] });

function directory() {
  const group: ScimGroup = {
    id: groupId,
    displayName: "Editors",
    externalId: "team-1",
    members: [{ value: "5" }],
    createdAt: time,
    updatedAt: time,
  };
  const groups = {
    count: async () => 1,
    findAndCount: jest.fn(async () => [[group], 1] as const),
    findOne: async () => group,
    update: jest.fn(
      async (where: { id: string }, delta: Partial<ScimGroup>) => {
        if (where.id !== group.id) return { affected: 0 };
        Object.assign(group, delta);
        return { affected: 1 };
      },
    ),
  };
  const usage: Pick<ScimToken, "enabled" | "lastUsedAt">[] = [];
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>();
  const log = jest.fn<Promise<void>, [AuditLogPayload]>();
  const service = new ScimService(
    { find: async () => usage } as unknown as Repository<ScimToken>,
    groups as unknown as Repository<ScimGroup>,
    { query } as unknown as DataSource,
    { log } as unknown as AuditService,
  );
  return { service, query, group, groups, usage, log };
}

describe("SCIM directory sync", () => {
  it("defaults empty counters and picks the latest usage across all entries", async () => {
    const { service, query, usage } = directory();
    query.mockResolvedValueOnce([]);
    await expect(service.getSyncStatus()).resolves.toMatchObject({
      users: { total: 0, active: 0, externalBound: 0 },
      tokens: { total: 0, enabled: 0, lastUsedAt: null },
    });
    const latest = new Date("2026-02-01T00:00:00Z");
    usage.push(
      { enabled: true, lastUsedAt: null },
      { enabled: true, lastUsedAt: time },
      { enabled: false, lastUsedAt: latest },
      { enabled: false, lastUsedAt: time },
    );
    query.mockResolvedValueOnce([
      { total: "12", active: "9", externalBound: "3" },
    ]);
    await expect(service.getSyncStatus()).resolves.toMatchObject({
      users: { total: 12, active: 9, externalBound: 3 },
      groups: { total: 1 },
      tokens: { total: 4, enabled: 2, lastUsedAt: latest },
    });
  });

  it("uses the primary address and rejects replay without another insert or audit", async () => {
    const { service, query, log } = directory();
    const email = "chosen@example.test";
    const names = { externalId: "dir-7", displayName: "Sam" };
    const row = { ...user, ...names, email, isActive: false };
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([[row], 1])
      .mockResolvedValueOnce([{ id: 7 }]);
    const input = {
      ...names,
      userName: " sample ",
      active: "false",
      emails: [
        { value: "other@example.test" },
        { primary: true, value: ` ${email} ` },
      ],
    };
    const detail = { userName: "sample", externalId: "dir-7", active: false };
    const profile = await service.createUser(input);
    expect(profile).toMatchObject({ ...detail, id: "7", displayName: "Sam" });
    await expect(service.createUser(input)).rejects.toMatchObject(conflict);
    const lookup = expect.stringContaining('WHERE "externalId" = $1');
    const params = ["sample", email, "synthetic", false, "dir-7", "Sam"];
    expect(query.mock.calls).toEqual([
      [lookup, ["dir-7"]],
      [expect.stringContaining('INSERT INTO "users"'), params],
      [lookup, ["dir-7"]],
    ]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatchObject({
      action: "scim.user_provisioned",
      resourceId: "7",
      detail,
    });
  });

  const first = { value: "first@example.test" };
  const mixed = [null, {}, { value: "bad" }, first, { value: "b@test" }];
  it.each<[string, unknown, string]>([
    ["sample", mixed, first.value],
    ["alias@test", [{ primary: true, value: 42 }], "alias@test"],
    ["sample", undefined, "sample@scim.local"],
  ])("email fallback: %s %j", async (userName, emails, email) => {
    const { service, query } = directory();
    query.mockResolvedValueOnce([{ ...user, username: userName, email }]);
    const profile = await service.createUser({ userName, emails });
    expect(profile).toMatchObject({ displayName: userName, active: true });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO "users"'),
      [userName, email, "synthetic", true, null, null],
    );
  });

  it.each<[string, string, string | number | boolean]>([
    ['externalId eq "dir-7"', "externalId", "dir-7"],
    ["userName eq 'sample'", "username", "sample"],
    ["id eq 7", "id", 7],
    ["active eq TRUE", "isActive", true],
    ["active eq false", "isActive", false],
  ])("filters totals and page: %s", async (filter, column, value) => {
    const { service, query } = directory();
    query.mockResolvedValueOnce([{ total: "1" }]).mockResolvedValueOnce([]);
    const page = await service.listUsers(filter, "2", "500");
    expect(page).toMatchObject({ totalResults: 1, Resources: [] });
    const where = expect.stringContaining(`WHERE "${column}" = $1`);
    expect(query.mock.calls).toEqual([
      [where, [value]],
      [where, [value, 200, 1]],
    ]);
  });

  it("defaults invalid paging and maps unbound profiles consistently", async () => {
    const { service, query } = directory();
    query.mockResolvedValueOnce([{ total: 1 }]).mockResolvedValue([user]);
    const page = await service.listUsers(" ", 0, "invalid");
    expect(query.mock.calls[1][1]).toEqual([100, 0]);
    const profile = await service.getUser("7");
    expect(profile).toMatchObject({ displayName: "sample", externalId: null });
    expect(page).toMatchObject({ startIndex: 1, Resources: [profile] });
    query.mockResolvedValueOnce([]);
    await expect(service.getUser("8")).rejects.toMatchObject(missing);
  });

  it.each<[string | undefined, Partial<ScimGroup> | undefined]>([
    [undefined, undefined],
    ['displayName eq "Editors"', { displayName: "Editors" }],
    ["externalId eq 'team-1'", { externalId: "team-1" }],
    [`id eq ${groupId}`, { id: groupId }],
  ])("maps group filter %s to repository criteria", async (filter, where) => {
    const { service, groups } = directory();
    const page = await service.listGroups(filter);
    expect(page).toMatchObject({ Resources: [{ id: groupId }] });
    expect(groups.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where, skip: 0, take: 100 }),
    );
  });

  it("rejects unsupported filters and malformed IDs before querying", async () => {
    const { service, groups, query } = directory();
    const users = (filter: string) => expect(service.listUsers(filter)).rejects;
    const teams = (filter: string) =>
      expect(service.listGroups(filter)).rejects;
    await users("active eq yes").toMatchObject(invalid);
    await users("userName co abc").toMatchObject(invalid);
    for (const id of ["0", "7a", "9007199254740992"]) {
      await users(`id eq ${id}`).toMatchObject(missing);
    }
    await teams("members pr").toMatchObject(invalid);
    await teams("id eq 7").toMatchObject(missing);
    expect(query).not.toHaveBeenCalled();
    expect(groups.findAndCount).not.toHaveBeenCalled();
  });

  it("applies replacements in order without deactivating on an overridden flag", async () => {
    const { service, query, log } = directory();
    const names = { displayName: "Renamed", externalId: "dir-9" };
    query.mockResolvedValueOnce([[{ ...user, ...names }], 1]);
    const Operations = [
      replace({ active: false, ...names, displayName: " Renamed " }),
      replace("true", `${SCIM_USER_SCHEMA}:active`),
    ];
    const result = await service.patchUser("7", { Operations });
    expect(result).toMatchObject({ ...names, active: true });
    const set = '"isActive" = $1, "displayName" = $2, "externalId" = $3';
    expect(query).toHaveBeenCalledTimes(1);
    const params = [true, "Renamed", "dir-9", 7];
    expect(query).toHaveBeenCalledWith(expect.stringContaining(set), params);
    expect(query.mock.calls[0][0]).not.toContain('"sessionVersion" =');
    expect(log).not.toHaveBeenCalled();
  });

  it.each([null, ""])("clears a user binding with %j", async (externalId) => {
    const { service, query } = directory();
    query.mockResolvedValueOnce([user]);
    await service.patchUser("7", patch({ externalId }));
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('"externalId" = $1'),
      [null, 7],
    );
  });

  it("distinguishes duplicates, missing rows and backend errors", async () => {
    const { service, query, log } = directory();
    const failure = new Error("storage unavailable");
    query
      .mockRejectedValueOnce({ code: "23505" })
      .mockResolvedValueOnce([[], 0])
      .mockRejectedValueOnce(failure);
    const bind = () => service.patchUser("7", patch({ externalId: "dir-8" }));
    await expect(bind()).rejects.toMatchObject(conflict);
    await expect(bind()).rejects.toMatchObject(missing);
    await expect(bind()).rejects.toBe(failure);
    expect(log).not.toHaveBeenCalled();
  });

  it("replaces rather than appends members on replay and audits the count", async () => {
    const { service, group, log } = directory();
    const member = { value: "7", display: "Sam", $ref: "/Users/7" };
    const names = { displayName: "Reviewers", externalId: "team-2" };
    const Operations = [
      replace(names),
      replace([{ ...member, value: " 7 ", ignored: true }], "members"),
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await service.patchGroup(groupId, { Operations });
      expect(result).toMatchObject({ ...names, members: [member] });
      expect(group.members).toEqual([member]);
    }
    expect(log.mock.calls[1][0]).toMatchObject({
      resourceId: groupId,
      detail: { op: "patch", externalId: "team-2", memberCount: 1 },
    });
    await service.patchGroup(groupId, patch({ members: null }));
    expect(group.members).toEqual([]);
  });

  it.each<Record<string, unknown>>([
    {},
    { Operations: [] },
    ...[null, [], {}, { op: "add" }].map((op) => ({ Operations: [op] })),
    ...[null, "x", [], {}, { bad: true }, { displayName: " " }].map(patch),
  ])("rejects malformed user and group patches: %j", async (body) => {
    const { service, groups, query, log } = directory();
    await expect(service.patchUser("7", body)).rejects.toMatchObject(invalid);
    await expect(service.patchGroup(groupId, body)).rejects.toMatchObject(
      invalid,
    );
    expect(query).not.toHaveBeenCalled();
    expect(groups.update).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("does not persist earlier changes if a later attribute is invalid", async () => {
    const { service, query, groups } = directory();
    const rename = replace("New name", "displayName");
    for (const value of [null, "yes"]) {
      const body = { Operations: [rename, replace(value, "active")] };
      await expect(service.patchUser("7", body)).rejects.toMatchObject(invalid);
    }
    for (const members of ["7", [null], [[]], [{}], [{ value: " " }]]) {
      const Operations = [rename, replace(members, "members")];
      const result = service.patchGroup(groupId, { Operations });
      await expect(result).rejects.toMatchObject(invalid);
    }
    expect(query).not.toHaveBeenCalled();
    expect(groups.update).not.toHaveBeenCalled();
  });
});
