import { load } from "@cashfreepayments/cashfree-js";

let cashfreeInstance = null;

export const initializeCashfree = async () => {
  if (cashfreeInstance) return cashfreeInstance;

  try {
    const mode = import.meta.env.VITE_CASHFREE_ENV || "sandbox";
    cashfreeInstance = await load({ mode });
    return cashfreeInstance;
  } catch (error) {
    console.error("Failed to initialize Cashfree:", error);
    throw error;
  }
};

export const openCashfreeCheckout = async (paymentSessionId, redirectTarget = "_self") => {
  const cashfree = await initializeCashfree();
  const checkoutOptions = { paymentSessionId, redirectTarget };
  return cashfree.checkout(checkoutOptions);
};

export default { initializeCashfree, openCashfreeCheckout };