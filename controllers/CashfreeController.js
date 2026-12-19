import crypto from "crypto";
import mongoose from "mongoose";
import cashfreeService from "../services/CashfreeService.js";
import paymentModel from "../models/paymentModel.js";
import studentModel from "../models/studentModel.js";
import userModel from "../models/userModel.js";
import applicationModel from "../models/applicationModel.js";
import programModel from "../models/programModel.js";
import FeeStructure from "../models/feeStructureModel.js";
import InstallmentSettings from "../models/installmentSettingsModel.js";
import CoursePaymentConfig from "../models/coursePaymentConfigModel.js";
import ATKTForm from "../models/atktFormModel.js";
import RevalApplication from "../models/revalApplicationModel.js";
import { createUnifiedReceipt } from "./ReceiptController.js";

const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
const backendUrl = process.env.BACKEND_URL || "http://localhost:5000";

const findProgramByAnyCourseField = async (courseName) => {
  if (!courseName) return null;
  const trimmed = String(courseName).trim();
  if (!trimmed) return null;

  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // 1) Exact match
  let program = await programModel.findOne({ programName: trimmed });
  if (program) return program;

  // 2) Case-insensitive match
  program = await programModel.findOne({
    programName: { $regex: `^${escaped}$`, $options: "i" },
  });
  return program;
};

const resolveVendorForStudent = async (student) => {
  // Students store it as academicDetails.program in current schema.
  // Older docs may have academicDetails.course or a top-level course.
  const courseName =
    student.academicDetails?.program ||
    student.academicDetails?.course ||
    student.course;

  if (!courseName) {
    throw new Error(
      "Student course not found. Please update the student's academic details."
    );
  }

  const program = await findProgramByAnyCourseField(courseName);
  if (!program) {
    throw new Error(`Program not found for course: "${courseName}"`);
  }

  const config = await CoursePaymentConfig.findOne({
    courseId: program._id,
    active: true,
  });
  if (!config) {
    throw new Error(`Payment not configured for: ${program.programName}`);
  }

  return { program, config, vendorId: config.cashfreeVendorId };
};

const resolveVendorForApplication = async (application) => {
  // Applications may store it as course, program, or courseName.
  const courseName =
    application.course ||
    application.program ||
    application.courseName;

  if (!courseName) {
    throw new Error("Application course not found.");
  }

  const program = await findProgramByAnyCourseField(courseName);
  if (!program) {
    throw new Error(`Program not found for course: "${courseName}"`);
  }

  const config = await CoursePaymentConfig.findOne({
    courseId: program._id,
    active: true,
  });
  if (!config) {
    throw new Error(`Payment not configured for: ${program.programName}`);
  }

  return { program, config, vendorId: config.cashfreeVendorId };
};

const normalizePhoneForCashfree = (rawPhone) => {
  if (!rawPhone) return "";
  const digits = String(rawPhone).replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  if (digits.length >= 10 && digits.length <= 15) {
    return digits;
  }
  return "";
};

const resolveCustomerDetails = async (record, fallbackUserId = null) => {
  const details = record?.studentDetails || {};
  const family = record?.familyBackground || {};

  const customerName =
    [details.firstName, details.lastName].filter(Boolean).join(" ").trim() ||
    "Student";

  let customerEmail = [
    details.emailAddress,
    details.email,
    family.fatherEmail,
    family.motherEmail,
  ]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .find(Boolean);

  let customerPhone = [
    details.studentMobileNumber,
    details.mobile,
    family.fatherMobileNo,
    family.motherMobileNo,
  ]
    .map(normalizePhoneForCashfree)
    .find(Boolean);

  if (!customerPhone || !customerEmail) {
    const userId = fallbackUserId || record?.loginStudentId;
    if (userId && mongoose.Types.ObjectId.isValid(userId)) {
      const user = await userModel.findById(userId).select("email mobile");
      if (!customerEmail && user?.email) {
        customerEmail = String(user.email).trim();
      }
      if (!customerPhone && user?.mobile) {
        customerPhone = normalizePhoneForCashfree(user.mobile);
      }
    }
  }

  return {
    customerName,
    customerEmail: customerEmail || undefined,
    customerPhone,
  };
};

