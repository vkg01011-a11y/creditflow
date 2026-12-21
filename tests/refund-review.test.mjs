import assert from "node:assert/strict";
import test from "node:test";

import {
  isManuallyResolvableReviewCode,
  reviewCodeFromMessage,
} from "../app/domain/refund-review.mjs";

test("recognizes the exact legacy no-merchandise review reason", () => {
  const legacyReason = "The refund contains no merchandise line items. Review it manually before changing store credit.";

  assert.equal(reviewCodeFromMessage(legacyReason), "REFUND_NO_MERCHANDISE_LINES");
  assert.equal(isManuallyResolvableReviewCode(reviewCodeFromMessage(legacyReason)), true);
});

test("recognizes current machine-readable review codes", () => {
  assert.equal(
    reviewCodeFromMessage("TAX_OR_ADJUSTMENT_ONLY_REFUND_NO_LINE_ITEMS: No automatic debit was made."),
    "TAX_OR_ADJUSTMENT_ONLY_REFUND_NO_LINE_ITEMS",
  );
  assert.equal(
    isManuallyResolvableReviewCode("TAX_OR_ADJUSTMENT_ONLY_REFUND_NO_LINE_ITEMS"),
    true,
  );
});

test("does not expose manual resolution for unknown or uncertain outcomes", () => {
  assert.equal(reviewCodeFromMessage("A different legacy message"), null);
  assert.equal(
    isManuallyResolvableReviewCode("MANUAL_DEBIT_OUTCOME_UNCERTAIN"),
    false,
  );
  assert.equal(
    isManuallyResolvableReviewCode("MANUAL_DEBIT_CONFIRMED_RECONCILE"),
    false,
  );
});
