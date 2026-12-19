import mongoose from "mongoose";

const coursePaymentConfigSchema = new mongoose.Schema(
  {
    courseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Program",
      required: true,
      unique: true,
      index: true,
    },
    courseName: {
      type: String,
      required: true,
      trim: true,
    },
    paymentGateway: {
      type: String,
      enum: ["cashfree"],
      default: "cashfree",
    },
    cashfreeVendorId: {
      type: String,
      required: true,
      trim: true,
      // This is the Vendor ID created in Cashfree Dashboard
      // Do NOT store bank account numbers here
    },
    // Optional: settlement cycle reference (for documentation)
    settlementCycle: {
      type: String,
      trim: true,
    },
    active: {
      type: Boolean,
      default: true,
      index: true,
    },
    remarks: {
      type: String,
      trim: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
  },
  { timestamps: true },
);

// Compound index for lookups
coursePaymentConfigSchema.index({ courseId: 1, active: 1 });
coursePaymentConfigSchema.index({ cashfreeVendorId: 1 });

// Static method to find active config by course
coursePaymentConfigSchema.statics.findByCourse = async function (courseId) {
  return this.findOne({ courseId, active: true });
};

// Static method to find active config by course name
coursePaymentConfigSchema.statics.findByCourseName = async function (courseName) {
  return this.findOne({ courseName, active: true });
};

const CoursePaymentConfig = mongoose.model(
  "CoursePaymentConfig",
  coursePaymentConfigSchema,
);

export default CoursePaymentConfig;