// ============================================================
// CREATE CASHFREE STUDENT FEE ORDER
// ============================================================
export const createCashfreeStudentFeeOrder = async (req, res) => {
  try {
    const { feeStructureId, installmentNumber, isFullPayment, academicYear } = req.body;
    const loginStudentId = req.user.studentId;

    const student = await studentModel.findById(loginStudentId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student not found" });
    }

    const feeStructure = await FeeStructure.findById(feeStructureId);
    if (!feeStructure) {
      return res.status(404).json({ success: false, message: "Fee structure not found" });
    }

    if (feeStructure.batch.id.toString() !== student.academicDetails.batch.id.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized access to fee structure" });
    }

    // Calculate amount from database (NEVER trust frontend)
    let amount;
    if (isFullPayment) {
      amount = feeStructure.totalAmount;
    } else {
      if (feeStructure.paymentStructure?.allowInstallments && feeStructure.paymentStructure?.installments?.length > 0) {
        const installment = feeStructure.paymentStructure.installments.find(
          (inst) => inst.installmentNumber === installmentNumber
        );
        if (!installment) {
          return res.status(400).json({ success: false, message: "Invalid installment number" });
        }
        amount = installment.amount;
      } else {
        const installmentSettings = await InstallmentSettings.getSettingsForProgram(null);
        if (!installmentSettings || !installmentSettings.isEnabled || !installmentSettings.applicableToStudentFees) {
          return res.status(400).json({ success: false, message: "Installment payments are not available for student fees." });
        }
        const defaultPlan = installmentSettings.installmentPlans.find((plan) => plan.isDefault) || installmentSettings.installmentPlans[0];
        if (!defaultPlan) {
          return res.status(400).json({ success: false, message: "No installment plans configured for student fees." });
        }
        const installmentBreakdown = defaultPlan.breakdown.find((b) => b.installmentNumber === installmentNumber);
        if (!installmentBreakdown) {
          return res.status(400).json({ success: false, message: `Invalid installment number. Available: ${defaultPlan.breakdown.map((b) => b.installmentNumber).join(", ")}` });
        }
        amount = Math.round((feeStructure.totalAmount * installmentBreakdown.percentage) / 100);
      }
    }

    // Resolve course → vendor (backend decides, NOT frontend)
    let coursePaymentConfig;
    try {
      const result = await resolveVendorForStudent(student);
      coursePaymentConfig = result.config;
    } catch (configError) {
      return res.status(400).json({ success: false, message: configError.message });
    }

    // Check for duplicate pending order
    const existingPending = await paymentModel.findOne({
      studentId: student._id,
      feeStructureId: feeStructureId,
      academicYear: academicYear,
      installmentNumber: installmentNumber || null,
      paymentType: "student_fee",
      paymentStatus: "PENDING",
      paymentGateway: "cashfree",
    });

    if (existingPending && existingPending.cashfreePaymentSessionId) {
      const orderAge = Date.now() - new Date(existingPending.createdAt).getTime();
      if (orderAge < 30 * 60 * 1000) {
        return res.status(200).json({
          success: true,
          data: {
            orderId: existingPending.cashfreeOrderId,
            paymentSessionId: existingPending.cashfreePaymentSessionId,
            amount: existingPending.amount,
            environment: cashfreeService.environment,
            isExisting: true,
          },
        });
      }
    }

    const { customerName, customerEmail, customerPhone } =
      await resolveCustomerDetails(student, req.user.userId);

    if (!customerPhone) {
      return res.status(400).json({
        success: false,
        message:
          "Student mobile number is missing or invalid. Please update your profile phone number before making a payment.",
      });
    }

    const cfOrderId = cashfreeService.generateOrderId("FEE");

    const orderResult = await cashfreeService.createOrder({
      orderId: cfOrderId,
      amount: amount,
      customerId: student._id.toString(),
      customerName,
      customerEmail,
      customerPhone,
      returnUrl: `${backendUrl}/api/payments/cashfree/verify?order_id={order_id}`,
      notifyUrl: `${backendUrl}/api/payments/cashfree/webhook`,
      notes: {
        paymentType: "student_fee",
        studentId: student._id.toString(),
        feeStructureId: feeStructureId,
        academicYear: academicYear,
        installmentNumber: installmentNumber?.toString() || null,
        isFullPayment: isFullPayment.toString(),
      },
    });

    if (!orderResult.success) {
      return res.status(500).json({ success: false, message: "Failed to create payment order", error: orderResult.error?.message });
    }

    const paymentRecord = await paymentModel.create({
      payload: orderResult.data,
      paymentId: `cf_pending_${cfOrderId}`,
      orderId: cfOrderId,
      cashfreeOrderId: cfOrderId,
      cashfreePaymentSessionId: orderResult.data.payment_session_id,
      paymentGateway: "cashfree",
      paymentStatus: "PENDING",
      studentId: student._id,
      feeStructureId: feeStructureId,
      academicYear: academicYear,
      installmentNumber: installmentNumber || null,
      isFullPayment: isFullPayment || false,
      paymentType: "student_fee",
      amount: amount,
      coursePaymentConfigId: coursePaymentConfig._id,
    });

    return res.status(200).json({
      success: true,
      data: {
        orderId: cfOrderId,
        paymentSessionId: orderResult.data.payment_session_id,
        amount: amount,
        environment: cashfreeService.environment,
        student: {
          _id: student._id,
          name: customerName,
          studentId: student.studentId,
          email: customerEmail || "",
          mobile: customerPhone,
        },
      },
    });
  } catch (error) {
    console.error("Error creating Cashfree student fee order:", error.response?.data || error);
    res.status(500).json({
      success: false,
      message: "Failed to create payment order",
      error: error.response?.data?.message || error.message,
    });
  }
};

