import Razorpay from "razorpay";
import { validSignature, settlePayment, finishRefund } from "../services/payments.js";
import User from "../models/user.model.js";
import Transaction from "../models/transaction.model.js";
import PRICING_PLANS from "../configs/pricing.json" with { type: "json" };
import { CONFIG } from "../configs/app.config.js";
import {
  cacheGet,
  cacheSet,
  CACHE_KEYS,
  CACHE_TTL,
  invalidateUserCache,
} from "../services/redis.service.js";

function getLiveRazorpayConfig() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    return { ok: false, message: "Live payment keys are not configured." };
  }

  if (!keyId.startsWith("rzp_live_")) {
    return { ok: false, message: "Only Razorpay live keys are allowed." };
  }

  return {
    ok: true,
    keyId,
    keySecret,
  };
}

function getRazorpayClient() {
  const config = getLiveRazorpayConfig();
  if (!config.ok) {
    return config;
  }

  return {
    ok: true,
    keyId: config.keyId,
    keySecret: config.keySecret,
    client: new Razorpay({
      key_id: config.keyId,
      key_secret: config.keySecret,
    }),
  };
}

// Store plans directly in mapping for strict validation
const TOKEN_PLANS = {
  [PRICING_PLANS.starter.id]: {
    tokens: PRICING_PLANS.starter.tokens,
    price: PRICING_PLANS.starter.price,
    name: PRICING_PLANS.starter.name,
  },
  [PRICING_PLANS.pro.id]: {
    tokens: PRICING_PLANS.pro.tokens,
    price: PRICING_PLANS.pro.price,
    name: PRICING_PLANS.pro.name,
  },
};

/**
 * Generates an order for purchasing tokens
 */
export const createOrder = async (req, res) => {
  try {
    const paymentGateway = getRazorpayClient();
    if (!paymentGateway.ok) {
      return res.status(503).json({
        success: false,
        message: paymentGateway.message,
      });
    }

    const { planId } = req.body;
    const userId = req.user.id;

    if (typeof planId !== "string" || !Object.hasOwn(TOKEN_PLANS, planId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid plan selected" });
    }

    const plan = TOKEN_PLANS[planId];

    // Amount in paise (multiply by 100)
    const amountInPaise = plan.price * CONFIG.payments.PAISE_MULTIPLIER;

    const options = {
      amount: amountInPaise,
      currency: CONFIG.payments.CURRENCY,
      receipt: `receipt_${Date.now()}`,
      notes: {
        userId,
        planId,
      },
    };

    const order = await paymentGateway.client.orders.create(options);

    if (!order) {
      return res.status(500).json({
        success: false,
        message: "Failed to process payment creation",
      });
    }

    // Save transaction trace as created
    await Transaction.create({
      user: userId,
      razorpay_order_id: order.id,
      amount: plan.price,
      currency: CONFIG.payments.CURRENCY,
      tokensAdded: plan.tokens,
      planId: planId,
      status: "created",
    });

    res.status(200).json({
      success: true,
      data: {
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        keyId: paymentGateway.keyId,
      },
    });
  } catch (error) {
    console.error("Create Order Error:", error);
    res.status(500).json({
      success: false,
      message: "Server error creating payment order.",
    });
  }
};

const store = { User, Transaction, invalidate: invalidateUserCache };

export async function verifyPayment(req, res) {
  const gateway = getRazorpayClient();
  if (!gateway.ok) return res.status(503).json({ message: gateway.message });
  const { razorpay_order_id: order, razorpay_payment_id: id, razorpay_signature: signature } = req.body;
  if (typeof order !== "string" || typeof id !== "string" ||
      !validSignature(`${order}|${id}`, signature, gateway.keySecret)) {
    return res.status(400).json({ message: "Invalid payment confirmation." });
  }
  try {
    const payment = await gateway.client.payments.fetch(id);
    const user = payment.order_id === order && payment.id === id &&
      await settlePayment(store, payment, req.user.id);
    if (!user) return res.status(409).json({ message: "Payment not confirmed yet. Check billing shortly." });
    res.json({ success: true, tokens: user.tokens, message: "Payment verified." });
  } catch {
    res.status(503).json({ message: "Payment confirmation unavailable. Check billing shortly." });
  }
}

export async function paymentWebhook(req, res) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return res.sendStatus(503);
  if (!Buffer.isBuffer(req.body) || !validSignature(req.body, req.get("x-razorpay-signature"), secret)) {
    return res.sendStatus(400);
  }
  let event;
  try { event = JSON.parse(req.body.toString("utf8")); } catch { return res.sendStatus(400); }
  if (["payment.captured", "order.paid"].includes(event.event)) {
    const payment = event.payload?.payment?.entity;
    if (!payment?.order_id) return res.sendStatus(400);
    await settlePayment(store, payment);
  } else if (["refund.processed", "refund.failed"].includes(event.event)) {
    const refund = event.payload?.refund?.entity;
    if (!refund?.payment_id) return res.sendStatus(400);
    const tx = await Transaction.findOne({ razorpay_payment_id: refund.payment_id, status: "refunding" });
    if (tx && (!tx.refund_id || tx.refund_id === refund.id)) await finishRefund(store, tx, refund);
  }
  res.sendStatus(200);
}

