import { Column, Entity, Index, JoinColumn, ManyToOne } from "typeorm";
import { BaseEntity } from "@/shared/base/BaseEntity";
import { User } from "./User";

export enum DevicePlatform {
  WEB = "web",
  ANDROID = "android",
  IOS = "ios",
}

/** Token FCM của thiết bị đang đăng nhập, dùng để gửi thông báo đẩy. */
@Index("IDX_device_tokens_userId", ["userId"])
@Index("UQ_device_tokens_token", ["token"], { unique: true })
@Entity("device_tokens")
export class DeviceToken extends BaseEntity {
  @Column({ type: "uuid" })
  userId: string;

  @Column({ type: "text" })
  token: string;

  @Column({ type: "varchar", length: 20, default: DevicePlatform.WEB })
  platform: DevicePlatform;

  @Column({ type: "timestamptz", default: () => "CURRENT_TIMESTAMP" })
  lastUsedAt: Date;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "userId" })
  user?: User;
}