// ============================================================
// CREATE CASHFREE APPLICATION FEE ORDER
// ============================================================
export const createCashfreeApplicationFeeOrder = async (req, res) => {
  try {
    const { applicationId, installmentNumber, isFullPayment } = req.body;
    const loginStudentId = req.user.studentId;
    const loginUserId = req.user.userId;

    let student = null;
    if (loginStudentId) {
      student = await studentModel.findById(loginStudentId);
    }

    const application = await applicationModel.findById(applicationId);
    if (!application) {
      return res.status(404).json({ success: false, message: "Application not found" });
    }

    const effectiveUserId = student?.loginStudentId || loginUserId;
    if (application.loginStudentId && effectiveUserId && application.loginStudentId.toString() !== effectiveUserId.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized access to application" });
    }

    // Resolve program once (used for both vendor lookup and fee calculation)
    let resolved;
    try {
      resolved = await resolveVendorForApplication(application);
    } catch (configError) {
      return res.status(400).json({ success: false, message: configError.message });
    }
    const coursePaymentConfig = resolved.config;
    const program = resolved.program;

    if (typeof program.applicationFee !== "number") {
      return res.status(400).json({ success: false, message: "Application fee not set for this course." });
    }

    const totalFee = program.applicationFee + (program.developmentFee || 0);

    let amount;
    if (isFullPayment) {
      amount = totalFee;
    } else {
      const installmentSettings = await InstallmentSettings.getSettingsForProgram(program._id);
      if (!installmentSettings || !installmentSettings.isEnabled || !installmentSettings.applicableToApplicationFees) {
        return res.status(400).json({ success: false, message: "Installment payments are not available for this course." });
      }
      const defaultPlan = installmentSettings.installmentPlans.find((plan) => plan.isDefault) || installmentSettings.installmentPlans[0];
      if (!defaultPlan) {
        return res.status(400).json({ success: false, message: "No installment plans configured for this course." });
      }
      const installmentBreakdown = defaultPlan.breakdown.find((b) => b.installmentNumber === installmentNumber);
      if (!installmentBreakdown) {
        return res.status(400).json({ success: false, message: `Invalid installment number. Available: ${defaultPlan.breakdown.map((b) => b.installmentNumber).join(", ")}` });
      }
      amount = Math.round((totalFee * installmentBreakdown.percentage) / 100);
    }

    const { customerName, customerEmail, customerPhone } =
      await resolveCustomerDetails(application, effectiveUserId);

    if (!customerPhone) {
      return res.status(400).json({
        success: false,
        message:
          "Applicant mobile number is missing or invalid. Please update your mobile number before making a payment.",
      });
    }

    const cfOrderId = cashfreeService.generateOrderId("APP");

    const orderResult = await cashfreeService.createOrder({
      orderId: cfOrderId,
      amount: amount,
      customerId: application._id.toString(),
      customerName,
      customerEmail,
      customerPhone,
      returnUrl: `${backendUrl}/api/payments/cashfree/verify?order_id={order_id}`,
      notifyUrl: `${backendUrl}/api/payments/cashfree/webhook`,
      notes: {
        paymentType: "application",
        applicationId: application._id.toString(),
        installmentNumber: installmentNumber?.toString() || null,
        isFullPayment: isFullPayment.toString(),
        studentName: customerName,
      },
    });

    if (!orderResult.success) {
      return res.status(500).json({ success: false, message: "Failed to create payment order", error: orderResult.error?.message });
    }

    const paymentRecord = await paymentModel.create({
      payload: orderResult.data,
      paymentId: `cf_pending_${cfOrderId}`,
      orderId: cfOrderId,
      cashfreeOrderId: cfOrderId,
      cashfreePaymentSessionId: orderResult.data.payment_session_id,
      paymentGateway: "cashfree",
      paymentStatus: "PENDING",
      applicationId: application._id,
      userId: effectiveUserId,
      installmentNumber: installmentNumber || null,
      isFullPayment: isFullPayment || false,
      paymentType: "application",
      amount: amount,
      coursePaymentConfigId: coursePaymentConfig._id,
    });

    return res.status(200).json({
      success: true,
      data: {
        orderId: cfOrderId,
        paymentSessionId: orderResult.data.payment_session_id,
        amount: amount,
        environment: cashfreeService.environment,
        student: {
          name: customerName,
          email: customerEmail || "",
          mobile: customerPhone,
        },
      },
    });
  } catch (error) {
    console.error("Error creating Cashfree application order:", error.response?.data || error);
    res.status(500).json({
      success: false,
      message: "Failed to create payment order",
      error: error.response?.data?.message || error.message,
    });
  }
};

