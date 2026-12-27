import User from "../models/user.model.js";

export async function charge(user, cost, record) {
  const balance = await User.findOneAndUpdate(
    { _id: user._id, tokens: { $gte: cost } },
    { $inc: { tokens: -cost } },
    { new: true },
  ).select("tokens");
  if (!balance) {
    await record.deleteOne();
    return false;
  }
  user.tokens = balance.tokens;
  return true;
}
