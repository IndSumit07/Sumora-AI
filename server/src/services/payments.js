import crypto from "node:crypto";
import { CONFIG } from "../configs/app.config.js";

export function validSignature(body, signature, secret) {
  if (!secret || typeof signature !== "string" || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = crypto.createHmac("sha256", secret).update(body).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

// Browser confirmation and signed webhooks may arrive in any order. An order
// marker makes replay safe even after a crash between the two document writes.
export async function settlePayment({ User, Transaction, invalidate }, payment, owner) {
  if (!payment?.order_id || !payment.id || payment.status !== "captured") return null;
  const tx = await Transaction.findOne({
    razorpay_order_id: payment.order_id, ...(owner && { user: owner }),
  });
  if (!tx || payment.currency !== tx.currency ||
      payment.amount !== tx.amount * CONFIG.payments.PAISE_MULTIPLIER) return null;
  if (["refunded", "refunding"].includes(tx.status)) return null;
  if (tx.status === "success" && tx.razorpay_payment_id !== payment.id) return null;
  if (tx.status !== "success") {
    await User.updateOne(
      { _id: tx.user, creditedOrders: { $ne: payment.order_id } },
      { $inc: { tokens: tx.tokensAdded }, $addToSet: { creditedOrders: payment.order_id } },
    );
    if (!await User.exists({ _id: tx.user, creditedOrders: payment.order_id })) return null;
    await Transaction.updateOne(
      { _id: tx._id, status: { $in: ["created", "failed"] } },
      { $set: { status: "success", razorpay_payment_id: payment.id } },
    );
  }
  await invalidate(tx.user);
  return User.findById(tx.user).select("tokens");
}

export async function finishRefund({ User, Transaction, invalidate }, tx, refund) {
  if (!tx || refund.payment_id !== tx.razorpay_payment_id ||
      refund.amount !== tx.amount * CONFIG.payments.PAISE_MULTIPLIER ||
      !["processed", "failed"].includes(refund.status)) return;
  const failed = refund.status === "failed";
  await User.updateOne({ _id: tx.user, refundHolds: tx.razorpay_order_id }, {
    $pull: { refundHolds: tx.razorpay_order_id },
    ...(failed && { $inc: { tokens: tx.tokensAdded } }),
  });
  await Transaction.updateOne({ _id: tx._id, status: "refunding" },
    { $set: { status: failed ? "success" : "refunded", refund_id: refund.id } },
    { timestamps: false });
  await invalidate(tx.user);
}
