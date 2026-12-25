import { injectable } from "inversify";
import { In } from "typeorm";
import type { TokenMessage } from "firebase-admin/messaging";
import DatabaseConfig from "@/config/database";
import { getFirebaseMessaging } from "@/config/firebase";
import { DevicePlatform, DeviceToken } from "@/database/models/DeviceToken";
import { Notification } from "@/database/models/Notification";
import logger from "@/shared/utils/logger";

/** Giới hạn số tin mỗi lần gửi của FCM. */
const FCM_BATCH_SIZE = 500;
const PUSH_TTL_SECONDS = 24 * 60 * 60;

/** Token hỏng hoặc đã gỡ quyền: gửi lại cũng không tới nên xóa luôn. */
const DEAD_TOKEN_ERRORS = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);

@injectable()
export class PushService {
  private get tokens() {
    return DatabaseConfig.getRepository(DeviceToken);
  }

  /** Một thiết bị chỉ nhận thông báo của tài khoản đăng nhập sau cùng. */
  async registerToken(
    userId: string,
    token: string,
    platform: DevicePlatform,
  ): Promise<void> {
    await this.tokens.upsert(
      { userId, token, platform, lastUsedAt: new Date() },
      ["token"],
    );
  }

  async removeToken(userId: string, token: string): Promise<void> {
    await this.tokens.delete({ userId, token });
  }

  /** Gửi thông báo đẩy tới mọi thiết bị của người nhận; lỗi gửi không ảnh hưởng nghiệp vụ. */
  async send(notifications: Notification[]): Promise<void> {
    try {
      const messaging = getFirebaseMessaging();
      if (!messaging || !notifications.length) return;

      const byUser = new Map(notifications.map((item) => [item.userId, item]));
      const devices = await this.tokens.find({
        where: { userId: In([...byUser.keys()]) },
      });
      const messages = devices.map((device) =>
        this.buildMessage(device, byUser.get(device.userId)!),
      );

      const deadTokens: string[] = [];
      for (let start = 0; start < messages.length; start += FCM_BATCH_SIZE) {
        const batch = messages.slice(start, start + FCM_BATCH_SIZE);
        const result = await messaging.sendEach(batch);
        result.responses.forEach((response, index) => {
          if (response.success) return;
          const code = response.error?.code || "";
          if (DEAD_TOKEN_ERRORS.has(code)) deadTokens.push(batch[index].token);
          else logger.error(`Gửi thông báo đẩy thất bại: ${code}`);
        });
      }
      if (deadTokens.length) await this.tokens.delete({ token: In(deadTokens) });
    } catch (error) {
      logger.error("Error sending push notification:", error);
    }
  }

  private buildMessage(
    device: DeviceToken,
    notification: Notification,
  ): TokenMessage {
    const { title, body } = notification;
    const extra = notification.data || {};
    // FCM chỉ nhận chuỗi; chỉ gửi khóa cần để app mở đúng phiếu.
    const data = Object.fromEntries(
      Object.entries({
        notificationId: notification.id,
        type: notification.type,
        action: notification.action,
        entityType: notification.entityType,
        entityId: notification.entityId,
        storeId: extra.storeId,
        orderType: extra.orderType,
      })
        .filter(([, value]) => value != null)
        .map(([key, value]) => [key, String(value)]),
    );

    return {
      token: device.token,
      notification: { title, body },
      data,
      android: {
        priority: "high",
        ttl: PUSH_TTL_SECONDS * 1000,
        notification: { sound: "default" },
      },
      apns: { payload: { aps: { sound: "default" } } },
      webpush: {
        headers: { Urgency: "high", TTL: String(PUSH_TTL_SECONDS) },
      },
    };
  }
}