// ============================================================
// VERIFY CASHFREE PAYMENT (after redirect)
// ============================================================
export const verifyCashfreePayment = async (req, res) => {
  try {
    const { order_id } = req.query;
    if (!order_id) {
      return res.redirect(`${frontendUrl}/payment-failed?reason=Order ID missing`);
    }

    const paymentRecord = await paymentModel.findOne({
      cashfreeOrderId: order_id,
      paymentGateway: "cashfree",
    });

    if (!paymentRecord) {
      return res.redirect(`${frontendUrl}/payment-failed?reason=Payment record not found`);
    }

    if (paymentRecord.paymentStatus === "PAID") {
      return redirectToSuccess(paymentRecord, res);
    }

    const orderResult = await cashfreeService.getOrder(order_id);
    if (!orderResult.success) {
      return res.redirect(`${frontendUrl}/payment-failed?reason=Unable to verify payment`);
    }

    const orderData = orderResult.data;

    if (orderData.order_status !== "PAID") {
      await paymentModel.findByIdAndUpdate(paymentRecord._id, {
        paymentStatus: orderData.order_status === "EXPIRED" ? "CANCELLED" : "FAILED",
        payload: { ...paymentRecord.payload, verificationResponse: orderData },
      });
      return res.redirect(`${frontendUrl}/payment-failed?reason=Payment ${orderData.order_status.toLowerCase()}`);
    }

    const paymentsResult = await cashfreeService.getOrderPayments(order_id);
    if (!paymentsResult.success || !paymentsResult.data?.length) {
      return res.redirect(`${frontendUrl}/payment-failed?reason=Payment details not found`);
    }

    const paymentData = paymentsResult.data[0];

    const result = await processSuccessfulCashfreePayment(paymentRecord, orderData, paymentData);
    if (!result.success) {
      return res.redirect(`${frontendUrl}/payment-failed?reason=${encodeURIComponent(result.error)}`);
    }

    return redirectToSuccess(paymentRecord, res);
  } catch (error) {
    console.error("Cashfree payment verification error:", error);
    return res.redirect(`${frontendUrl}/payment-failed?reason=${encodeURIComponent("Server error: " + error.message)}`);
  }
};

