import { injectable } from "inversify";
import { SelectQueryBuilder } from "typeorm";
import {
  BaseRepository,
  IFindPaginationOptions,
} from "@/shared/base/BaseRepository";
import {
  IncomeExpense,
  IncomeExpenseType,
  Order,
  OrderLine,
  OrderType,
} from "@/database/models";
import { OrderQueryDto } from "./order.validator";
import {
  OrderRelations,
  OrderRelationsList,
  OrderSelectFull,
  OrderSelectList,
} from "./order.select";

@injectable()
export class OrderRepository extends BaseRepository<Order> {
  protected entityClass = Order;
  protected selectedFields = OrderSelectFull;
  protected selectedFieldsForList = OrderSelectList;
  protected relations = OrderRelations;
  protected relationsForList = OrderRelationsList;

  protected mapRawEntities(rawAndEntities: {
    entities: Order[];
    raw: any[];
  }): Order[] {
    const mapped = super.mapRawEntities(rawAndEntities) as Order[];
    return mapped.map((entity, index) => {
      const raw =
        rawAndEntities.raw.find((candidate) =>
          Object.entries(candidate || {}).some(
            ([key, value]) =>
              key.toLowerCase() === "entity_id" && String(value) === entity.id,
          ),
        ) ||
        rawAndEntities.raw[index] ||
        {};
      const getValue = (field: string) =>
        Object.entries(raw).find(
          ([key]) => key.toLowerCase() === `entity_${field}`.toLowerCase(),
        )?.[1];
      const paidAmount = getValue("paidAmount");
      const customerPaidAmount = getValue("customerPaidAmount");
      const refundedAmount = getValue("refundedAmount");
      const amountToRefund = getValue("amountToRefund");
      const amountToCollect = getValue("amountToCollect");
      const actualShippingFee = getValue("actualShippingFee");

      if (paidAmount !== undefined) entity.paidAmount = Number(paidAmount) || 0;
      if (customerPaidAmount !== undefined) {
        entity.customerPaidAmount = Number(customerPaidAmount) || 0;
      }
      if (refundedAmount !== undefined) {
        entity.refundedAmount = Number(refundedAmount) || 0;
      }
      if (amountToRefund !== undefined) {
        entity.amountToRefund = Number(amountToRefund) || 0;
      }
      if (amountToCollect !== undefined) {
        entity.amountToCollect = Number(amountToCollect) || 0;
      }
      if (actualShippingFee !== undefined) {
        entity.actualShippingFee = Number(actualShippingFee) || 0;
      }
      return entity;
    });
  }

