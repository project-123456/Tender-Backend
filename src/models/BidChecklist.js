
const mongoose = require("mongoose");

const taskSchema = new mongoose.Schema(
  {
    taskId: { type: String, required: true },
    completed: { type: Boolean, default: false },
  },
  { _id: false }
);

const bidChecklistSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    tender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tender",
      required: true,
    },
    tasks: { type: [taskSchema], default: [] },
    status: {
      type: String,
      enum: [
        "Not Started",
        "In Progress",
        "Ready to Submit",
        "Submitted",
      ],
      default: "Not Started",
    },
  },
  { timestamps: true }
);

bidChecklistSchema.index(
  { user: 1, tender: 1 },
  { unique: true }
);

module.exports = mongoose.model("BidChecklist", bidChecklistSchema);
