import mongoose from "mongoose";

const taskSchema = new mongoose.Schema({
  date: { type: String, required: true },
  topic: { type: String, required: true, maxlength: 120 },
  exercise: { type: String, required: true, maxlength: 1200 },
  done: { type: Boolean, default: false },
});

const targetSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  report: { type: mongoose.Schema.Types.ObjectId, ref: "InterviewReport" },
  role: { type: String, required: true, maxlength: 150 },
  company: { type: String, maxlength: 120 },
  jobDescription: { type: String, required: true, maxlength: 5000 },
  interviewDate: String,
  minutes: { type: Number, min: 10, max: 60 },
  source: { type: String, enum: ["ai", "guided"] },
  tasks: [taskSchema],
}, { timestamps: true });

targetSchema.index({ user: 1, updatedAt: -1 });
export default mongoose.model("Target", targetSchema);
