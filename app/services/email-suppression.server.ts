import type { Prisma } from "@prisma/client";

type SuppressionTransaction = Pick<Prisma.TransactionClient, "emailSuppression">;

export function deleteCustomerEmailSuppressions(
  tx: SuppressionTransaction,
  shop: string,
  customerGid: string,
) {
  return tx.emailSuppression.deleteMany({ where: { shop, customerGid } });
}
