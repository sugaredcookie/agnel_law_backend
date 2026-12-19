import axios from "axios";
import crypto from "crypto";
import dotenv from "dotenv";

dotenv.config();

class CashfreeService {
  constructor() {
    this.clientId = process.env.CASHFREE_CLIENT_ID;
    this.clientSecret = process.env.CASHFREE_CLIENT_SECRET;
    this.environment = process.env.CASHFREE_ENV || "sandbox";
    this.apiVersion = process.env.CASHFREE_API_VERSION || "2026-01-01";

    this.baseUrl = this.environment === "production"
      ? "https://api.cashfree.com/pg"
      : "https://sandbox.cashfree.com/pg";
  }

  getHeaders(idempotencyKey = null) {
    const headers = {
      "Content-Type": "application/json",
      "x-api-version": this.apiVersion,
      "x-client-id": this.clientId,
      "x-client-secret": this.clientSecret,
    };
    if (idempotencyKey) {
      headers["x-idempotency-key"] = idempotencyKey;
    }
    return headers;
  }

  async createOrder(orderData) {
    const {
      orderId,
      amount,
      customerId,
      customerName,
      customerEmail,
      customerPhone,
      returnUrl,
      notifyUrl,
      notes = {},
    } = orderData;

    const payload = {
      order_id: orderId,
      order_amount: amount,
      order_currency: "INR",
      customer_details: {
        customer_id: customerId,
        customer_name: customerName,
        customer_email: customerEmail,
        customer_phone: customerPhone,
      },
      order_meta: { return_url: returnUrl, notify_url: notifyUrl },
      order_note: JSON.stringify(notes),
      order_tags: notes,
    };

    const response = await axios.post(`${this.baseUrl}/orders`, payload, {
      headers: this.getHeaders(orderId),
    });
    return { success: true, data: response.data };
  }

  async getOrder(orderId) {
    const response = await axios.get(`${this.baseUrl}/orders/${orderId}`, {
      headers: this.getHeaders(),
    });
    return { success: true, data: response.data };
  }

  async getOrderPayments(orderId) {
    const response = await axios.get(`${this.baseUrl}/orders/${orderId}/payments`, {
      headers: this.getHeaders(),
    });
    return { success: true, data: response.data };
  }

  /**
   * Split After Payment - VERIFIED ENDPOINT
   * Cashfree Docs: POST /pg/easy-split/orders/{order_id}/split
   * IMPORTANT: Wait 2 minutes after payment success before calling this API
   * IMPORTANT: Split must happen within 2 days of payment success
   */
  async createSplitAfterPayment(orderId, splitDetails) {
    const payload = {
      split: splitDetails.map((s) => ({
        vendor_id: s.vendorId,
        ...(s.amount != null && { amount: s.amount }),
        ...(s.percentage != null && { percentage: s.percentage }),
      })),
    };

    const response = await axios.post(
      `${this.baseUrl}/easy-split/orders/${orderId}/split`,
      payload,
      { headers: this.getHeaders(`${orderId}_split_${Date.now()}`) }
    );
    return { success: true, data: response.data };
  }

  /**
   * Verify Cashfree webhook signature
   * VERIFIED: HMAC SHA256, Base64 encoded, using timestamp + rawBody
   * Cashfree Docs: https://www.cashfree.com/docs/payments/online/webhooks/signature-verification
   */
  verifyWebhookSignature(timestamp, rawBody, signature) {
    const webhookSecret = process.env.CASHFREE_WEBHOOK_SECRET || this.clientSecret;
    const computed = crypto
      .createHmac("sha256", webhookSecret)
      .update(timestamp + rawBody)
      .digest("base64");
    return computed === signature;
  }

  generateOrderId(prefix = "CF") {
    const timestamp = Date.now().toString(36);
    const random = Math.random().toString(36).substring(2, 8);
    return `${prefix}_${timestamp}_${random}`.toUpperCase();
  }
}

const cashfreeService = new CashfreeService();
export default cashfreeService;