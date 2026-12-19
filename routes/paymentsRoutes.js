import express from "express";
import {
  createCashfreeStudentFeeOrder,
  createCashfreeApplicationFeeOrder,
  verifyCashfreePayment,
  handleCashfreeWebhook,
  getCashfreePaymentStatus,
  getCoursePaymentConfig,
  upsertCoursePaymentConfig,
  getAllCoursePaymentConfigs,
} from "../controllers/CashfreeController.js";
import {
  getAllInstallmentSettings,
  getInstallmentSettingsById,
  createInstallmentSettings,
  updateInstallmentSettings,
  deleteInstallmentSettings,
  toggleInstallmentSettings,
} from "../controllers/InstallmentSettingsController.js";
import { facultyAuthMiddleware } from "../middlewares/AuthMiddleware.js";
import authMiddleware from "../middlewares/AuthMiddleware.js";

const paymentRouter = express.Router();

// ============ BUSINESS ROUTES (Now use Cashfree internally) ============
paymentRouter.get("/payment-types", (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      application: { enabled: true, gateway: "cashfree" },
      student_fee: { enabled: true, gateway: "cashfree" },
      atkt: { enabled: true, gateway: "cashfree" },
      revaluation: { enabled: true, gateway: "cashfree" },
    },
  });
});

// Status routes (unchanged - still work with Payment model)
paymentRouter.get("/status/:paymentType/:referenceId", authMiddleware, async (req, res) => {
  // This can be updated to query Cashfree if needed, or keep as-is for DB-based status
  res.status(501).json({ success: false, message: "Use /cashfree/status/:orderId for Cashfree payments" });
});

paymentRouter.get("/installment-options/:programId/:paymentType?", (req, res) => {
  res.status(501).json({ success: false, message: "Installment options endpoint - implement as needed" });
});

// Installment settings (unchanged)
paymentRouter.get("/get-all-installment-settings", facultyAuthMiddleware, getAllInstallmentSettings);
paymentRouter.get("/get-installment-setting/:id", facultyAuthMiddleware, getInstallmentSettingsById);
paymentRouter.post("/create-installment-setting", facultyAuthMiddleware, createInstallmentSettings);
paymentRouter.put("/update-installment-setting/:id", facultyAuthMiddleware, updateInstallmentSettings);
paymentRouter.patch("/toggle-installment-setting/:id", facultyAuthMiddleware, toggleInstallmentSettings);
paymentRouter.delete("/delete-installment-setting/:id", facultyAuthMiddleware, deleteInstallmentSettings);

// ============ CASHFREE ROUTES ============

// Create orders
paymentRouter.post("/cashfree/student-fee/create-order", authMiddleware, createCashfreeStudentFeeOrder);
paymentRouter.post("/cashfree/application-fee/create-order", authMiddleware, createCashfreeApplicationFeeOrder);

// Verification (called by Cashfree redirect)
paymentRouter.get("/cashfree/verify", verifyCashfreePayment);

// Webhook
paymentRouter.post("/cashfree/webhook", handleCashfreeWebhook);

// Status check
paymentRouter.get("/cashfree/status/:orderId", authMiddleware, getCashfreePaymentStatus);

// Course payment configuration (admin only)
paymentRouter.get("/cashfree/config", facultyAuthMiddleware, getAllCoursePaymentConfigs);
paymentRouter.get("/cashfree/config/:courseId", facultyAuthMiddleware, getCoursePaymentConfig);
paymentRouter.post("/cashfree/config", facultyAuthMiddleware, upsertCoursePaymentConfig);

export default paymentRouter;