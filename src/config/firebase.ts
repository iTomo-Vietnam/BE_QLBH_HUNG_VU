import { cert, initializeApp, ServiceAccount } from "firebase-admin/app";
import { getMessaging, Messaging } from "firebase-admin/messaging";
import logger from "@/shared/utils/logger";
import { config } from "./env";

/** Nhận JSON khóa service account ở dạng thô hoặc base64 (dạng base64 an toàn cho .env). */
const parseServiceAccount = (value: string): ServiceAccount => {
  const text = value.trim();
  const json = text.startsWith("{")
    ? text
    : Buffer.from(text, "base64").toString("utf8");
  return JSON.parse(json);
};

let messaging: Messaging | null | undefined;

/** Trả null khi chưa cấu hình: hệ thống vẫn chạy, chỉ không gửi thông báo đẩy. */
export const getFirebaseMessaging = (): Messaging | null => {
  if (messaging !== undefined) return messaging;
  messaging = null;

  if (!config.FIREBASE_SERVICE_ACCOUNT) {
    logger.warn("Chưa cấu hình FIREBASE_SERVICE_ACCOUNT, tắt thông báo đẩy");
    return messaging;
  }
  try {
    const app = initializeApp({
      credential: cert(parseServiceAccount(config.FIREBASE_SERVICE_ACCOUNT)),
    });
    messaging = getMessaging(app);
  } catch {
    // Không ghi lỗi gốc vì có thể chứa một phần nội dung khóa.
    logger.error("FIREBASE_SERVICE_ACCOUNT không hợp lệ, tắt thông báo đẩy");
  }
  return messaging;
};