const redirectToSuccess = (paymentRecord, res) => {
  switch (paymentRecord.paymentType) {
    case "student_fee":
    case "application":
      return res.redirect(`${frontendUrl}/payment-success`);
    case "atkt":
      return res.redirect(`${frontendUrl}/student/atkt-form?payment_status=success`);
    case "revaluation":
      return res.redirect(`${frontendUrl}/student/revaluation?payment_status=success`);
    default:
      return res.redirect(`${frontendUrl}/payment-success`);
  }
};

// ============================================================
// PROCESS SUCCESSFUL PAYMENT (idempotent)
// ============================================================
const processSuccessfulCashfreePayment = async (paymentRecord, orderData, paymentData) => {
  try {
    const currentRecord = await paymentModel.findById(paymentRecord._id);
    if (currentRecord.paymentStatus === "PAID") {
      return { success: true, alreadyProcessed: true, payment: currentRecord };
    }

    const updatedPayment = await paymentModel.findByIdAndUpdate(
      paymentRecord._id,
      {
        paymentId: paymentData.cf_payment_id,
        paymentStatus: "PAID",
        payload: { ...paymentRecord.payload, orderDetails: orderData, paymentDetails: paymentData },
      },
      { new: true }
    );

    await triggerPostPaymentLogic(updatedPayment, paymentData);
    await triggerEasySplit(updatedPayment);

    return { success: true, payment: updatedPayment };
  } catch (error) {
    console.error("Error processing successful Cashfree payment:", error);
    return { success: false, error: error.message };
  }
};

const triggerPostPaymentLogic = async (payment, paymentData) => {
  try {
    switch (payment.paymentType) {
      case "student_fee":
        await createUnifiedReceipt(payment._id, "student_fee");
        break;
      case "application": {
        const totalInstallments = await paymentModel.countDocuments({
          applicationId: payment.applicationId,
          paymentType: "application",
          paymentStatus: "PAID",
        });
        const application = await applicationModel.findById(payment.applicationId);
        if (application) {
          const courseName =
            application.course ||
            application.program ||
            application.courseName;
          const program = await findProgramByAnyCourseField(courseName);
          const expectedInstallments = payment.isFullPayment ? 1 : (program?.numberOfInstallments || 2);
          if (payment.isFullPayment || totalInstallments >= expectedInstallments) {
            await applicationModel.findByIdAndUpdate(payment.applicationId, { paymentStatus: "paid" });
          } else if (totalInstallments > 0) {
            await applicationModel.findByIdAndUpdate(payment.applicationId, { paymentStatus: "partial" });
          }
        }
        await createUnifiedReceipt(payment._id, "application");
        break;
      }
      case "atkt":
        if (payment.atktFormId) {
          await ATKTForm.findByIdAndUpdate(payment.atktFormId, {
            paymentStatus: "paid",
            amount: payment.amount,
            paymentRef: payment._id,
            paidAt: new Date(),
          });
          await createUnifiedReceipt(payment._id, "atkt");
        }
        break;
      case "revaluation":
        if (payment.revalApplicationId) {
          await RevalApplication.findByIdAndUpdate(payment.revalApplicationId, {
            paymentStatus: "paid",
            amount: payment.amount,
            paymentRef: payment._id,
            paidAt: new Date(),
          });
          await createUnifiedReceipt(payment._id, "revaluation");
        }
        break;
      default:
        break;
    }
  } catch (error) {
    console.error(`Error in post-payment logic for ${payment._id}:`, error);
  }
};

