import fs from "fs/promises";
import { inject, injectable } from "inversify";
import { In, IsNull } from "typeorm";
import {
  EntityType,
  File,
  FileCategory,
  FileStatus,
  FileType,
} from "@/database/models/File";
import { FileRepository } from "@/module/file/file.repository";
import { FileService } from "@/module/file/file.service";
import { FILE_TYPES } from "@/module/file/file.types";
import {
  downloadImage,
  saveTempImage,
  TempImage,
} from "@/shared/utils/remoteImage.utils";

const MAX_IMAGES_PER_PRODUCT = 20;

/** Ảnh sẵn có của hàng hóa được giữ lại, hoặc ảnh mới đã tải về thư mục tạm. */
type PreparedImage = { file: File } | { temp: TempImage };

/** Tách ô link ảnh. Chỉ tách ở dấu phẩy đứng trước link kế tiếp vì URL có thể chứa dấu phẩy. */
export const splitImageLinks = (value?: string): string[] => [
  ...new Set(
    String(value || "")
      .split(/[\r\n]+|,(?=\s*https?:\/\/)/i)
      .map((link) => link.trim().replace(/,+$/, "").trim())
      .filter(Boolean),
  ),
];

/** Đọc ghi ảnh hàng hóa theo ô link ảnh của file Excel. */
@injectable()
export class ProductExcelImages {
  constructor(
    @inject(FILE_TYPES.FileService) private fileService: FileService,
    @inject(FILE_TYPES.FileRepository) private fileRepository: FileRepository,
  ) {}

  private findProductImages(productIds: string[]): Promise<File[]> {
    return this.fileRepository.getRepository().find({
      where: {
        entityId: In(productIds),
        category: FileCategory.IMAGE,
        status: FileStatus.ACTIVE,
        deletedAt: IsNull(),
      },
      order: { isMain: "DESC", createdAt: "DESC" },
    });
  }

  /** Link đầy đủ của ảnh theo từng hàng hóa, ảnh chính đứng đầu. */
  async getLinks(
    productIds: string[],
    hostUrl = "",
  ): Promise<Map<string, string>> {
    const links = new Map<string, string[]>();
    const host = hostUrl.replace(/\/+$/, "");
    // Chia lô để không vượt giới hạn số tham số của PostgreSQL.
    for (let index = 0; index < productIds.length; index += 5000) {
      const files = await this.findProductImages(
        productIds.slice(index, index + 5000),
      );
      for (const file of files) {
        if (!file.entityId || !file.url) continue;
        const link = /^https?:\/\//i.test(file.url)
          ? file.url
          : `${host}/${file.url.replace(/^\/+/, "")}`;
        links.set(file.entityId, [...(links.get(file.entityId) || []), link]);
      }
    }
    return new Map([...links].map(([id, values]) => [id, values.join(", ")]));
  }

  /**
   * Tải trước toàn bộ ảnh của một dòng. Có một link lỗi thì cả dòng lỗi và
   * chưa có dữ liệu nào bị thay đổi.
   */
  async prepare(
    links: string[],
    productId: string | undefined,
    hostUrl = "",
  ): Promise<PreparedImage[]> {
    if (links.length > MAX_IMAGES_PER_PRODUCT)
      throw new Error(`Tối đa ${MAX_IMAGES_PER_PRODUCT} link ảnh cho một hàng hóa`);

    const results = await Promise.allSettled(
      links.map((link) => this.prepareOne(link, productId, hostUrl)),
    );
    const failedIndex = results.findIndex((r) => r.status === "rejected");
    const images = results.flatMap((r) =>
      r.status === "fulfilled" ? [r.value] : [],
    );
    if (failedIndex >= 0) {
      await this.discard(images);
      const reason = (results[failedIndex] as PromiseRejectedResult).reason;
      throw new Error(
        `Không tải được ảnh "${links[failedIndex]}": ${reason?.message || "lỗi không xác định"}`,
      );
    }
    return images;
  }

  private async prepareOne(
    link: string,
    productId: string | undefined,
    hostUrl: string,
  ): Promise<PreparedImage> {
    // Link do chính hệ thống xuất ra: dùng lại file gốc, không tải qua mạng.
    const own = await this.findOwnFile(link, hostUrl);
    if (!own) return { temp: await downloadImage(link) };
    if (productId && own.entityId === productId) return { file: own };
    if (!own.path) throw new Error("ảnh gốc không còn trên hệ thống");
    const buffer = await fs.readFile(own.path).catch(() => {
      throw new Error("ảnh gốc không còn trên hệ thống");
    });
    return { temp: await saveTempImage(buffer, own.originalName) };
  }

  private async findOwnFile(link: string, hostUrl: string): Promise<File | null> {
    try {
      const url = new URL(link);
      if (!hostUrl || url.host !== new URL(hostUrl).host) return null;
      return await this.fileRepository.getRepository().findOne({
        where: {
          url: decodeURIComponent(url.pathname).replace(/^\/+/, "/"),
          type: FileType.IMAGE,
          deletedAt: IsNull(),
        },
      });
    } catch {
      return null;
    }
  }

  /** Thay bộ ảnh của hàng hóa bằng các ảnh đã chuẩn bị, ảnh đầu tiên là ảnh chính. */
  async apply(productId: string, images: PreparedImage[]): Promise<void> {
    if (!images.length) return;
    const existing = await this.findProductImages([productId]);
    let mainId: string | undefined;
    // Danh sách hiển thị theo ảnh mới nhất trước nên lưu từ cuối lên đầu.
    for (const image of [...images].reverse()) {
      if ("file" in image) {
        mainId = image.file.id;
        continue;
      }
      const [saved] = await this.fileService.uploadMultiple(
        [image.temp as Express.Multer.File],
        {
          entityId: productId,
          entityType: EntityType.PRODUCT,
          category: FileCategory.IMAGE,
          isActive: true,
        },
      );
      mainId = saved.id;
    }
    if (mainId) await this.fileService.setMainFile(mainId);

    const keptIds = new Set(
      images.flatMap((image) => ("file" in image ? [image.file.id] : [])),
    );
    for (const file of existing) {
      if (!keptIds.has(file.id)) await this.fileService.deleteFile(file.id);
    }
  }

  async discard(images: PreparedImage[]): Promise<void> {
    await Promise.all(
      images.map((image) =>
        "temp" in image
          ? fs.unlink(image.temp.path).catch(() => undefined)
          : undefined,
      ),
    );
  }
}