export async function requestRefund(req, res) {
  const gateway = getRazorpayClient();
  if (!gateway.ok) return res.status(503).json({ message: gateway.message });
  const { transactionId } = req.body;
  if (typeof transactionId !== "string" || !/^[a-f0-9]{24}$/i.test(transactionId)) {
    return res.status(400).json({ message: "Invalid transaction." });
  }
  const tx = await Transaction.findOneAndUpdate({
    _id: transactionId, user: req.user.id, status: "success",
    updatedAt: { $gte: new Date(Date.now() - CONFIG.payments.REFUND_WINDOW_MS) },
  }, { $set: { status: "refunding" }, $unset: { refund_id: 1 } }, { timestamps: false, new: true });
  if (!tx) return res.status(409).json({ message: "Refund unavailable or outside the one-minute window." });

  const pending = { _id: tx._id, status: "refunding" };
  const user = await User.findOneAndUpdate({
    _id: tx.user, tokens: { $gte: tx.tokensAdded }, refundHolds: { $ne: tx.razorpay_order_id },
  }, {
    $inc: { tokens: -tx.tokensAdded }, $addToSet: { refundHolds: tx.razorpay_order_id },
  }, { new: true });
  if (!user) {
    await Transaction.updateOne(pending, { status: "success" }, { timestamps: false });
    return res.status(400).json({ message: "Insufficient tokens for refund." });
  }
  await invalidateUserCache(tx.user);
  const amount = tx.amount * CONFIG.payments.PAISE_MULTIPLIER;
  let refund;
  try {
    refund = await gateway.client.payments.refund(tx.razorpay_payment_id, { amount, speed: "normal" });
  } catch (error) {
    // A timeout is ambiguous. Keep the hold until the provider confirms the outcome.
    if (error.statusCode === 400) {
      await finishRefund(store, tx, { status: "failed", payment_id: tx.razorpay_payment_id, amount });
      return res.status(400).json({ message: "Refund declined. Tokens restored." });
    }
    return res.status(503).json({ message: "Refund awaiting confirmation. Check billing shortly." });
  }
  await Transaction.updateOne(pending, { refund_id: refund.id }, { timestamps: false });
  await finishRefund(store, tx, refund);
  if (refund.status === "failed") return res.status(409).json({ message: "Refund failed. Tokens restored." });
  res.json({ success: true, tokens: user.tokens, message: "Refund requested." });
}

/**
 * Get User's Current Token Balance & History
 */
export const getUserTokens = async (req, res) => {
  try {
    const userId = req.user.id;
    const cacheKey = CACHE_KEYS.userTokens(userId);

    let result = await cacheGet(cacheKey);

    if (!result) {
      const user = await User.findById(userId).select("tokens");
      const transactions = await Transaction.find({ user: userId }).select("-razorpay_signature").sort({
        createdAt: -1,
      });

      result = {
        success: true,
        tokens: user.tokens,
        transactions: transactions,
      };

      await cacheSet(cacheKey, result, CACHE_TTL.USER_TOKENS);
    }

    res.status(200).json(result);
  } catch (error) {
    console.error("Get Tokens Error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to fetch tokens data." });
  }
};