// ============================================================
// EASY SPLIT (Course → Vendor Settlement)
// ============================================================
const triggerEasySplit = async (payment) => {
  try {
    if (payment.paymentGateway !== "cashfree" || !payment.coursePaymentConfigId) {
      return;
    }

    const config = await CoursePaymentConfig.findById(payment.coursePaymentConfigId);
    if (!config || !config.cashfreeVendorId) {
      console.log(`No vendor configured for payment ${payment._id}`);
      return;
    }

    await paymentModel.findByIdAndUpdate(payment._id, {
      splitStatus: "PENDING",
      cashfreeVendorId: config.cashfreeVendorId,
      splitAttempts: (payment.splitAttempts || 0) + 1,
      splitLastAttemptAt: new Date(),
    });

    console.log(`Creating Easy Split for order ${payment.cashfreeOrderId} to vendor ${config.cashfreeVendorId}`);

    const splitResult = await cashfreeService.createSplitAfterPayment(
      payment.cashfreeOrderId,
      [{ vendorId: config.cashfreeVendorId, amount: payment.amount }]
    );

    if (splitResult.success) {
      await paymentModel.findByIdAndUpdate(payment._id, {
        splitStatus: "SUCCESS",
        cashfreeSplitId: splitResult.data?.cf_split_id || splitResult.data?.split_id || null,
        "payload.splitDetails": splitResult.data,
      });
      console.log(`Easy Split successful for ${payment.cashfreeOrderId}`);
    } else {
      await paymentModel.findByIdAndUpdate(payment._id, {
        splitStatus: "FAILED",
        splitError: splitResult.error?.message || "Split API error",
      });
      console.error(`Easy Split failed for ${payment.cashfreeOrderId}:`, splitResult.error);
    }
  } catch (error) {
    console.error(`Error in Easy Split for payment ${payment._id}:`, error);
    await paymentModel.findByIdAndUpdate(payment._id, {
      splitStatus: "FAILED",
      splitError: error.message,
    }).catch(() => {});
  }
};

