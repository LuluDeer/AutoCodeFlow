import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { EmployeeDelegation } from "./entities/employee-delegation.entity";
import {
  toRoundtableActionItemDelegationLink,
  type RoundtableActionItemDelegationLink,
} from "./roundtable-delegation.util";

/**
 * W59 圆桌行动项 → 委派单的只读链接读面（独立 provider，避免既有状态机服务膨胀）。
 * 圆桌服务已先做房间可见性与写权断言，本服务按 roomId 返回链接投影。
 */
@Injectable()
export class RoundtableDelegationLinkService {
  constructor(
    @InjectRepository(EmployeeDelegation)
    private readonly delegations: Repository<EmployeeDelegation>,
  ) {}

  async listLinks(
    roomId: string,
  ): Promise<RoundtableActionItemDelegationLink[]> {
    const rows = await this.delegations.find({
      where: { roundtableRoomId: roomId },
    });
    const links: RoundtableActionItemDelegationLink[] = [];
    for (const row of rows) {
      const link = toRoundtableActionItemDelegationLink(row);
      if (link) links.push(link);
    }
    return links;
  }

  async findLink(
    roomId: string,
    actionItemId: string,
  ): Promise<RoundtableActionItemDelegationLink | null> {
    const row = await this.delegations.findOne({
      where: { roundtableRoomId: roomId, roundtableActionItemId: actionItemId },
    });
    return row ? toRoundtableActionItemDelegationLink(row) : null;
  }
}
