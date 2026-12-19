import mongoose from "mongoose";

const paymentSchema = new mongoose.Schema(
  {
    payload: {
      type: Object,
      required: true,
    },
    paymentId: {
      type: String,
      // Required for Razorpay and manual; optional for Cashfree
      required: function () {
        return this.paymentGateway === "razorpay" || this.isManualPayment === true;
      },
      unique: true,
      sparse: true,
    },
    orderId: {
      type: String,
      required: true,
    },
    signature: {
      type: String,
      // Only required for Razorpay
      required: function () {
        return this.paymentGateway === "razorpay" && !this.isManualPayment;
      },
    },
    paymentGateway: {
      type: String,
      enum: ["razorpay", "cashfree", "manual"],
      default: "cashfree",
      index: true,
    },
    // Cashfree-specific fields
    cashfreeOrderId: {
      type: String,
      sparse: true,
      index: true,
    },
    cashfreePaymentSessionId: {
      type: String,
    },
    cashfreePaymentId: {
      type: String,
      sparse: true,
      index: true,
    },
    // Payment status
    paymentStatus: {
      type: String,
      enum: ["PENDING", "PAID", "FAILED", "CANCELLED"],
      default: "PAID",
      index: true,
    },
    // Course payment config reference
    coursePaymentConfigId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CoursePaymentConfig",
      sparse: true,
    },
    // Easy Split tracking
    splitStatus: {
      type: String,
      enum: ["NOT_REQUIRED", "PENDING", "SUCCESS", "FAILED"],
      default: "NOT_REQUIRED",
    },
    cashfreeSplitId: { type: String, sparse: true },
    cashfreeVendorId: { type: String, sparse: true },
    splitError: { type: String },
    splitAttempts: { type: Number, default: 0 },
    splitLastAttemptAt: { type: Date },
    // Manual payment
    isManualPayment: {
      type: Boolean,
      default: false,
    },
    manualPaymentDetails: {
      paymentMode: {
        type: String,
        enum: ["cash", "cheque", "bank_transfer", "dd", "upi", "other"],
      },
      referenceNumber: String,
      paymentDate: Date,
      remarks: String,
      recordedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
      recordedAt: Date,
    },
    // Reversal
    isReversed: {
      type: Boolean,
      default: false,
    },
    reversalDetails: {
      reversedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
      reversedAt: Date,
      reason: String,
    },
    // Business references
    applicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "application",
      index: true,
    },
    studentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Student",
      index: true,
    },
    feeStructureId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "FeeStructure",
      index: true,
    },
    academicYear: {
      type: String,
      index: true,
    },
    paymentType: {
      type: String,
      enum: ["application", "student_fee", "atkt", "revaluation"],
      required: true,
      default: "application",
    },
    revalApplicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RevalApplication",
      index: true,
    },
    atktFormId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ATKTForm",
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    installmentNumber: Number,
    isFullPayment: {
      type: Boolean,
      default: false,
    },
    amount: Number,
    dueDate: Date,
    lastReminderSent: Date,
    remindersSent: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true },
);

paymentSchema.index({ studentId: 1, feeStructureId: 1, paymentType: 1 });
paymentSchema.index({ paymentType: 1, isReversed: 1 });
paymentSchema.index({ createdAt: -1 });
paymentSchema.index({ isManualPayment: 1 });
paymentSchema.index({ cashfreeOrderId: 1, paymentGateway: 1 });
paymentSchema.index({ paymentGateway: 1, paymentStatus: 1 });
paymentSchema.index({ splitStatus: 1, paymentStatus: 1 });

const paymentModel = mongoose.model("payment", paymentSchema);

export default paymentModel;