// ============================================================
// CASHFREE WEBHOOK HANDLER
// ============================================================
export const handleCashfreeWebhook = async (req, res) => {
  try {
    const signature = req.headers["x-webhook-signature"];
    const timestamp = req.headers["x-webhook-timestamp"];
    const rawBody = req.rawBody;

    if (!signature || !timestamp || !rawBody) {
      console.error("Missing webhook headers or raw body");
      return res.status(400).send("Missing required headers");
    }

    const isValid = cashfreeService.verifyWebhookSignature(timestamp, rawBody, signature);
    if (!isValid) {
      console.error("Webhook signature verification failed");
      return res.status(400).send("Invalid signature");
    }

    const event = req.body;
    const eventType = event.type;

    console.log(`Cashfree webhook received: ${eventType}`);

    if (eventType === "PAYMENT_SUCCESS_WEBHOOK" || eventType === "ORDER_PAID") {
      const orderData = event.data?.order;
      const paymentData = event.data?.payment;

      if (!orderData?.order_id) {
        return res.status(200).json({ received: true });
      }

      const paymentRecord = await paymentModel.findOne({
        cashfreeOrderId: orderData.order_id,
        paymentGateway: "cashfree",
      });

      if (!paymentRecord) {
        console.error(`Payment record not found for order: ${orderData.order_id}`);
        return res.status(200).json({ received: true });
      }

      await processSuccessfulCashfreePayment(paymentRecord, orderData, paymentData);
    }

    if (eventType === "PAYMENT_FAILED_WEBHOOK") {
      const orderData = event.data?.order;
      if (orderData?.order_id) {
        await paymentModel.findOneAndUpdate(
          { cashfreeOrderId: orderData.order_id, paymentGateway: "cashfree" },
          { paymentStatus: "FAILED", payload: event }
        );
      }
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    console.error("Cashfree webhook error:", error);
    return res.status(200).json({ received: true, error: error.message });
  }
};

// ============================================================
// GET PAYMENT STATUS
// ============================================================
export const getCashfreePaymentStatus = async (req, res) => {
  try {
    const { orderId } = req.params;

    const paymentRecord = await paymentModel.findOne({
      cashfreeOrderId: orderId,
      paymentGateway: "cashfree",
    });

    if (!paymentRecord) {
      return res.status(404).json({ success: false, message: "Payment record not found" });
    }

    return res.status(200).json({
      success: true,
      data: {
        orderId: paymentRecord.cashfreeOrderId,
        paymentStatus: paymentRecord.paymentStatus,
        splitStatus: paymentRecord.splitStatus,
        amount: paymentRecord.amount,
        paymentType: paymentRecord.paymentType,
        createdAt: paymentRecord.createdAt,
        paidAt: paymentRecord.paymentStatus === "PAID" ? paymentRecord.updatedAt : null,
      },
    });
  } catch (error) {
    console.error("Error fetching Cashfree payment status:", error);
    res.status(500).json({ success: false, message: "Internal server error", error: error.message });
  }
};

// ============================================================
// COURSE PAYMENT CONFIG APIs (Admin only)
// ============================================================
export const getCoursePaymentConfig = async (req, res) => {
  try {
    const { courseId } = req.params;

    const config = await CoursePaymentConfig.findOne({ courseId, active: true });

    if (!config) {
      return res.status(404).json({ success: false, message: "Payment configuration not found for this course" });
    }

    return res.status(200).json({
      success: true,
      data: {
        courseId: config.courseId,
        courseName: config.courseName,
        paymentGateway: config.paymentGateway,
        hasVendorConfigured: !!config.cashfreeVendorId,
        active: config.active,
      },
    });
  } catch (error) {
    console.error("Error fetching course payment config:", error);
    res.status(500).json({ success: false, message: "Internal server error", error: error.message });
  }
};

export const upsertCoursePaymentConfig = async (req, res) => {
  try {
    const { courseId, courseName, cashfreeVendorId, settlementCycle, active } = req.body;
    const adminUserId = req.user.userId;

    if (!courseId || !courseName || !cashfreeVendorId) {
      return res.status(400).json({ success: false, message: "courseId, courseName, and cashfreeVendorId are required" });
    }

    const config = await CoursePaymentConfig.findOneAndUpdate(
      { courseId },
      {
        courseId,
        courseName,
        cashfreeVendorId,
        settlementCycle,
        active: active !== undefined ? active : true,
        updatedBy: adminUserId,
        $setOnInsert: { createdBy: adminUserId },
      },
      { new: true, upsert: true }
    );

    return res.status(200).json({
      success: true,
      message: "Course payment configuration saved",
      data: {
        courseId: config.courseId,
        courseName: config.courseName,
        paymentGateway: config.paymentGateway,
        hasVendorConfigured: !!config.cashfreeVendorId,
        active: config.active,
      },
    });
  } catch (error) {
    console.error("Error saving course payment config:", error);
    res.status(500).json({ success: false, message: "Internal server error", error: error.message });
  }
};

export const getAllCoursePaymentConfigs = async (req, res) => {
  try {
    const configs = await CoursePaymentConfig.find()
      .populate("courseId", "programName")
      .sort({ courseName: 1 });

    return res.status(200).json({
      success: true,
      data: configs.map((config) => ({
        _id: config._id,
        courseId: config.courseId,
        courseName: config.courseName,
        paymentGateway: config.paymentGateway,
        hasVendorConfigured: !!config.cashfreeVendorId,
        active: config.active,
        createdAt: config.createdAt,
        updatedAt: config.updatedAt,
      })),
    });
  } catch (error) {
    console.error("Error fetching course payment configs:", error);
    res.status(500).json({ success: false, message: "Internal server error", error: error.message });
  }
};