  protected async extendQueryBuilder(
    qb: SelectQueryBuilder<Order>,
    options: IFindPaginationOptions<Order>,
  ): Promise<void> {
    const alias = qb.alias;
    qb.addSelect(
      `(SELECT COALESCE(SUM("incomeExpense"."amount"), 0)
        FROM "income_expenses" "incomeExpense"
        WHERE "incomeExpense"."orderId" = "${alias}"."id"
          AND "incomeExpense"."deletedAt" IS NULL
          AND "incomeExpense"."status" <> 'canceled')`,
      "entity_paidAmount",
    );
    qb.addSelect(
      `(SELECT COALESCE(SUM(CASE
          WHEN "incomeExpense"."type" = '${IncomeExpenseType.INCOME}'
          THEN "incomeExpense"."amount" ELSE 0 END), 0)
        FROM "income_expenses" "incomeExpense"
        WHERE "incomeExpense"."orderId" = "${alias}"."id"
          AND "incomeExpense"."deletedAt" IS NULL
          AND "incomeExpense"."status" <> 'canceled')`,
      "entity_customerPaidAmount",
    );
    qb.addSelect(
      `(SELECT COALESCE(SUM(CASE
          WHEN "incomeExpense"."type" = '${IncomeExpenseType.EXPENSE}'
          THEN "incomeExpense"."amount" ELSE 0 END), 0)
        FROM "income_expenses" "incomeExpense"
        WHERE "incomeExpense"."orderId" = "${alias}"."id"
          AND "incomeExpense"."deletedAt" IS NULL
          AND "incomeExpense"."status" <> 'canceled')`,
      "entity_refundedAmount",
    );
    qb.addSelect(
      `(GREATEST(-"${alias}"."settlementAmount", 0))`,
      "entity_amountToRefund",
    );
    qb.addSelect(
      `(GREATEST("${alias}"."settlementAmount", 0))`,
      "entity_amountToCollect",
    );
    qb.addSelect(
      `(CASE WHEN "${alias}"."isFreeShipping" = true
        THEN 0 ELSE COALESCE("${alias}"."shippingFee", 0) END)`,
      "entity_actualShippingFee",
    );
    const {
      partnerIds,
      supplierIds,

      customerId,
      customerIds,

      shipperIds,

      productId,
      productIds,
      fundIds,
      statuses,
      completerIds,
      packerIds,
      fundType,
      hasCostPriceChange,
    } = (options.moreQuery as OrderQueryDto) || {};
    const partnerId = (options.moreQuery as any)?.partnerId as
      | string
      | undefined;

    if (this.checkArrayFilter(statuses)) {
      qb.andWhere(`${alias}.status IN (:...statuses)`, { statuses });
    }
    if (this.checkArrayFilter(completerIds)) {
      qb.andWhere(`${alias}.completerId IN (:...completerIds)`, {
        completerIds,
      });
    }

    if (this.checkArrayFilter(packerIds)) {
      qb.andWhere(`${alias}.packerId IN (:...packerIds)`, { packerIds });
    }
    // Lọc phiếu nhập có dòng làm thay đổi giá vốn
    if (hasCostPriceChange !== undefined) {
      const exists = `EXISTS (
        SELECT 1 FROM order_lines cost_line
        WHERE cost_line."orderId" = "${alias}"."id"
          AND cost_line."deletedAt" IS NULL
          AND cost_line."isCostPriceChanged" = true)`;
      qb.andWhere(hasCostPriceChange ? exists : `NOT ${exists}`);
    }

    if (partnerId) {
      qb.andWhere(`${alias}.partnerId = :partnerId`, {
        partnerId,
      });
    } else if (this.checkArrayFilter(partnerIds)) {
      qb.andWhere(`${alias}.partnerId IN (:...partnerIds)`, {
        partnerIds,
      });
    }
    if (this.checkArrayFilter(supplierIds)) {
      qb.andWhere(`${alias}.partnerId IN (:...supplierIds)`, {
        supplierIds,
      });
    }

    if (customerId) {
      qb.andWhere(`${alias}.partnerId = :customerId`, {
        customerId,
      });
    } else if (this.checkArrayFilter(customerIds)) {
      qb.andWhere(`${alias}.partnerId IN (:...customerIds)`, {
        customerIds,
      });
    }

    // shipper filter
    if (this.checkArrayFilter(shipperIds)) {
      qb.andWhere(`${alias}.shipperId IN (:...shipperIds)`, {
        shipperIds,
      });
    }

    // product filter
    // trong order có lines, lines có productVariant, productVariant có productId
    if (productId || this.checkArrayFilter(productIds)) {
      const productIdsToFilter = productId ? [productId] : productIds;
      qb.andWhere((qb1) => {
        const subQuery = qb1
          .subQuery()
          .select("1")
          .from(OrderLine, "ol")
          .where(`ol.orderId = ${alias}.id`)
          .andWhere("ol.productId IN (:...productIds)")
          .andWhere("ol.deletedAt IS NULL")
          .getQuery();

        return `EXISTS ${subQuery}`;
      }).setParameter("productIds", productIdsToFilter);
    }

    // Lọc theo loại quỹ (tiền mặt / ngân hàng) của phiếu thu chi gắn với đơn
    if (fundType) {
      qb.andWhere(
        `EXISTS (
          SELECT 1 FROM income_expenses fund_ie
          JOIN funds fund_type ON fund_type.id = fund_ie."fundId"
          WHERE fund_ie."orderId" = "${alias}"."id"
            AND fund_ie."deletedAt" IS NULL
            AND fund_type.type = :fundType)`,
        { fundType },
      );
    }

    // fund filter
    if (this.checkArrayFilter(fundIds)) {
      qb.andWhere((qb1) => {
        const subQuery = qb1
          .subQuery()
          .select("1")
          .from(IncomeExpense, "ie")
          .where(`ie.orderId = ${alias}.id`)
          .andWhere("ie.fundId IN (:...fundIds)")
          .andWhere("ie.deletedAt IS NULL")
          .getQuery();

        return `EXISTS ${subQuery}`;
      }).setParameter("fundIds", fundIds);
    }
  }
}
