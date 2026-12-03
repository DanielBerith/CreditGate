import { round } from "../common/numbers.js";
import { Formats } from "../common/formats.js";
import type { Account } from "../customers/account.js";

export const HoldCodes = ["OverLimit", "AccountOverdue"] as const;
export type HoldCode = (typeof HoldCodes)[number];

export interface HoldReason {
  code: HoldCode;
  message: string;
}

/** Why an order has to be held, given the account without that order. */
export function checkCredit(account: Account, amount: number, overdueDaysAllowed: number): HoldReason[] {
  const reasons: HoldReason[] = [];
  const over = round(amount - account.available);
  if (over > 0) {
    reasons.push({ code: "OverLimit", message: `The order takes the exposure ${Formats.amount(over)} over the credit limit.` });
  }
  const { days, amount: overdue } = account.overdue;
  if (days > overdueDaysAllowed) {
    reasons.push({
      code: "AccountOverdue",
      message: `${Formats.amount(overdue)} is overdue, the oldest by ${days} days where ${overdueDaysAllowed} are allowed.`,
    });
  }
  return reasons;
}
